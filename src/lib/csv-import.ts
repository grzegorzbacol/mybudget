import { decodeBankFileBytes } from "./csv-encoding";
import { importPayeeFields, isGenericBankPayee, pickRichestDescription } from "./display-payee";
import { money } from "./money";

export interface CsvRow {
  /** Data księgowania (Revolut: Completed Date). */
  date: string;
  payee: string;
  amount: number;
  memo?: string;
  /**
   * Data zlecenia operacji, gdy bank podaje ją osobno (Revolut: Started Date).
   * Starsze importy zapisywały ją jako `date` — przy ponownym imporcie
   * taki wiersz nadal jest rozpoznawany po tej dacie.
   */
  startedDate?: string;
}

type BankFormat = "pko" | "ing" | "mbank" | "revolut" | "generic";

/** Waluta budżetu — wiersze Revoluta w innych walutach pomijamy (jak synchronizacja banku). */
const CSV_BUDGET_CURRENCY = "PLN";

/** Revolut: tylko zrealizowane operacje; PENDING to blokada (CSV nie śledzi jej zaksięgowania), REVERTED/DECLINED/FAILED nie ruszyły salda. */
const REVOLUT_IMPORTED_STATES = new Set(["COMPLETED"]);

function parseAmount(value: string): number {
  let cleaned = value
    .replace(/"/g, "")
    .replace(/\s/g, "")
    .replace(/PLN|EUR|USD|GBP|zł/gi, "");
  // Separator dziesiętny = ostatni z „,"/„."; wcześniejsze znaki to separatory tysięcy.
  if (cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".")) {
    cleaned = cleaned.replace(/\./g, "");
    const idx = cleaned.lastIndexOf(",");
    cleaned = cleaned.slice(0, idx).replace(/,/g, "") + "." + cleaned.slice(idx + 1);
  } else if (/^-?\d{1,3}(\.\d{3})+$/.test(cleaned)) {
    // Same kropki w grupach po 3 cyfry („1.500") to tysiące, nie ułamek.
    cleaned = cleaned.replace(/\./g, "");
  } else {
    cleaned = cleaned.replace(/,/g, "");
  }
  return parseFloat(cleaned) || 0;
}

