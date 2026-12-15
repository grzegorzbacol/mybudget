import { isSchemaLagError } from "./schema";

/**
 * Mapa końcówek kart → konto. Wpływ „Apple Pay Top-Up by *7118” na Revolucie
 * to zasilenie kartą *7118; jeśli ta karta należy do eKonta, wpływ jest
 * transferem z eKonta — nawet zanim mBank zaksięguje obciążenie karty.
 * Źródło: `accounts.card_endings` (migracja 023), wpisywane ręcznie w edycji
 * konta albo zapamiętywane przez autoparę, gdy sparuje top-up z obciążeniem.
 */

/** „1 zasilenie kartą”, „3 zasilenia kartą”, „5 zasileń kartą”. */
export function formatCardTopUpCount(n: number): string {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (n === 1) return "1 zasilenie kartą";
  if (last >= 2 && last <= 4 && (abs < 12 || abs > 14)) return `${n} zasilenia kartą`;
  return `${n} zasileń kartą`;
}

/** Końcówka karty: dokładnie 4 cyfry. */
const CARD_ENDING_RE = /^\d{4}$/;

/** Jedna końcówka z dowolnego zapisu („*7118”, „ 7118 ”); null, gdy to nie 4 cyfry. */
export function normalizeCardEnding(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const digits = String(value).replace(/\D/g, "");
  return CARD_ENDING_RE.test(digits) && String(value).replace(/[\s*•x]/gi, "") === digits ? digits : null;
}

/** Tekst z pola formularza („7118, 1234”) → lista końcówek; nieprawidłowe fragmenty w `invalid`. */
export function parseCardEndingsInput(text: string): { endings: string[]; invalid: string[] } {
  const endings: string[] = [];
  const invalid: string[] = [];
  for (const part of text.split(/[,;\n]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const ending = normalizeCardEnding(trimmed);
    if (!ending) invalid.push(trimmed);
    else if (!endings.includes(ending)) endings.push(ending);
  }
  return { endings, invalid };
}

export type CardEndingSource = { id: string; card_endings?: unknown };

/** `card_endings` z wiersza konta (kolumna tekstowa[] albo brak) → lista 4-cyfrowych końcówek. */
export function cardEndingsOf(row: Pick<CardEndingSource, "card_endings">): string[] {
  if (!Array.isArray(row.card_endings)) return [];
  const out: string[] = [];
  for (const value of row.card_endings) {
    const ending = normalizeCardEnding(value);
    if (ending && !out.includes(ending)) out.push(ending);
  }
  return out;
}

/**
 * Końcówka → konto, tylko wpisy jednoznaczne. Ta sama końcówka przy dwóch
 * kontach (dwie karty *7118 w rodzinie) nie trafia do mapy — nie zgadujemy.
 */
export function cardAccountMap(accounts: Iterable<CardEndingSource>): {
  map: Map<string, string>;
  ambiguous: string[];
} {
  const owners = new Map<string, Set<string>>();
  for (const account of accounts) {
    for (const ending of cardEndingsOf(account)) {
      let set = owners.get(ending);
      if (!set) {
        set = new Set();
        owners.set(ending, set);
      }
      set.add(account.id);
    }
  }
  const map = new Map<string, string>();
  const ambiguous: string[] = [];
  for (const [ending, ids] of Array.from(owners.entries())) {
    if (ids.size === 1) map.set(ending, Array.from(ids)[0]!);
    else ambiguous.push(ending);
  }
  return { map, ambiguous };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CardEndingClient = { from: (relation: string) => any };

export type FamilyCardEndings = {
  /** Konto → jego końcówki (surowo, także te niejednoznaczne). */
  byAccount: Map<string, string[]>;
  /** Końcówka → konto, tylko jednoznaczne. */
  map: Map<string, string>;
  /** Kolumna istnieje w bazie (false: stary schemat przed migracją 023 — nic nie zapisujemy). */
  available: boolean;
};

export async function loadFamilyCardEndings(
  supabase: CardEndingClient,
  familyId: string
): Promise<FamilyCardEndings> {
  const { data, error } = await supabase.from("accounts").select("id, card_endings").eq("family_id", familyId);
  if (error) {
    if (!isSchemaLagError(error.message)) console.warn(`[card-endings] odczyt kont: ${error.message}`);
    return { byAccount: new Map(), map: new Map(), available: false };
  }
  const rows = (Array.isArray(data) ? data : []).filter(
    (row): row is CardEndingSource => typeof (row as { id?: unknown }).id === "string"
  );
  const byAccount = new Map<string, string[]>();
  for (const row of rows) byAccount.set(row.id, cardEndingsOf(row));
  return { byAccount, map: cardAccountMap(rows).map, available: true };
}

/** Domyślne konto zasileń kartą rodziny (families.card_topup_account_id); null także na starym schemacie. */
export async function loadCardTopUpAccount(supabase: CardEndingClient, familyId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("families")
    .select("card_topup_account_id")
    .eq("id", familyId)
    .maybeSingle();
  if (error) {
    if (!isSchemaLagError(error.message)) console.warn(`[card-endings] odczyt konta zasileń: ${error.message}`);
    return null;
  }
  const value = (data as { card_topup_account_id?: unknown } | null)?.card_topup_account_id;
  return typeof value === "string" && value ? value : null;
}

export type LearnedCard = { last4: string; accountId: string };

/**
 * Zapamiętuje końcówki nauczone z par „zasilenie kartą” przy koncie obciążonym.
 * Pomija końcówkę już znaną przy tym koncie oraz taką, którą ma inne konto
 * (nie przenosimy karty między kontami w ciemno). Stary schemat: nic.
 */
export async function rememberCardEndings(
  supabase: CardEndingClient,
  familyId: string,
  learned: readonly LearnedCard[],
  known: FamilyCardEndings
): Promise<{ saved: number; errors: string[] }> {
  if (!known.available || learned.length === 0) return { saved: 0, errors: [] };
  const additions = new Map<string, string[]>();
  for (const { last4, accountId } of learned) {
    const owners = Array.from(known.byAccount.entries())
      .filter(([, endings]) => endings.includes(last4))
      .map(([id]) => id);
    if (owners.length > 0) continue;
    const pending = additions.get(accountId) ?? [];
    if (!pending.includes(last4)) pending.push(last4);
    additions.set(accountId, pending);
  }
  // Ta sama końcówka nauczona dla dwóch kont w jednym biegu — zostawiamy bez wpisu.
  const seen = new Map<string, number>();
  for (const endings of Array.from(additions.values())) {
    for (const ending of endings) seen.set(ending, (seen.get(ending) ?? 0) + 1);
  }
  let saved = 0;
  const errors: string[] = [];
  for (const [accountId, endings] of Array.from(additions.entries())) {
    const unique = endings.filter((ending) => (seen.get(ending) ?? 0) === 1);
    if (unique.length === 0) continue;
    const next = [...(known.byAccount.get(accountId) ?? []), ...unique];
    const { error } = await supabase
      .from("accounts")
      .update({ card_endings: next })
      .eq("id", accountId)
      .eq("family_id", familyId);
    if (error) {
      if (!isSchemaLagError(error.message)) errors.push(`Końcówki kart konta ${accountId.slice(0, 8)}…: ${error.message}`);
      continue;
    }
    known.byAccount.set(accountId, next);
    for (const ending of unique) known.map.set(ending, accountId);
    saved += unique.length;
  }
  return { saved, errors };
}
