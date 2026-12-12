import { randomUUID } from "crypto";
import { isTransferTx } from "./budget";
import { daysBetween } from "./bank-screenshot-match";
import type { LidlSyncClient } from "./lidl-sync";
import { money } from "./money";
import { isBalanceAdjustmentTx, isOpeningBalanceTx } from "./opening-balance";
import { findTransferPairs, TRANSFER_DATE_SLACK_DAYS, type TransferScanTx } from "./transfer-scan";
import { updateTransferRow } from "./transfer-write";

/**
 * Przelewy własne z importu bankowego. Bank oddaje dwa niezależne wiersze:
 * −X na koncie A ("GRZEGORZ BĄCOL") i +X na koncie B ("BONEA GRZEGORZ B").
 * Bez sparowania są liczone raz jako wydatek i raz jako przychód. Tu:
 *  1. noga oznaczona przy imporcie po IBAN-ie (transfer_account_id, bez pary)
 *     szuka drugiej nogi na wskazanym koncie i dostaje wspólny transfer_id,
 *  2. pozostałe przeciwstawne kwoty między kontami bankowymi (oba z importu)
 *     są parowane heurystycznie jak w skanie „Wykryj przelewy”.
 */

export type AutoPairTx = TransferScanTx & { memo?: string | null };

export type AutoPairUpdate = {
  id: string;
  row: Record<string, unknown>;
  /** Do odkręcenia, gdy druga noga się nie zapisze. */
  revert: Record<string, unknown>;
};

export type AutoPairPlan = {
  /** Kolejno: nogi tej samej pary obok siebie (najpierw wychodząca). */
  pairs: Array<[AutoPairUpdate, AutoPairUpdate]>;
};

export function transferLegPayee(amount: number, otherAccountName: string | null | undefined): string {
  const name = (otherAccountName ?? "").trim() || "konto";
  return amount < 0 ? `Transfer → ${name}` : `Transfer ← ${name}`;
}

/** Oryginalny kontrahent z banku zostaje w notatce, żeby było widać skąd przelew. */
export function transferLegMemo(tx: Pick<AutoPairTx, "payee" | "memo">): string | null {
  const memo = (tx.memo ?? "").trim();
  const payee = tx.payee.trim();
  if (!payee || /^transfer\s*(→|←|->|<-)/i.test(payee)) return memo || null;
  if (!memo) return payee;
  return memo.includes(payee) ? memo : `${payee} · ${memo}`;
}

function isTechnicalRow(tx: AutoPairTx): boolean {
  return isOpeningBalanceTx(tx) || isBalanceAdjustmentTx(tx) || money(tx.amount) === 0;
}

function legUpdate(
  tx: AutoPairTx,
  transferId: string,
  otherAccountId: string,
  accountNames: ReadonlyMap<string, string>
): AutoPairUpdate {
  return {
    id: tx.id,
    row: {
      transfer_id: transferId,
      transfer_account_id: otherAccountId,
      category_id: null,
      payee: transferLegPayee(tx.amount, accountNames.get(otherAccountId)),
      memo: transferLegMemo(tx),
    },
    revert: {
      transfer_id: tx.transfer_id ?? null,
      transfer_account_id: tx.transfer_account_id ?? null,
      category_id: tx.category_id ?? null,
      payee: tx.payee,
      memo: tx.memo ?? null,
    },
  };
}

