import { randomUUID } from "crypto";
import { isTransferTx } from "./budget";
import { daysBetween } from "./bank-screenshot-match";
import {
  loadFamilyCardEndings,
  rememberCardEndings,
  type FamilyCardEndings,
  type LearnedCard,
} from "./card-endings";
import type { LidlSyncClient } from "./lidl-sync";
import { money } from "./money";
import { isSchemaLagError } from "./schema";
import { isBalanceAdjustmentTx, isOpeningBalanceTx } from "./opening-balance";
import {
  cardTopUpLast4,
  findTransferPairs,
  isCardTopUpInflow,
  isCardTopUpPair,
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
 *     ↔ „REVOLUT**…” na koncie karty), z szerszym oknem dat na księgowanie,
 *  3. zasilenie kartą o końcówce z mapy kart rodziny (accounts.card_endings),
 *     które nie znalazło obciążenia, od razu staje się połówką transferu
 *     z konta tej karty (transfer_account_id bez transfer_id) — znika
 *     z przychodów, a gdy obciążenie przyjdzie, krok 1 dopina je po koncie.
 *     Mapa uczy się sama z par z kroku 2 (top-up ↔ obciążenie na koncie X).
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
  /** Zasilenia kartą z mapy bez drugiej nogi: połówka transferu (transfer_account_id, bez transfer_id). */
  halves: AutoPairUpdate[];
  /** Nauczone z par „zasilenie kartą”: końcówka karty → konto, które kartę obciążono. */
  learnedCards: LearnedCard[];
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

/** Połówka transferu: wpływ top-upu dostaje konto źródłowe z mapy kart, transfer_id dopiero z drugą nogą. */
function halfLegUpdate(tx: AutoPairTx, otherAccountId: string, accountNames: ReadonlyMap<string, string>): AutoPairUpdate {
  const full = legUpdate(tx, "", otherAccountId, accountNames);
  const row = { ...full.row };
  delete row.transfer_id;
  return { ...full, row };
}

export type AutoPairOptions = TransferScanOptions & {
  accountNames?: ReadonlyMap<string, string>;
  /** Końcówka karty → konto, z którego ta karta płaci (tylko jednoznaczne wpisy; patrz `cardAccountMap`). */
  cardAccounts?: ReadonlyMap<string, string>;
};

/** Para top-up ↔ obciążenie zdradza, do którego konta należy karta z opisu top-upu. */
function learnedCardFromPair(out: AutoPairTx, inflow: AutoPairTx): LearnedCard | null {
  if (!isCardTopUpPair(out, inflow)) return null;
  const last4 = cardTopUpLast4(inflow);
  return last4 ? { last4, accountId: out.account_id } : null;
}

export function planTransferAutoPairs(rows: AutoPairTx[], options: AutoPairOptions = {}): AutoPairPlan {
  const accountNames = options.accountNames ?? new Map<string, string>();
  const slackDays = options.slackDays ?? TRANSFER_DATE_SLACK_DAYS;
  const cardTopUpSlackDays = Math.max(slackDays, options.cardTopUpSlackDays ?? TRANSFER_CARD_TOPUP_SLACK_DAYS);
  const pairs: AutoPairPlan["pairs"] = [];
  const halfLegs: AutoPairUpdate[] = [];
  const learned: LearnedCard[] = [];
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
      if (dayDiff === null) continue;
      // Połówka top-upu kartą (z mapy kart) czeka na obciążenie karty u operatora —
      // nie na zakup o tej samej kwocie — a bank księguje je z opóźnieniem,
      // stąd to samo szersze okno co w kroku 2.
      const outLeg = half.amount < 0 ? half : candidate;
      const inLeg = half.amount < 0 ? candidate : half;
      if (isCardTopUpInflow(inLeg)) {
        if (!isCardTopUpPair(outLeg, inLeg) || dayDiff > cardTopUpSlackDays) continue;
      } else if (dayDiff > slackDays) {
        continue;
      }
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
    const card = learnedCardFromPair(out, inn);
    if (card) learned.push(card);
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
    const card = learnedCardFromPair(pair.out, pair.in);
    if (card) learned.push(card);
  }

  // Mapa kart na ten bieg: wpisy rodziny plus to, czego nauczyły pary powyżej.
  // Końcówka, która wskazuje dwa różne konta, wypada — nie zgadujemy.
  const cards = new Map(options.cardAccounts ?? []);
  const conflicting = new Set<string>();
  for (const card of learned) {
    const known = cards.get(card.last4);
    if (known && known !== card.accountId) conflicting.add(card.last4);
    else cards.set(card.last4, card.accountId);
  }
  for (const last4 of Array.from(conflicting)) cards.delete(last4);
  const learnedCards: LearnedCard[] = [];
  for (const card of learned) {
    if (conflicting.has(card.last4)) continue;
    if (learnedCards.some((item) => item.last4 === card.last4)) continue;
    learnedCards.push(card);
  }

  // 3. Top-up kartą o znanej końcówce bez obciążenia w rejestrze (jeszcze nie
  //    zaksięgowane, konto karty niezsynchronizowane): połówka transferu z konta
  //    karty. Tylko wiersze z wyciągów — ręczny „top-up” niczego nie dowodzi.
  if (cards.size > 0) {
    for (const tx of rows) {
      if (used.has(tx.id) || isTransferTx(tx) || isTechnicalRow(tx) || !isImportedSource(tx.source)) continue;
      if (!isCardTopUpInflow(tx)) continue;
      const last4 = cardTopUpLast4(tx);
      const source = last4 ? cards.get(last4) : undefined;
      if (!source || source === tx.account_id) continue;
      used.add(tx.id);
      halfLegs.push(halfLegUpdate(tx, source, accountNames));
    }
  }

  return { pairs, halves: halfLegs, learnedCards };
}

