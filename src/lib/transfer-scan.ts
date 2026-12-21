import { money } from "./money";
import { daysBetween } from "./bank-screenshot-match";
import { isTransferTx } from "./budget";

export const TRANSFER_DATE_SLACK_DAYS = 3;

/**
 * Zasilenie kartą (np. „Apple Pay Top-Up by *7118” na Revolucie): u odbiorcy
 * księguje się od razu, a bank karty obciąża konto dopiero po rozliczeniu —
 * zwykle 1–3 dni, po weekendzie dłużej. Stąd szersze okno, ale tylko dla par,
 * w których obie strony wyglądają na tę samą operację (patrz `isCardTopUpPair`).
 */
export const TRANSFER_CARD_TOPUP_SLACK_DAYS = 6;

/**
 * Notatka wypłaty dopisanej przez aplikację przy zasileniu kartą, zanim bank
 * pokazał obciążenie. Po imporcie prawdziwego obciążenia taki wiersz znika.
 */
export const AWAITING_DEBIT_MEMO = "Czeka na potwierdzenie z banku";

export function isAwaitingDebit(tx: { memo?: string | null }): boolean {
  return String(tx.memo ?? "").startsWith(AWAITING_DEBIT_MEMO);
}

/** Wpływ „…Top-Up by *dddd” / „Apple Pay Top-Up” — zasilenie konta kartą z innego banku. */
const CARD_TOPUP_INFLOW_RE = /\btop[\s-]?up\b/i;

/**
 * Strona karty: obciążenie u operatora, którego zasilamy. mBank dla płatności
 * kartą oddaje nazwę akceptanta w stylu „REVOLUT**1234*” lub „Revolut”.
 */
const CARD_TOPUP_COUNTERPARTY_RE = /revolut/i;

export type TransferScanTx = {
  id: string;
  account_id: string;
  date: string;
  amount: number;
  payee: string;
  memo?: string | null;
  source?: string | null;
  category_id?: string | null;
  transfer_id?: string | null;
  transfer_account_id?: string | null;
};

/**
 * `amount` — przeciwstawne kwoty w oknie `slackDays` (klasyczny przelew własny),
 * `card_topup` — zasilenie kartą: wpływ „Top-Up” i obciążenie karty u operatora.
 */
export type TransferPairKind = "amount" | "card_topup";

export type TransferPair = {
  /** Noga wychodząca (kwota ujemna). */
  out: TransferScanTx;
  /** Noga przychodząca (kwota dodatnia). */
  in: TransferScanTx;
  /** Różnica dat w dniach (0 = ten sam dzień). */
  dayDiff: number;
  kind: TransferPairKind;
};

export type TransferScanOptions = {
  /** Okno dat dla przeciwstawnych kwot (domyślnie `TRANSFER_DATE_SLACK_DAYS`). */
  slackDays?: number;
  /** Okno dat dla zasileń kartą (domyślnie `TRANSFER_CARD_TOPUP_SLACK_DAYS`, nie mniej niż `slackDays`). */
  cardTopUpSlackDays?: number;
};

/** Korekty salda to wpisy techniczne — nigdy nie są nogą transferu. */
function isBalanceCorrection(payee: string): boolean {
  return payee.trim().toLowerCase() === "korekta salda";
}

function textOf(tx: Pick<TransferScanTx, "payee" | "memo">): string {
  return `${tx.payee} ${tx.memo ?? ""}`;
}

/** Wpływ, który sam mówi, że jest zasileniem kartą („Apple Pay Top-Up by *7118”). */
export function isCardTopUpInflow(tx: Pick<TransferScanTx, "amount" | "payee" | "memo">): boolean {
  return tx.amount > 0 && CARD_TOPUP_INFLOW_RE.test(textOf(tx));
}

/** Końcówka karty w opisie zasilenia: „…Top-Up by *7118”, „**** 7118”. */
const CARD_TOPUP_LAST4_RE = /(?:\*+|x{2,}|•+)\s?(\d{4})(?!\d)/i;

/** Ostatnie 4 cyfry karty, którą zasilono konto; null, gdy wpływ nie jest top-upem albo nie podaje karty. */
export function cardTopUpLast4(tx: Pick<TransferScanTx, "amount" | "payee" | "memo">): string | null {
  if (!isCardTopUpInflow(tx)) return null;
  const match = CARD_TOPUP_LAST4_RE.exec(textOf(tx));
  return match ? match[1]! : null;
}

/**
 * Zasilenie kartą, które w rejestrze wciąż jest przychodem: autopara nie
 * ustaliła konta źródłowego (brak obciążenia, mapy kart i domyślnego konta) —
 * czeka, aż użytkownik wskaże konto (oznaczenie w liście).
 */
