import { randomUUID } from "crypto";
import { isTransferTx } from "./budget";
import { daysBetween } from "./bank-screenshot-match";
import type { LidlSyncClient } from "./lidl-sync";
import { money } from "./money";
import { isSchemaLagError } from "./schema";
import { isBalanceAdjustmentTx, isOpeningBalanceTx } from "./opening-balance";
import {
  findTransferPairs,
  TRANSFER_CARD_TOPUP_SLACK_DAYS,
  TRANSFER_DATE_SLACK_DAYS,
  type TransferScanOptions,
  type TransferScanTx,
} from "./transfer-scan";
import { updateTransferRow } from "./transfer-write";

/**
 * Przelewy własne z importu bankowego. Bank oddaje dwa niezależne wiersze:
 * −X na koncie A ("GRZEGORZ BĄCOL") i +X na koncie B ("BONEA GRZEGORZ B").
 * Bez sparowania są liczone raz jako wydatek i raz jako przychód. Tu:
 *  1. noga oznaczona przy imporcie po IBAN-ie (transfer_account_id, bez pary)
 *     szuka drugiej nogi na wskazanym koncie i dostaje wspólny transfer_id,
 *  2. pozostałe przeciwstawne kwoty na różnych kontach, oba wiersze z importu
 *     (bank, CSV/OFX, zrzut ekranu), są parowane heurystycznie jak w skanie
 *     „Wykryj przelewy” — oba wyciągi widzą obie strony tego samego przelewu.
 *     Dotyczy to też zasileń kartą („Apple Pay Top-Up by *7118” na Revolucie
 *     ↔ „REVOLUT**…” na koncie karty), z szerszym oknem dat na księgowanie.
 */

/** Wiersz z wyciągu (Enable Banking, CSV/OFX, zrzut ekranu) — nie ręczny i nie z paragonu. */
export function isImportedSource(source: string | null | undefined): boolean {
  return typeof source === "string" && source.startsWith("import");
}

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

export type AutoPairOptions = TransferScanOptions & {
  accountNames?: ReadonlyMap<string, string>;
};

export function planTransferAutoPairs(rows: AutoPairTx[], options: AutoPairOptions = {}): AutoPairPlan {
  const accountNames = options.accountNames ?? new Map<string, string>();
  const slackDays = options.slackDays ?? TRANSFER_DATE_SLACK_DAYS;
  const cardTopUpSlackDays = options.cardTopUpSlackDays ?? TRANSFER_CARD_TOPUP_SLACK_DAYS;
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

  // 2. Oba wiersze z wyciągów: każdy bank widzi swoją stronę, więc przeciwstawna
  //    kwota na innym koncie w oknie dat to przelew własny. Ręczne wpisy pomijamy —
  //    gotówka 50 zł tu i 50 zł tam to zwykle dwie różne rzeczy.
  const heuristic = rows.filter(
    (tx) => !used.has(tx.id) && !isTransferTx(tx) && !isTechnicalRow(tx) && isImportedSource(tx.source)
  );
  for (const pair of findTransferPairs(heuristic, { slackDays, cardTopUpSlackDays })) {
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

export async function loadAccountNames(supabase: AutoPairClient, familyId: string): Promise<Map<string, string>> {
  const { data } = await supabase.from("accounts").select("id, name").eq("family_id", familyId);
  const names = new Map<string, string>();
  for (const row of Array.isArray(data) ? data : []) {
    const record = row as { id?: unknown; name?: unknown };
    if (typeof record.id === "string" && typeof record.name === "string") names.set(record.id, record.name);
  }
  return names;
}

export const AUTOPAIR_SCAN_LIMIT = 4000;

/** Paruje przelewy własne w całym rejestrze rodziny (do limitu wierszy, od najnowszych). */
export async function pairOwnTransfers(
  supabase: AutoPairClient,
  familyId: string,
  options: AutoPairOptions = {}
): Promise<{ paired: number; errors: string[] }> {
  const { data, error } = await supabase
    .from("transactions")
    .select("id, account_id, date, amount, payee, memo, source, category_id, transfer_id, transfer_account_id")
    .eq("family_id", familyId)
    .order("date", { ascending: false })
    .limit(AUTOPAIR_SCAN_LIMIT);
  if (error) {
    // Stary schemat bez kolumn transferu — nie ma czym parować.
    if (isSchemaLagError(error.message)) return { paired: 0, errors: [] };
    return { paired: 0, errors: [`Parowanie przelewów własnych: ${error.message}`] };
  }
  const rows = (Array.isArray(data) ? data : [])
    .map((row) => row as Record<string, unknown>)
    .filter((row) => typeof row.id === "string" && typeof row.account_id === "string" && typeof row.date === "string")
    .map(
      (row): AutoPairTx => ({
        id: row.id as string,
        account_id: row.account_id as string,
        date: (row.date as string).slice(0, 10),
        amount: Number(row.amount),
        payee: typeof row.payee === "string" ? row.payee : "",
        memo: typeof row.memo === "string" ? row.memo : null,
        source: typeof row.source === "string" ? row.source : null,
        category_id: typeof row.category_id === "string" ? row.category_id : null,
        transfer_id: typeof row.transfer_id === "string" ? row.transfer_id : null,
        transfer_account_id: typeof row.transfer_account_id === "string" ? row.transfer_account_id : null,
      })
    );
  const accountNames = options.accountNames ?? (await loadAccountNames(supabase, familyId));
  const plan = planTransferAutoPairs(rows, {
    accountNames,
    slackDays: options.slackDays ?? TRANSFER_DATE_SLACK_DAYS,
    cardTopUpSlackDays: options.cardTopUpSlackDays ?? TRANSFER_CARD_TOPUP_SLACK_DAYS,
  });
  if (plan.pairs.length === 0) return { paired: 0, errors: [] };
  return applyTransferAutoPairs(supabase, familyId, plan);
}

