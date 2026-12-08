import { money } from "./money";
import { daysBetween } from "./bank-screenshot-match";
import { isTransferTx } from "./budget";

export const TRANSFER_DATE_SLACK_DAYS = 3;

export type TransferScanTx = {
  id: string;
  account_id: string;
  date: string;
  amount: number;
  payee: string;
  source?: string | null;
  category_id?: string | null;
  transfer_id?: string | null;
  transfer_account_id?: string | null;
};

export type TransferPair = {
  /** Noga wychodząca (kwota ujemna). */
  out: TransferScanTx;
  /** Noga przychodząca (kwota dodatnia). */
  in: TransferScanTx;
  /** Różnica dat w dniach (0 = ten sam dzień). */
  dayDiff: number;
};

/** Korekty salda to wpisy techniczne — nigdy nie są nogą transferu. */
function isBalanceCorrection(payee: string): boolean {
  return payee.trim().toLowerCase() === "korekta salda";
}

/**
 * Paruje przeciwstawne kwoty na różnych kontach w oknie `slackDays` dni:
 * wpłata +X na konto B i wypłata −X z konta A to prawdopodobnie przelew własny.
 * Pomija istniejące transfery i korekty salda. Parowanie zachłanne 1:1 —
 * każda noga trafia najwyżej do jednej pary, najpierw najmniejsza różnica dat.
 */
export function findTransferPairs(
  rows: TransferScanTx[],
  slackDays = TRANSFER_DATE_SLACK_DAYS
): TransferPair[] {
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

    // Wszystkie możliwe kombinacje w oknie dat, posortowane po różnicy dat —
    // najpewniejsze pary (ten sam dzień) rezerwują nogi jako pierwsze.
    const options: Array<{ out: TransferScanTx; in: TransferScanTx; dayDiff: number }> = [];
    for (const out of group.outs) {
      for (const inflow of group.ins) {
        if (out.account_id === inflow.account_id) continue;
        const dayDiff = daysBetween(out.date, inflow.date);
        if (dayDiff === null || dayDiff > slackDays) continue;
        options.push({ out, in: inflow, dayDiff });
      }
    }
    options.sort((a, b) => a.dayDiff - b.dayDiff || a.out.date.localeCompare(b.out.date));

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