export function planTransferAutoPairs(
  rows: AutoPairTx[],
  options: {
    accountNames?: ReadonlyMap<string, string>;
    /** Konta zasilane z banku — tylko między nimi działa parowanie bez IBAN-u. */
    importedAccountIds?: ReadonlySet<string>;
    slackDays?: number;
  } = {}
): AutoPairPlan {
  const accountNames = options.accountNames ?? new Map<string, string>();
  const importedAccountIds = options.importedAccountIds ?? new Set<string>();
  const slackDays = options.slackDays ?? TRANSFER_DATE_SLACK_DAYS;
  const pairs: AutoPairPlan["pairs"] = [];
  const used = new Set<string>();

  const transferIdCount = new Map<string, number>();
  for (const tx of rows) {
    if (tx.transfer_id) transferIdCount.set(tx.transfer_id, (transferIdCount.get(tx.transfer_id) ?? 0) + 1);
  }
  const isHalfLeg = (tx: AutoPairTx) =>
    Boolean(tx.transfer_account_id) && (!tx.transfer_id || (transferIdCount.get(tx.transfer_id) ?? 0) < 2);

  // 1. Nogi z IBAN-em (lub ręcznie wskazanym kontem docelowym) bez drugiej nogi.
  const halves = rows.filter((tx) => isHalfLeg(tx) && !isTechnicalRow(tx)).sort((a, b) => a.date.localeCompare(b.date));
  for (const half of halves) {
    if (used.has(half.id)) continue;
    const target = half.transfer_account_id!;
    let best: { tx: AutoPairTx; dayDiff: number } | null = null;
    for (const candidate of rows) {
      if (candidate.id === half.id || used.has(candidate.id)) continue;
      if (candidate.account_id !== target || candidate.account_id === half.account_id) continue;
      if (money(candidate.amount) !== money(-half.amount) || isTechnicalRow(candidate)) continue;
      if (isTransferTx(candidate) && !(isHalfLeg(candidate) && candidate.transfer_account_id === half.account_id)) {
        continue;
      }
      const dayDiff = daysBetween(half.date, candidate.date);
      if (dayDiff === null || dayDiff > slackDays) continue;
      if (!best || dayDiff < best.dayDiff) best = { tx: candidate, dayDiff };
    }
    if (!best) continue;
    const transferId = half.transfer_id ?? best.tx.transfer_id ?? randomUUID();
    used.add(half.id);
    used.add(best.tx.id);
    const out = half.amount < 0 ? half : best.tx;
    const inn = half.amount < 0 ? best.tx : half;
    pairs.push([
      legUpdate(out, transferId, inn.account_id, accountNames),
      legUpdate(inn, transferId, out.account_id, accountNames),
    ]);
  }

  // 2. Oba wiersze z importu bankowego na kontach zasilanych z banku:
  //    bank widzi obie strony, więc przeciwstawna kwota w oknie dat to przelew własny.
  const heuristic = rows.filter(
    (tx) =>
      !used.has(tx.id) &&
      !isTransferTx(tx) &&
      !isTechnicalRow(tx) &&
      tx.source === "import" &&
      importedAccountIds.has(tx.account_id)
  );
  for (const pair of findTransferPairs(heuristic, slackDays)) {
    if (used.has(pair.out.id) || used.has(pair.in.id)) continue;
    used.add(pair.out.id);
    used.add(pair.in.id);
    const transferId = randomUUID();
    pairs.push([
      legUpdate(pair.out, transferId, pair.in.account_id, accountNames),
      legUpdate(pair.in, transferId, pair.out.account_id, accountNames),
    ]);
  }

  return { pairs };
}

export type AutoPairClient = Pick<LidlSyncClient, "from">;

/** Zapisuje pary; przy błędzie drugiej nogi odkręca pierwszą, żeby nie zostawić połowy transferu. */
export async function applyTransferAutoPairs(
  supabase: AutoPairClient,
  familyId: string,
  plan: AutoPairPlan
): Promise<{ paired: number; errors: string[] }> {
  let paired = 0;
  const errors: string[] = [];
  const write = async (id: string, row: Record<string, unknown>) =>
    updateTransferRow(
      async (payload) => {
        const once = await supabase
          .from("transactions")
          .update(payload)
          .eq("id", id)
          .eq("family_id", familyId)
          .select("id")
          .single();
        const data = once.data as { id?: unknown } | null;
        return { data: once.error ? null : (data ?? { id }), error: once.error };
      },
      row,
      { id, familyId }
    );

  for (const [out, inn] of plan.pairs) {
    const first = await write(out.id, out.row);
    if (!first.data) {
      errors.push(`Przelew własny ${out.id.slice(0, 8)}…: ${first.error ?? "błąd zapisu"}`);
      continue;
    }
    const second = await write(inn.id, inn.row);
    if (!second.data) {
      await write(out.id, out.revert);
      errors.push(`Przelew własny ${inn.id.slice(0, 8)}…: ${second.error ?? "błąd zapisu"}`);
      continue;
    }
    paired += 1;
  }
  return { paired, errors };
}