function parseDate(value: string): string {
  const v = value.replace(/"/g, "").trim();
  if (v.includes(".")) {
    const [d, m, y] = v.split(".");
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }
  return v.slice(0, 10);
}

function splitLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/** mBank opis often contains unquoted `;Merchant /City` — fold extras back into that field. */
function foldExtraField(cols: string[], expectedLength: number, fieldIdx: number): string[] {
  const extra = cols.length - expectedLength;
  if (extra <= 0 || fieldIdx < 0 || fieldIdx >= cols.length) return cols;
  const end = fieldIdx + extra + 1;
  if (end > cols.length) return cols;
  const merged = cols.slice(fieldIdx, end).join(";");
  return [...cols.slice(0, fieldIdx), merged, ...cols.slice(end)];
}

function descriptionIndex(format: BankFormat, headers: string[]): number {
  switch (format) {
    case "pko":
      return col(headers, "opis");
    case "ing":
      return col(headers, "tytuł", "tytul");
    case "mbank": {
      // Zestawienie: extras live in #Tytuł (`PRZY UŻYCIU KARTY;Biedronka /Ruda`), not #Opis.
      const tytul = col(headers, "tytuł", "tytul");
      if (tytul >= 0) return tytul;
      return col(headers, "opis");
    }
    case "revolut":
      return exactCol(headers, "description");
    default:
      return col(headers, "payee", "tytuł", "tytul", "opis", "kontrahent");
  }
}

function cell(headers: string[], cols: string[], ...needles: string[]): string {
  const index = col(headers, ...needles);
  return index >= 0 ? (cols[index] ?? "").trim() : "";
}

function rawPayeeText(format: BankFormat, headers: string[], cols: string[]): string {
  if (format === "mbank") {
    // Through #26 we stored only #Opis operacji (ZAKUP PRZY UŻYCIU KARTY) and memo
    // "Import mBank". Merchant lives in #Tytuł / #Nadawca/Odbiorca — those were dropped.
    return pickRichestDescription([
      cell(headers, cols, "tytuł", "tytul"),
      cell(headers, cols, "nadawca", "odbiorca", "kontrahent"),
      cell(headers, cols, "opis"),
    ]);
  }
  if (format === "ing") {
    return pickRichestDescription([
      cell(headers, cols, "tytuł", "tytul"),
      cell(headers, cols, "opis"),
    ]);
  }
  const descIdx = descriptionIndex(format, headers);
  return descIdx >= 0 ? (cols[descIdx] ?? "") : "";
}

function looksLikeHeader(headers: string[]): boolean {
  const joined = headers.join(" ").toLowerCase();
  return (
    joined.includes("data operacji") ||
    joined.includes("data księgowania") ||
    joined.includes("data ksiegowania") ||
    (joined.includes("date") && (joined.includes("amount") || joined.includes("kwota")))
  );
}

export function detectBankFormat(headers: string[]): BankFormat {
  const h = headers.map((x) => x.toLowerCase());
  // Revolut: Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance
  if (
    h.some((x) => x === "started date") &&
    h.some((x) => x === "completed date") &&
    h.some((x) => x === "description") &&
    h.some((x) => x === "amount")
  ) {
    return "revolut";
  }
  const hashed = h.some((x) => x.startsWith("#"));
  const hasOpis = h.some((x) => x.includes("opis"));
  const hasTytul = h.some((x) => x.includes("tytuł") || x.includes("tytul"));
  if (hashed && (h.some((x) => x.includes("data operacji")) || (hasOpis && hasTytul))) return "mbank";
  if (h.some((x) => x.includes("data księgowania") || x.includes("data ksiegowania"))) return "ing";
  if (h.some((x) => x.includes("data operacji")) && h.some((x) => x.includes("kwota"))) return "pko";
  return "generic";
}

function findHeader(lines: string[]): { index: number; delimiter: string; headers: string[] } | null {
  for (let i = 0; i < Math.min(lines.length, 40); i++) {
    const delimiter = lines[i].includes(";") ? ";" : ",";
    const headers = splitLine(lines[i], delimiter);
    if (looksLikeHeader(headers)) {
      return { index: i, delimiter, headers };
    }
  }
  if (lines.length === 0) return null;
  const delimiter = lines[0].includes(";") ? ";" : ",";
  return { index: 0, delimiter, headers: splitLine(lines[0], delimiter) };
}

function col(headers: string[], ...needles: string[]): number {
  return headers.findIndex((header) => {
    const value = header.toLowerCase();
    return needles.some((needle) => value.includes(needle));
  });
}

function exactCol(headers: string[], name: string): number {
  return headers.findIndex((header) => header.trim().toLowerCase() === name);
}

/**
 * Wiersz eksportu Revoluta. Odbiorca = Description („Apple Pay Top-Up by *7118",
 * „Payment from Jan Kowalski", nazwa sklepu); data = Completed Date (księgowanie),
 * Started Date trafia do `startedDate` i do notatki, gdy się różni. Opłata
 * (Fee) jest osobną pozycją, bo Amount jej nie zawiera, a bank raportuje ją
 * oddzielnie. Zwraca [] dla wierszy w stanie innym niż COMPLETED i w obcej walucie.
 */
function parseRevolutRow(headers: string[], cols: string[]): CsvRow[] {
  const completed = cell(headers, cols, "completed date");
  const started = cell(headers, cols, "started date");
  const amountIdx = exactCol(headers, "amount");
  if (amountIdx < 0 || (!completed && !started)) return [];

  const state = cell(headers, cols, "state").toUpperCase();
  if (state && !REVOLUT_IMPORTED_STATES.has(state)) return [];
  const currency = cell(headers, cols, "currency").toUpperCase();
  if (currency && currency !== CSV_BUDGET_CURRENCY) return [];

  const type = cell(headers, cols, "type").toUpperCase();
  const date = parseDate(completed || started);
  const startedDate = started ? parseDate(started) : "";
  const description = (cols[exactCol(headers, "description")] ?? "").trim();
  const noteParts = [type, startedDate && startedDate !== date ? `zlecono ${startedDate}` : ""].filter(Boolean);
  const fallbackMemo = noteParts.length ? `Import Revolut (${noteParts.join(", ")})` : "Import Revolut";

  const rows: CsvRow[] = [];
  const main: CsvRow = {
    date,
    ...importPayeeFields(description || type, fallbackMemo),
    amount: parseAmount(cols[amountIdx]),
  };
  if (startedDate && startedDate !== date) main.startedDate = startedDate;
  rows.push(main);

  const fee = parseAmount(cell(headers, cols, "fee"));
  if (fee !== 0) {
    rows.push({
      date,
      payee: `Opłata Revolut${description ? `: ${description}` : ""}`,
      amount: -Math.abs(fee),
      memo: `Import Revolut (FEE${type ? ` ${type}` : ""})`,
    });
  }
  return rows;
}

export function parseBankCsvBytes(bytes: Uint8Array): CsvRow[] {
  return parseBankCsv(decodeBankFileBytes(bytes));
}

export function parseBankCsv(content: string): CsvRow[] {
  const lines = content.split(/\r?\n/).filter((line) => line.trim());
  const header = findHeader(lines);
  if (!header || lines.length < header.index + 2) return [];

  const { headers, delimiter, index } = header;
  const format = detectBankFormat(headers);
  const descIdx = descriptionIndex(format, headers);
  const rows: CsvRow[] = [];

  for (let i = index + 1; i < lines.length; i++) {
    const rawCols = splitLine(lines[i], delimiter);
    if (rawCols.length < 2) continue;
    if (rawCols[0].startsWith("#") && !/^\d/.test(rawCols[0].replace("#", ""))) continue;
    const cols = foldExtraField(rawCols, headers.length, descIdx);

    if (format === "revolut") {
      rows.push(...parseRevolutRow(headers, cols).filter((row) => row.date));
      continue;
    }

    let row: CsvRow | null = null;

    switch (format) {
      case "pko": {
        const dateIdx = col(headers, "data operacji");
        const amountIdx = headers.findIndex((h) => h.toLowerCase() === "kwota");
        if (dateIdx >= 0 && amountIdx >= 0) {
          row = {
            date: parseDate(cols[dateIdx]),
            ...importPayeeFields(rawPayeeText("pko", headers, cols), "Import PKO"),
            amount: parseAmount(cols[amountIdx]),
          };
        }
        break;
      }
      case "ing": {
        const dateIdx = col(headers, "data księgowania", "data ksiegowania");
        const amountIdx = col(headers, "kwota");
        if (dateIdx >= 0 && amountIdx >= 0) {
          row = {
            date: parseDate(cols[dateIdx]),
            ...importPayeeFields(rawPayeeText("ing", headers, cols), "Import ING"),
            amount: parseAmount(cols[amountIdx]),
          };
        }
        break;
      }
      case "mbank": {
        const dateIdx = col(headers, "data operacji");
        const amountIdx = col(headers, "kwota");
        if (dateIdx >= 0 && amountIdx >= 0) {
          row = {
            date: parseDate(cols[dateIdx]),
            ...importPayeeFields(rawPayeeText("mbank", headers, cols), "Import mBank"),
            amount: parseAmount(cols[amountIdx]),
          };
        }
        break;
      }
      default: {
        const dateIdx = col(headers, "date", "data operacji", "data");
        const amountIdx = col(headers, "amount", "kwota", "wartość", "wartosc");
        if (dateIdx >= 0 && amountIdx >= 0) {
          row = {
            date: parseDate(cols[dateIdx]),
            ...importPayeeFields(rawPayeeText("generic", headers, cols), "Import CSV"),
            amount: parseAmount(cols[amountIdx]),
          };
        }
      }
    }

    if (row && row.date) rows.push(row);
  }

  return rows;
}

export type ExistingImportTx = {
  id: string;
  date: string;
  amount: number;
  payee: string;
};

function sameAmount(a: number, b: number): boolean {
  return money(a) === money(b);
}

function sameDate(a: string, b: string): boolean {
  return a.slice(0, 10) === b.slice(0, 10);
}

/** Istniejący wiersz pasuje datą do importowanego: po dacie księgowania albo dacie zlecenia (stare importy Revoluta). */
function sameDateAsRow(tx: ExistingImportTx, row: CsvRow): boolean {
  return sameDate(tx.date, row.date) || (!!row.startedDate && sameDate(tx.date, row.startedDate));
}

/**
 * Re-import repair: fill merchant names on existing generic-op rows (same date+amount)
 * instead of inserting duplicates. Rows matching an existing transaction by
 * date+amount alone (e.g. a Lidl Plus receipt already synced) are skipped.
 */
export function planImportedPayeeUpdates<T extends CsvRow>(
  incoming: T[],
  existing: ExistingImportTx[]
): {
  updates: Array<{ id: string; payee: string; memo: string }>;
  inserts: T[];
  skipped: number;
} {
  const unused = existing.map((row) => ({ ...row, used: false }));
  const updates: Array<{ id: string; payee: string; memo: string }> = [];
  const inserts: T[] = [];
  let skipped = 0;

  for (const row of incoming) {
    const exact = unused.find(
      (tx) => !tx.used && sameDateAsRow(tx, row) && sameAmount(tx.amount, row.amount) && tx.payee === row.payee
    );
    if (exact) {
      exact.used = true;
      skipped += 1;
      continue;
    }

    const generic = unused.find(
      (tx) =>
        !tx.used &&
        sameDateAsRow(tx, row) &&
        sameAmount(tx.amount, row.amount) &&
        isGenericBankPayee(tx.payee) &&
        !isGenericBankPayee(row.payee)
    );
    if (generic) {
      generic.used = true;
      updates.push({
        id: generic.id,
        payee: row.payee,
        memo: row.memo ?? generic.payee,
      });
      continue;
    }

    // Ta sama data i kwota pod inną nazwą (paragon Lidl Plus "Lidl Ruda Śląska"
    // vs wiersz banku "LIDL SP. Z O.O.") to jedna transakcja — nie wstawiaj kopii.
    const sameMoment = unused.find(
      (tx) => !tx.used && sameDateAsRow(tx, row) && sameAmount(tx.amount, row.amount)
    );
    if (sameMoment) {
      sameMoment.used = true;
      skipped += 1;
      continue;
    }

    inserts.push(row);
  }

  return { updates, inserts, skipped };
}