export function needsCardTopUpSource(tx: {
  amount: number;
  payee?: string | null;
  memo?: string | null;
  transfer_id?: string | null;
  transfer_account_id?: string | null;
}): boolean {
  if (isTransferTx(tx)) return false;
  return isCardTopUpInflow({ amount: tx.amount, payee: tx.payee ?? "", memo: tx.memo });
}

/** Obciążenie karty u operatora, którego się zasila („REVOLUT**1234*”). */
export function isCardTopUpCharge(tx: Pick<TransferScanTx, "amount" | "payee" | "memo">): boolean {
  return tx.amount < 0 && CARD_TOPUP_COUNTERPARTY_RE.test(textOf(tx));
}

/** Obie strony tej samej operacji: „Top-Up” u odbiorcy i obciążenie karty u operatora. */
export function isCardTopUpPair(out: TransferScanTx, inflow: TransferScanTx): boolean {
  return isCardTopUpInflow(inflow) && isCardTopUpCharge(out);
}

function resolveOptions(options: number | TransferScanOptions | undefined): Required<TransferScanOptions> {
  const resolved: TransferScanOptions = typeof options === "number" ? { slackDays: options } : (options ?? {});
  const slackDays = resolved.slackDays ?? TRANSFER_DATE_SLACK_DAYS;
  return {
    slackDays,
    cardTopUpSlackDays: Math.max(slackDays, resolved.cardTopUpSlackDays ?? TRANSFER_CARD_TOPUP_SLACK_DAYS),
  };
}

/**
 * Paruje przeciwstawne kwoty na różnych kontach w oknie `slackDays` dni:
 * wpłata +X na konto B i wypłata −X z konta A to prawdopodobnie przelew własny.
 * Zasilenie kartą („Apple Pay Top-Up by *7118” ↔ „REVOLUT**…”) dostaje szersze
 * okno `cardTopUpSlackDays` i pierwszeństwo przed zbieżnością samej kwoty; wpływ
 * rozpoznany jako top-up kartą paruje się WYŁĄCZNIE z obciążeniem karty u tego
 * operatora — nie z zakupem w sklepie o tej samej kwocie ani z przelewem.
 * Pomija istniejące transfery i korekty salda. Parowanie zachłanne 1:1 —
 * każda noga trafia najwyżej do jednej pary, najpierw najpewniejsze.
 */
export function findTransferPairs(
  rows: TransferScanTx[],
  options: number | TransferScanOptions = TRANSFER_DATE_SLACK_DAYS
): TransferPair[] {
  const { slackDays, cardTopUpSlackDays } = resolveOptions(options);
  const candidates = rows.filter(
    (tx) => !isTransferTx(tx) && money(tx.amount) !== 0 && !isBalanceCorrection(tx.payee)
  );

  const groups = new Map<number, { outs: TransferScanTx[]; ins: TransferScanTx[] }>();
  for (const tx of candidates) {
    const key = Math.abs(money(tx.amount));
    let group = groups.get(key);
    if (!group) {
      group = { outs: [], ins: [] };
      groups.set(key, group);
    }
    (tx.amount < 0 ? group.outs : group.ins).push(tx);
  }

  const pairs: TransferPair[] = [];
  for (const group of Array.from(groups.values())) {
    if (group.outs.length === 0 || group.ins.length === 0) continue;

    // Wszystkie możliwe kombinacje w oknie dat, posortowane od najpewniejszych:
    // najpierw pary, w których obie strony mówią o tej samej operacji (top-up
    // kartą), potem najmniejsza różnica dat — te rezerwują nogi jako pierwsze.
    const options: TransferPair[] = [];
    for (const out of group.outs) {
      for (const inflow of group.ins) {
        if (out.account_id === inflow.account_id) continue;
        const dayDiff = daysBetween(out.date, inflow.date);
        if (dayDiff === null) continue;
        if (isCardTopUpInflow(inflow)) {
          if (!isCardTopUpCharge(out) || dayDiff > cardTopUpSlackDays) continue;
          options.push({ out, in: inflow, dayDiff, kind: "card_topup" });
          continue;
        }
        if (dayDiff > slackDays) continue;
        options.push({ out, in: inflow, dayDiff, kind: "amount" });
      }
    }
    options.sort(
      (a, b) =>
        Number(b.kind === "card_topup") - Number(a.kind === "card_topup") ||
        a.dayDiff - b.dayDiff ||
        a.out.date.localeCompare(b.out.date)
    );

    const used = new Set<string>();
    for (const option of options) {
      if (used.has(option.out.id) || used.has(option.in.id)) continue;
      used.add(option.out.id);
      used.add(option.in.id);
      pairs.push(option);
    }
  }

  // Stabilna kolejność dla UI: najnowsze pary najpierw.
  pairs.sort((a, b) => b.in.date.localeCompare(a.in.date));
  return pairs;
}