export type AutoPairClient = Pick<LidlSyncClient, "from">;

export type AutoPairResult = {
  /** Wiersze zamienione w transfer: pełne pary plus połówki z mapy kart. */
  paired: number;
  /** W tym: zasilenia kartą oznaczone z mapy jako połówka (bez drugiej nogi). */
  cardTopUps: number;
  errors: string[];
};

/** Zapisuje pary; przy błędzie drugiej nogi odkręca pierwszą, żeby nie zostawić połowy transferu. */
export async function applyTransferAutoPairs(
  supabase: AutoPairClient,
  familyId: string,
  plan: AutoPairPlan
): Promise<AutoPairResult> {
  let paired = 0;
  let cardTopUps = 0;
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
  for (const half of plan.halves ?? []) {
    const saved = await write(half.id, half.row);
    if (!saved.data) {
      errors.push(`Zasilenie kartą ${half.id.slice(0, 8)}…: ${saved.error ?? "błąd zapisu"}`);
      continue;
    }
    paired += 1;
    cardTopUps += 1;
  }
  return { paired, cardTopUps, errors };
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

/** Między skanami bez synchronizacji banku (zmiana mapy kart lub reguł między wdrożeniami). */
export const TRANSFER_RESCAN_INTERVAL_MS = 6 * 3_600_000;

const lastRescanAt = new Map<string, number>();

/**
 * Czy warto przeskanować rejestr rodziny bez nowych danych z banku: najwyżej
 * raz na `TRANSFER_RESCAN_INTERVAL_MS` na proces. Cicha synchronizacja przy
 * wejściu na listę kończy się „fresh” przez większość dnia — bez tego mapa
 * kart wpisana po ostatnim syncu czekałaby na kolejne pobranie z banku.
 */
export function shouldRescanTransfers(familyId: string, now = Date.now()): boolean {
  const last = lastRescanAt.get(familyId);
  if (last !== undefined && now - last < TRANSFER_RESCAN_INTERVAL_MS) return false;
  lastRescanAt.set(familyId, now);
  return true;
}

export function resetRescanThrottle(): void {
  lastRescanAt.clear();
}

/**
 * Paruje przelewy własne w całym rejestrze rodziny (do limitu wierszy, od
 * najnowszych). Zasilenia kartą o końcówce z mapy kart oznacza jako transfer
 * także bez drugiej nogi, a nowo sparowane pary top-up ↔ obciążenie zapisują
 * końcówkę przy koncie karty (accounts.card_endings).
 */
export async function pairOwnTransfers(
  supabase: AutoPairClient,
  familyId: string,
  options: AutoPairOptions = {}
): Promise<AutoPairResult> {
  const { data, error } = await supabase
    .from("transactions")
    .select("id, account_id, date, amount, payee, memo, source, category_id, transfer_id, transfer_account_id")
    .eq("family_id", familyId)
    .order("date", { ascending: false })
    .limit(AUTOPAIR_SCAN_LIMIT);
  if (error) {
    // Stary schemat bez kolumn transferu — nie ma czym parować.
    if (isSchemaLagError(error.message)) return { paired: 0, cardTopUps: 0, errors: [] };
    return { paired: 0, cardTopUps: 0, errors: [`Parowanie przelewów własnych: ${error.message}`] };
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
  const familyCards: FamilyCardEndings | null = options.cardAccounts
    ? null
    : await loadFamilyCardEndings(supabase, familyId);
  const plan = planTransferAutoPairs(rows, {
    accountNames,
    cardAccounts: options.cardAccounts ?? familyCards?.map,
    slackDays: options.slackDays ?? TRANSFER_DATE_SLACK_DAYS,
    cardTopUpSlackDays: options.cardTopUpSlackDays ?? TRANSFER_CARD_TOPUP_SLACK_DAYS,
  });
  const result =
    plan.pairs.length === 0 && plan.halves.length === 0
      ? { paired: 0, cardTopUps: 0, errors: [] as string[] }
      : await applyTransferAutoPairs(supabase, familyId, plan);
  if (familyCards && plan.learnedCards.length > 0) {
    const remembered = await rememberCardEndings(supabase, familyId, plan.learnedCards, familyCards);
    result.errors.push(...remembered.errors);
  }
  return result;
}

