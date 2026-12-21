import { createHash, randomUUID } from "crypto";
import { isTransferTx } from "./budget";
import { daysBetween } from "./bank-screenshot-match";
import {
  loadCardTopUpAccount,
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
  AWAITING_DEBIT_MEMO,
  cardTopUpLast4,
  findTransferPairs,
  isCardTopUpCharge,
  isCardTopUpInflow,
  isAwaitingDebit,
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
 *  3. zasilenie kartą („…Top-Up by *dddd”) to ZAWSZE przelew własny, nigdy
 *     przychód. Gdy nie znalazło obciążenia, od razu staje się połówką
 *     transferu (transfer_account_id bez transfer_id) z konta ustalonego
 *     kolejno: mapa końcówek kart rodziny (accounts.card_endings) → domyślne
 *     konto zasileń (families.card_topup_account_id) → heurystyka: jedyne
 *     inne konto z importu bankowego, a przy kilku to, z którego dotąd
 *     najczęściej parowały się zasilenia. Gdy i to się nie da, wiersz zostaje
 *     przychodem z oznaczeniem w liście (`needsCardTopUpSource`). Gdy
 *     obciążenie przyjdzie, krok 1 dopina je po koncie (a gdy zgadliśmy źle,
 *     po obciążeniu karty na innym koncie — i poprawia konto). Mapa uczy się
 *     sama z każdej pary top-up ↔ obciążenie,
 *  4. pieniądze z zasilenia schodzą z konta karty od razu: aplikacja dopisuje
 *     wypłatę (notatka `AWAITING_DEBIT_MEMO`), a gdy bank pokaże prawdziwe
 *     obciążenie, ono wchodzi do pary i dopisany wiersz znika.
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

/** Wypłata do dopisania na koncie karty: nowy wiersz i identyfikator transferu z wpływem. */
export type PendingDebit = { transferId: string; row: Record<string, unknown> & { id: string } };

/** Bank pokazał prawdziwe obciążenie: ono wchodzi do pary, dopisana wypłata znika. */
export type ConfirmedDebit = { removeId: string; debit: AutoPairUpdate; inflow: AutoPairUpdate };

export type AutoPairPlan = {
  confirmed: ConfirmedDebit[];
  /** Kolejno: nogi tej samej pary obok siebie (najpierw wychodząca). */
  pairs: Array<[AutoPairUpdate, AutoPairUpdate]>;
  /** Zasilenia kartą z mapy bez drugiej nogi: połówka transferu (transfer_account_id, bez transfer_id). */
  halves: Array<AutoPairUpdate & { pendingDebit?: PendingDebit }>;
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

/** UUID wyliczony z tekstu — dwa równoległe przebiegi nie dopiszą tej samej wypłaty dwa razy. */
function stableUuid(seed: string): string {
  const h = createHash("sha256").update(seed).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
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
  /** Domyślne konto zasileń kartą rodziny; brak = heurystyka z rejestru. */
  defaultTopUpAccount?: string | null;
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
  const halfLegs: AutoPairPlan["halves"] = [];
  const confirmed: ConfirmedDebit[] = [];
  const learned: LearnedCard[] = [];
  const used = new Set<string>();
  /** Ile razy konto było źródłem zasilenia kartą (pary i połówki, dotychczasowe i z tego biegu). */
  const topUpSources = new Map<string, number>();
  const noteTopUpSource = (out: AutoPairTx, inflow: AutoPairTx) => {
    if (isCardTopUpInflow(inflow)) topUpSources.set(out.account_id, (topUpSources.get(out.account_id) ?? 0) + 1);
  };

  const transferIdCount = new Map<string, number>();
  for (const tx of rows) {
    if (tx.transfer_id) transferIdCount.set(tx.transfer_id, (transferIdCount.get(tx.transfer_id) ?? 0) + 1);
  }
  const isHalfLeg = (tx: AutoPairTx) =>
    Boolean(tx.transfer_account_id) && (!tx.transfer_id || (transferIdCount.get(tx.transfer_id) ?? 0) < 2);

  // Dotychczasowe zasilenia kartą w rejestrze: skąd przychodziły (do heurystyki domyślnego konta).
  const legsByTransfer = new Map<string, AutoPairTx[]>();
  for (const tx of rows) {
    if (!tx.transfer_id) continue;
    const legs = legsByTransfer.get(tx.transfer_id) ?? [];
    legs.push(tx);
    legsByTransfer.set(tx.transfer_id, legs);
  }
  for (const legs of Array.from(legsByTransfer.values())) {
    if (legs.length !== 2) continue;
    const [a, b] = legs as [AutoPairTx, AutoPairTx];
    if (a.amount < 0 && b.amount > 0) noteTopUpSource(a, b);
    else if (b.amount < 0 && a.amount > 0) noteTopUpSource(b, a);
  }
  for (const tx of rows) {
    if (!tx.transfer_id && tx.transfer_account_id && tx.amount > 0 && isCardTopUpInflow(tx)) {
      topUpSources.set(tx.transfer_account_id, (topUpSources.get(tx.transfer_account_id) ?? 0) + 1);
    }
  }

  // 0. Dopisane wypłaty, dla których bank pokazał już prawdziwe obciążenie.
  for (const placeholder of rows.filter((tx) => tx.amount < 0 && tx.transfer_id && isAwaitingDebit(tx))) {
    const inflow = rows.find((tx) => tx.id !== placeholder.id && tx.transfer_id === placeholder.transfer_id);
    if (!inflow || used.has(inflow.id)) continue;
    let best: { tx: AutoPairTx; score: number } | null = null;
    for (const candidate of rows) {
      if (used.has(candidate.id) || candidate.account_id === inflow.account_id) continue;
      if (isAwaitingDebit(candidate) || isTechnicalRow(candidate) || !isImportedSource(candidate.source)) continue;
      if (money(candidate.amount) !== money(placeholder.amount) || !isCardTopUpCharge(candidate)) continue;
      if (isTransferTx(candidate) && !(isHalfLeg(candidate) && candidate.transfer_account_id === inflow.account_id)) {
        continue;
      }
      const dayDiff = daysBetween(inflow.date, candidate.date);
      if (dayDiff === null || dayDiff > cardTopUpSlackDays) continue;
      // To samo konto wygrywa z bliższą datą na innym.
      const score = dayDiff + (candidate.account_id === placeholder.account_id ? 0 : 1000);
      if (!best || score < best.score) best = { tx: candidate, score };
    }
    if (!best) continue;
    used.add(inflow.id);
    used.add(best.tx.id);
    confirmed.push({
      removeId: placeholder.id,
      debit: legUpdate(best.tx, placeholder.transfer_id!, inflow.account_id, accountNames),
      inflow: legUpdate(inflow, placeholder.transfer_id!, best.tx.account_id, accountNames),
    });
    const card = learnedCardFromPair(best.tx, inflow);
    if (card) learned.push(card);
  }

  // 1. Nogi z IBAN-em (lub ręcznie wskazanym kontem docelowym) bez drugiej nogi.
  const halves = rows.filter((tx) => isHalfLeg(tx) && !isTechnicalRow(tx)).sort((a, b) => a.date.localeCompare(b.date));
  for (const half of halves) {
    if (used.has(half.id)) continue;
    const target = half.transfer_account_id!;
    // Połówka top-upu kartą ma konto źródłowe z mapy albo domyślne — czyli zgadnięte.
    // Obciążenie karty u operatora na INNYM własnym koncie jest pewniejsze niż
    // to zgadnięcie, więc gdy na wskazanym koncie go nie ma, dopinamy tamto i
    // poprawiamy konto (a mapa kart uczy się właściwego).
    const topUpHalf = !half.transfer_id && half.amount > 0 && isCardTopUpInflow(half);
    let best: { tx: AutoPairTx; dayDiff: number } | null = null;
    let bestElsewhere: { tx: AutoPairTx; dayDiff: number } | null = null;
    for (const candidate of rows) {
      if (candidate.id === half.id || used.has(candidate.id)) continue;
      if (candidate.account_id === half.account_id) continue;
      const onTarget = candidate.account_id === target;
      if (!onTarget && !(topUpHalf && isCardTopUpCharge(candidate))) continue;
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
      if (onTarget) {
        if (!best || dayDiff < best.dayDiff) best = { tx: candidate, dayDiff };
      } else if (!bestElsewhere || dayDiff < bestElsewhere.dayDiff) {
        bestElsewhere = { tx: candidate, dayDiff };
      }
    }
    const match = best ?? bestElsewhere;
    if (!match) continue;
    const transferId = half.transfer_id ?? match.tx.transfer_id ?? randomUUID();
    used.add(half.id);
    used.add(match.tx.id);
    const out = half.amount < 0 ? half : match.tx;
    const inn = half.amount < 0 ? match.tx : half;
    pairs.push([
      legUpdate(out, transferId, inn.account_id, accountNames),
      legUpdate(inn, transferId, out.account_id, accountNames),
    ]);
    noteTopUpSource(out, inn);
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
    noteTopUpSource(pair.out, pair.in);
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

  // 3. Top-up kartą bez obciążenia w rejestrze (jeszcze nie zaksięgowane, konto
  //    karty niezsynchronizowane): zawsze przelew własny — połówka transferu
  //    z konta ustalonego mapą kart, domyślnym kontem albo heurystyką. Tylko
  //    wiersze z wyciągów — ręczny „top-up” niczego nie dowodzi.
  const importedAccounts = new Set<string>();
  for (const tx of rows) {
    if (isImportedSource(tx.source) && !isAwaitingDebit(tx)) importedAccounts.add(tx.account_id);
  }
  const resolveTopUpSource = (tx: AutoPairTx): string | null => {
    const last4 = cardTopUpLast4(tx);
    const mapped = last4 ? cards.get(last4) : undefined;
    if (mapped && mapped !== tx.account_id) return mapped;
    if (options.defaultTopUpAccount && options.defaultTopUpAccount !== tx.account_id) return options.defaultTopUpAccount;
    return guessTopUpSource(tx.account_id, importedAccounts, topUpSources);
  };
  for (const tx of rows) {
    if (used.has(tx.id) || isTransferTx(tx) || isTechnicalRow(tx) || !isImportedSource(tx.source)) continue;
    if (!isCardTopUpInflow(tx)) continue;
    const source = resolveTopUpSource(tx);
    if (!source) continue;
    used.add(tx.id);
    halfLegs.push(halfLegUpdate(tx, source, accountNames));
  }

  // 4. Wypłata z konta karty od razu, także dla starszych połówek. Tylko gdy wyciąg
  //    tego konta sięga daty zasilenia (stara historia nie rusza salda), a saldo
  //    nie zostało potem ustawione ręcznie (otwarcie, uzgodnienie).
  const pendingDebitFor = (inflow: AutoPairTx, sourceId: string): PendingDebit | undefined => {
    let covered = false;
    for (const tx of rows) {
      if (tx.account_id !== sourceId) continue;
      if ((isOpeningBalanceTx(tx) || isBalanceAdjustmentTx(tx)) && tx.date >= inflow.date) return undefined;
      if (isImportedSource(tx.source) && !isAwaitingDebit(tx) && tx.date <= inflow.date) covered = true;
    }
    if (!covered) return undefined;
    return {
      transferId: stableUuid(`topup-transfer:${inflow.id}`),
      row: {
        id: stableUuid(`topup-debit:${inflow.id}`),
        account_id: sourceId,
        date: inflow.date,
        amount: money(-inflow.amount),
        payee: transferLegPayee(-inflow.amount, accountNames.get(inflow.account_id)),
        memo: AWAITING_DEBIT_MEMO,
        source: "import",
        cleared: false,
        category_id: null,
        transfer_account_id: inflow.account_id,
      },
    };
  };
  const byId = new Map(rows.map((tx) => [tx.id, tx]));
  for (const half of halfLegs) {
    half.pendingDebit = pendingDebitFor(byId.get(half.id)!, half.row.transfer_account_id as string);
  }
  for (const tx of halves) {
    if (used.has(tx.id) || tx.transfer_id || !isImportedSource(tx.source) || !isCardTopUpInflow(tx)) continue;
    const pendingDebit = pendingDebitFor(tx, tx.transfer_account_id!);
    if (pendingDebit) halfLegs.push({ ...halfLegUpdate(tx, tx.transfer_account_id!, accountNames), pendingDebit });
  }

  return { confirmed, pairs, halves: halfLegs, learnedCards };
}

/**
 * Heurystyka konta źródłowego zasilenia kartą, gdy nie ma wpisu w mapie kart
 * ani domyślnego konta: jedyne inne konto z importu bankowego w rodzinie, a przy
 * kilku — to, z którego dotąd najczęściej parowały się zasilenia. Remis albo
 * brak historii = nie zgadujemy (null).
 */
export function guessTopUpSource(
  receivingAccountId: string,
  importedAccounts: ReadonlySet<string>,
  topUpSources: ReadonlyMap<string, number>
): string | null {
  const others = Array.from(importedAccounts).filter((id) => id !== receivingAccountId);
  if (others.length === 1) return others[0]!;
  if (others.length === 0) return null;
  let best: string | null = null;
  let bestCount = 0;
  let tie = false;
  for (const id of others) {
    const count = topUpSources.get(id) ?? 0;
    if (count > bestCount) {
      best = id;
      bestCount = count;
      tie = false;
    } else if (count === bestCount && count > 0) {
      tie = true;
    }
  }
  return tie || bestCount === 0 ? null : best;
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

  const remove = async (id: string) =>
    (await supabase.from("transactions").delete().eq("id", id).eq("family_id", familyId)) as unknown as {
      error: { message: string } | null;
    };

  for (const { removeId, debit, inflow } of plan.confirmed ?? []) {
    const first = await write(debit.id, debit.row);
    const second = first.data ? await write(inflow.id, inflow.row) : first;
    const removed = second.data ? await remove(removeId) : null;
    if (!removed || removed.error) {
      if (first.data) await write(debit.id, debit.revert);
      if (first.data && second.data) await write(inflow.id, inflow.revert);
      errors.push(`Potwierdzenie zasilenia ${inflow.id.slice(0, 8)}…: ${removed?.error?.message ?? second.error ?? "błąd zapisu"}`);
      continue;
    }
    paired += 1;
  }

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
    const debit = half.pendingDebit;
    if (debit) {
      const inserted = (await supabase
        .from("transactions")
        .insert({ ...debit.row, family_id: familyId, transfer_id: debit.transferId })) as unknown as {
        error: { message: string } | null;
      };
      if (inserted.error) {
        // Ten sam identyfikator = równoległy przebieg już to zrobił.
        if (!/duplicate key/i.test(inserted.error.message)) {
          errors.push(`Wypłata na zasilenie ${half.id.slice(0, 8)}…: ${inserted.error.message}`);
        }
        continue;
      }
    }
    const saved = await write(half.id, debit ? { ...half.row, transfer_id: debit.transferId } : half.row);
    if (!saved.data) {
      if (debit) await remove(debit.row.id);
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
  const defaultTopUpAccount =
    options.defaultTopUpAccount !== undefined ? options.defaultTopUpAccount : await loadCardTopUpAccount(supabase, familyId);
  const plan = planTransferAutoPairs(rows, {
    accountNames,
    cardAccounts: options.cardAccounts ?? familyCards?.map,
    defaultTopUpAccount,
    slackDays: options.slackDays ?? TRANSFER_DATE_SLACK_DAYS,
    cardTopUpSlackDays: options.cardTopUpSlackDays ?? TRANSFER_CARD_TOPUP_SLACK_DAYS,
  });
  const result =
    plan.confirmed.length === 0 && plan.pairs.length === 0 && plan.halves.length === 0
      ? { paired: 0, cardTopUps: 0, errors: [] as string[] }
      : await applyTransferAutoPairs(supabase, familyId, plan);
  if (familyCards && plan.learnedCards.length > 0) {
    const remembered = await rememberCardEndings(supabase, familyId, plan.learnedCards, familyCards);
    result.errors.push(...remembered.errors);
  }
  return result;
}

