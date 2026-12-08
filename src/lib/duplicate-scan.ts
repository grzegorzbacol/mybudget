import { money } from "./money";
import { isGenericBankPayee } from "./display-payee";
import { daysBetween } from "./bank-screenshot-match";

export const DUPLICATE_DATE_SLACK_DAYS = 1;

export type DuplicateScanTx = {
  id: string;
  account_id: string;
  date: string;
  amount: number;
  payee: string;
  memo?: string | null;
  source?: string | null;
  category_id?: string | null;
  transfer_id?: string | null;
};

export type DuplicatePair = {
  /** Transakcja do zostawienia (bogatsza: paragon Lidl, wpis ręczny, z kopertą). */
  keep: DuplicateScanTx;
  /** Kopia do usunięcia. */
  drop: DuplicateScanTx;
  /** true: identyczna data; false: różnica 1 dnia (data operacji vs księgowania). */
  exactDate: boolean;
};

/**
 * Keeper: paragon Lidl (splity + lista zakupów) > wpis ręczny > ma kopertę >
 * konkretna nazwa sklepu zamiast "ZAKUP PRZY UŻYCIU KARTY".
 */
function keeperScore(tx: DuplicateScanTx, receiptLinked: ReadonlySet<string>): number {
  let score = 0;
  if (receiptLinked.has(tx.id)) score += 8;
  if (tx.source && tx.source !== "import") score += 4;
  if (tx.category_id) score += 2;
  if (!isGenericBankPayee(tx.payee)) score += 1;
  return score;
}

/**
 * Znajduje pary duplikatów wśród już zapisanych transakcji: to samo konto,
 * ta sama kwota, data identyczna lub przesunięta o `slackDays` dni.
 * Dwa prawdziwe paragony Lidl o tej samej kwocie to nie duplikat (dedup po
 * external_id już je rozróżnił), podobnie dwa wpisy ręczne — parujemy tylko,
 * gdy przynajmniej jedna strona pochodzi z importu. Nogi transferów pomijamy.
 */
export function findImportDuplicatePairs(
  rows: DuplicateScanTx[],
  receiptLinked: ReadonlySet<string>,
  slackDays = DUPLICATE_DATE_SLACK_DAYS
): DuplicatePair[] {
  const groups = new Map<string, DuplicateScanTx[]>();
  for (const tx of rows) {
    if (tx.transfer_id) continue;
    if (money(tx.amount) === 0) continue;
    const key = `${tx.account_id}|${money(tx.amount)}`;
    const group = groups.get(key);
    if (group) group.push(tx);
    else groups.set(key, [tx]);
  }

  const pairs: DuplicatePair[] = [];
  for (const group of Array.from(groups.values())) {
    if (group.length < 2) continue;
    const sorted = [...group].sort((a, b) => a.date.localeCompare(b.date));
    const used = new Set<string>();
    for (let i = 0; i < sorted.length; i++) {
      const a = sorted[i];
      if (used.has(a.id)) continue;
      for (let j = i + 1; j < sorted.length; j++) {
        const b = sorted[j];
        if (used.has(b.id)) continue;
        const gap = daysBetween(a.date, b.date);
        if (gap === null) continue;
        if (gap > slackDays) break; // posortowane po dacie — dalej tylko większe odstępy

        const bothReceipts = receiptLinked.has(a.id) && receiptLinked.has(b.id);
        const anyImport = a.source === "import" || b.source === "import";
        if (bothReceipts || !anyImport) continue;

        const [keep, drop] = keeperScore(b, receiptLinked) > keeperScore(a, receiptLinked) ? [b, a] : [a, b];
        pairs.push({ keep, drop, exactDate: gap === 0 });
        used.add(a.id);
        used.add(b.id);
        break;
      }
    }
  }

  return pairs.sort((x, y) => y.keep.date.localeCompare(x.keep.date));
}
