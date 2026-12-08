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

export type DuplicateMatchRow = { id: string; account_id: string; date: string; amount: number };

/**
 * Matcher duplikatów dla importów: to samo konto, ta sama kwota, data ±slackDays.
 * Każdy wiersz puli dopasowuje się najwyżej raz (jeden paragon „pochłania"
 * jedną transakcję bankową). Używany przy imporcie z banku (pula = paragony
 * Lidl) i przy imporcie Lidla (pula = transakcje z banku).
 */
export function buildDuplicateMatcher(rows: DuplicateMatchRow[], slackDays = DUPLICATE_DATE_SLACK_DAYS) {
  const groups = new Map<string, Array<{ id: string; date: string; used: boolean }>>();
  for (const row of rows) {
    const key = `${row.account_id}|${money(row.amount)}`;
    const group = groups.get(key);
    const entry = { id: row.id, date: row.date, used: false };
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return {
    /** Id dopasowanego wiersza puli (i oznacza go jako zużyty) albo null. */
    match(accountId: string, amount: number, date: string): string | null {
      const group = groups.get(`${accountId}|${money(amount)}`);
      if (!group) return null;
      for (const entry of group) {
        if (entry.used) continue;
        const gap = daysBetween(entry.date, date);
        if (gap !== null && gap <= slackDays) {
          entry.used = true;
          return entry.id;
        }
      }
      return null;
    },
  };
}

export type CrossAccountMatch = { id: string; account_id: string };

/**
 * Matcher duplikatów między kontami: ta sama kwota, data ±slackDays, konto
 * dowolne — wpis na wskazanym koncie ma pierwszeństwo przed wpisem na innym.
 * Płatność „inną kartą": paragon Lidl siedzi na koncie domyślnym integracji,
 * a bankowa kopia przychodzi na koncie faktycznie obciążonym — dopasowanie
 * wskazuje prawdziwe konto płatności. Każdy wiersz puli dopasowuje się
 * najwyżej raz.
 */
export function buildCrossAccountMatcher(rows: DuplicateMatchRow[], slackDays = DUPLICATE_DATE_SLACK_DAYS) {
  const groups = new Map<string, Array<{ id: string; account_id: string; date: string; used: boolean }>>();
  for (const row of rows) {
    const key = String(money(row.amount));
    const entry = { id: row.id, account_id: row.account_id, date: row.date, used: false };
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return {
    /** Dopasowany wiersz puli (oznaczany jako zużyty) albo null; preferuje to samo konto. */
    match(accountId: string, amount: number, date: string): CrossAccountMatch | null {
      const group = groups.get(String(money(amount)));
      if (!group) return null;
      let fallback: { id: string; account_id: string; date: string; used: boolean } | null = null;
      for (const entry of group) {
        if (entry.used) continue;
        const gap = daysBetween(entry.date, date);
        if (gap === null || gap > slackDays) continue;
        if (entry.account_id === accountId) {
          entry.used = true;
          return { id: entry.id, account_id: entry.account_id };
        }
        fallback = fallback ?? entry;
      }
      if (!fallback) return null;
      fallback.used = true;
      return { id: fallback.id, account_id: fallback.account_id };
    },
  };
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
