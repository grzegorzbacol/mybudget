import { randomUUID } from "node:crypto";
import {
  ENABLE_BANKING_PROVIDER,
  EnableBankingError,
  fetchAccountBalances,
  fetchAccountTransactions,
  pickLedgerComparableBalance,
  getEnableBankingConfig,
  type EbAccount,
  type EnableBankingConfig,
  type PsuHeaders,
  normalizeIban,
} from "./enable-banking";
import { buildPayeeCategoryRules, suggestCategoryForPayee } from "./categorize";
import { money } from "./money";
import { isCashAccount } from "./cash-split";
import type { Account } from "./types";
import {
  buildCrossAccountMatcher,
  DUPLICATE_DATE_SLACK_DAYS,
  FILE_BANK_DUPLICATE_SLACK_DAYS,
  type DuplicateMatchRow,
} from "./duplicate-scan";
import { isGenericBankPayee } from "./display-payee";
import { insertRowWithSchemaRepair, updateRowWithSchemaRepair } from "./schema-write";
import { isAwaitingDebit } from "./transfer-scan";
import { loadAccountNames, pairOwnTransfers, transferLegMemo, transferLegPayee } from "./transfer-autopair";
import { routeVatTransfers } from "./subaccount-transfers";
import { LIDL_PROVIDER } from "./lidl-plus";
import { isBalanceAdjustmentTx, isOpeningBalanceTx } from "./opening-balance";
import type { LidlSyncClient } from "./lidl-sync";
import { loadFamilyStartDate, loadLidlIntegration, pickLidlSyncUser } from "./lidl-sync";

/** Klient Supabase o tym samym luźnym kontrakcie co w lidl-sync. */
export type BankSyncClient = LidlSyncClient;

/** Waluta budżetu — konta bankowe w innych walutach nie są importowane. */
export const BUDGET_CURRENCY = "PLN";

// ---------------------------------------------------------------------------
// Kształt credentials w family_integrations (provider: enable_banking).
// Od wersji wielobankowej: lista połączeń (mBank + Revolut itd.) w jednym
// wierszu. Stary płaski kształt (jedna sesja mBanku) jest migrowany w locie
// jako połączenie o id LEGACY_CONNECTION_ID.
// ---------------------------------------------------------------------------

/** Id połączenia sprzed wersji wielobankowej — jego dedupe w imported_receipts nie ma prefiksu. */
export const LEGACY_CONNECTION_ID = "legacy";

export type BankConnection = {
  id: string;
  aspsp_name: string | null;
  aspsp_country: string | null;
  /** Sesja Enable Banking po autoryzacji w banku. */
  session_id?: string;
  valid_until?: string;
  /** Konta zwrócone przez bank (do pokazania w ustawieniach). */
  accounts?: EbAccount[];
  /** Mapowanie: uid konta w Enable Banking → id konta MyBudget. */
  account_map?: Record<string, string>;
};

/** Oczekująca autoryzacja (anty-CSRF state) — jedna naraz dla rodziny. */
export type PendingAuthorization = {
  state: string;
  aspsp_name: string;
  aspsp_country: string;
  /** Odnowienie zgody istniejącego połączenia; brak = nowe połączenie. */
  connection_id?: string;
  started_at?: string;
};

export type BankCredentials = {
  connections: BankConnection[];
  pending?: PendingAuthorization;
};

export function newConnectionId(): string {
  return randomUUID();
}

/** Konto nadaje się do importu tylko w walucie budżetu (PLN); brak waluty traktujemy jak PLN. */
export function isMappableAccount(account: Pick<EbAccount, "currency">): boolean {
  return !account.currency || account.currency.toUpperCase() === BUDGET_CURRENCY;
}

/** Klucz dedupe w imported_receipts: prefiks łączy transakcję z połączeniem (stare mBankowe wpisy są bez prefiksu). */
export function dedupeExternalId(connectionId: string, externalId: string): string {
  return connectionId === LEGACY_CONNECTION_ID ? externalId : `${connectionId}:${externalId}`;
}

function parseAccounts(raw: unknown): EbAccount[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .map((item) => item as { uid?: unknown; iban?: unknown; name?: unknown; currency?: unknown })
    .filter((item): item is { uid: string } & Record<string, unknown> => typeof item.uid === "string")
    .map((item) => ({
      uid: item.uid as string,
      iban: typeof item.iban === "string" ? item.iban : null,
      name: typeof item.name === "string" ? item.name : null,
      currency: typeof item.currency === "string" ? item.currency : null,
    }));
}

function parseAccountMap(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length > 0
    )
  );
}

function parseConnection(raw: unknown): BankConnection | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.id !== "string" || !row.id) return null;
  return {
    id: row.id,
    aspsp_name: typeof row.aspsp_name === "string" ? row.aspsp_name : null,
    aspsp_country: typeof row.aspsp_country === "string" ? row.aspsp_country : null,
    session_id: typeof row.session_id === "string" ? row.session_id : undefined,
    valid_until: typeof row.valid_until === "string" ? row.valid_until : undefined,
    accounts: parseAccounts(row.accounts),
    account_map: parseAccountMap(row.account_map),
  };
}

function parsePending(raw: unknown): PendingAuthorization | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const row = raw as Record<string, unknown>;
  if (typeof row.state !== "string" || !row.state) return undefined;
  return {
    state: row.state,
    aspsp_name: typeof row.aspsp_name === "string" ? row.aspsp_name : "mBank",
    aspsp_country: typeof row.aspsp_country === "string" ? row.aspsp_country : "PL",
    connection_id: typeof row.connection_id === "string" ? row.connection_id : undefined,
    started_at: typeof row.started_at === "string" ? row.started_at : undefined,
  };
}

export function parseBankCredentials(raw: unknown): BankCredentials {
  if (!raw || typeof raw !== "object") return { connections: [] };
  const row = raw as Record<string, unknown>;

  // Nowy kształt: { connections: [...], pending? }.
  if (Array.isArray(row.connections)) {
    return {
      connections: row.connections
        .map(parseConnection)
        .filter((connection): connection is BankConnection => connection !== null),
      pending: parsePending(row.pending),
    };
  }

  // Stary płaski kształt (jedno połączenie mBanku) → migracja w locie.
  const legacy: BankConnection = {
    id: LEGACY_CONNECTION_ID,
    aspsp_name: typeof row.aspsp_name === "string" ? row.aspsp_name : null,
    aspsp_country: typeof row.aspsp_country === "string" ? row.aspsp_country : null,
    session_id: typeof row.session_id === "string" ? row.session_id : undefined,
    valid_until: typeof row.valid_until === "string" ? row.valid_until : undefined,
    accounts: parseAccounts(row.accounts),
    account_map: parseAccountMap(row.account_map),
  };
  const hasLegacy = Boolean(legacy.session_id || legacy.aspsp_name || legacy.accounts?.length);
  const pending =
    typeof row.pending_state === "string" && row.pending_state
      ? {
          state: row.pending_state,
          aspsp_name: legacy.aspsp_name ?? "mBank",
          aspsp_country: legacy.aspsp_country ?? "PL",
          connection_id: hasLegacy ? LEGACY_CONNECTION_ID : undefined,
          started_at: typeof row.pending_started_at === "string" ? row.pending_started_at : undefined,
        }
      : undefined;
  return { connections: hasLegacy ? [legacy] : [], pending };
}

export function findConnection(credentials: BankCredentials, connectionId: string): BankConnection | null {
  return credentials.connections.find((connection) => connection.id === connectionId) ?? null;
}

export function hasConnectedBank(credentials: BankCredentials): boolean {
  return credentials.connections.some((connection) => Boolean(connection.session_id));
}

/** Nazwa banku do komunikatów i jako payee ostatniej szansy. */
export function connectionLabel(connection: Pick<BankConnection, "aspsp_name">): string {
  return connection.aspsp_name ?? "Bank";
}

export async function loadBankIntegration(supabase: BankSyncClient, familyId: string) {
  const { data, error } = await supabase
    .from("family_integrations")
    .select("credentials, last_sync_at")
    .eq("family_id", familyId)
    .eq("provider", ENABLE_BANKING_PROVIDER)
    .maybeSingle();
  if (error) return { error: error.message };
  if (!data || typeof data !== "object") return { integration: null };
  const row = data as { credentials?: unknown; last_sync_at?: unknown };
  return {
    integration: {
      credentials: parseBankCredentials(row.credentials),
      lastSyncAt: typeof row.last_sync_at === "string" ? row.last_sync_at : null,
    },
  };
}

export async function saveBankCredentials(
  supabase: BankSyncClient,
  familyId: string,
  credentials: BankCredentials
): Promise<{ error?: string }> {
  const { error } = await supabase.from("family_integrations").upsert(
    {
      family_id: familyId,
      provider: ENABLE_BANKING_PROVIDER,
      credentials,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "family_id,provider" }
  );
  return error ? { error: error.message } : {};
}

export async function deleteBankIntegration(
  supabase: BankSyncClient,
  familyId: string
): Promise<{ error?: string }> {
  const { error } = await supabase
    .from("family_integrations")
    .delete()
    .eq("family_id", familyId)
    .eq("provider", ENABLE_BANKING_PROVIDER);
  return error ? { error: error.message } : {};
}

// ---------------------------------------------------------------------------
// Synchronizacja.
// ---------------------------------------------------------------------------

export type BankSyncResult = {
  imported: number;
  skipped: number;
  /** Pominięte kopie transakcji, które istnieją już jako paragony (np. Lidl). */
  duplicates: number;
  /** Paragony przeniesione na konto faktycznie obciążone (płatność inną kartą). */
  reassigned: number;
  /** Paragony bez pokrycia w banku po okresie oczekiwania — prawdopodobnie gotówka. */
  flaggedCash: number;
  /** Nowe blokady (płatności czekające na zaksięgowanie) dodane jako niezaksięgowane. */
  pending: number;
  /** Blokady, które bank właśnie zaksięgował — ta sama transakcja, już potwierdzona. */
  confirmed: number;
  /** Ręczne, nierozliczone wpisy, które bank potwierdził (ta sama kwota i data) zamiast dołożyć kopię. */
  reconciled: number;
  /** Wiersze z importu pliku (CSV/OFX), które bank potwierdził (ta sama kwota, data ±kilka dni) zamiast dołożyć kopię. */
  fileDuplicates: number;
  /** Blokady zwolnione przez bank bez zaksięgowania — usunięte z budżetu. */
  released: number;
  /** Przelewy między własnymi kontami sparowane w transfer (nie liczą się jako wydatek + przychód). */
  transfersPaired: number;
  /** Przelewy VAT (podzielona płatność) przeksięgowane jako transfer na Subkonto VAT. */
  vatRouted: number;
  errors: string[];
  accountsSynced: number;
  /** Saldo według banku vs. saldo w rejestrze dla każdego zmapowanego konta, które odpowiedziało. */
  balances: BankBalanceCheck[];
  /** Ile kont ma saldo inne niż w banku (różnica ≥ 0,01). */
  balanceMismatches: number;
};

export type BankBalanceCheck = {
  accountId: string;
  accountName: string | null;
  /** Saldo z banku (typ w balanceType, np. ITAV = dostępne, CLBD = księgowe). */
  bankBalance: number;
  balanceType: string;
  /** Saldo w rejestrze MyBudget po tej synchronizacji. */
  ledgerBalance: number;
  /** bankBalance − ledgerBalance: tyle trzeba dodać do rejestru, by zgadzał się z bankiem. */
  diff: number;
  /** Czy zapis do accounts.bank_balance się udał (NULL w kolumnie → brak migracji 022). */
  stored: boolean;
};

export function isSessionExpired(validUntil: string | undefined, now: Date = new Date()): boolean {
  if (!validUntil) return false;
  const parsed = Date.parse(validUntil);
  if (Number.isNaN(parsed)) return false;
  return parsed <= now.getTime();
}

/** Dni do wygaśnięcia zgody (ujemne = wygasła); null gdy nieznane. */
export function daysUntilExpiry(validUntil: string | undefined, now: Date = new Date()): number | null {
  if (!validUntil) return null;
  const parsed = Date.parse(validUntil);
  if (Number.isNaN(parsed)) return null;
  return Math.floor((parsed - now.getTime()) / 86_400_000);
}

const SYNC_OVERLAP_DAYS = 5;
/** Bez rozszerzonej historii banki zwykle oddają max ~90 dni wstecz. */
const FIRST_SYNC_LOOKBACK_DAYS = 89;

export function computeDateFrom(options: {
  lastSyncAt: string | null;
  startDate: string | null;
  now?: Date;
}): string {
  const now = options.now ?? new Date();
  const floor = new Date(now.getTime() - FIRST_SYNC_LOOKBACK_DAYS * 86_400_000);
  let from = floor;
  if (options.lastSyncAt) {
    const last = Date.parse(options.lastSyncAt);
    if (!Number.isNaN(last)) {
      const overlap = new Date(last - SYNC_OVERLAP_DAYS * 86_400_000);
      if (overlap > from) from = overlap;
    }
  }
  const fromIso = from.toISOString().slice(0, 10);
  if (options.startDate && options.startDate > fromIso) return options.startDate;
  return fromIso;
}

function addDaysIso(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Pula transakcji z paragonów (imported_receipts innego providera niż bank,
 * np. Lidl Plus) na dowolnym koncie, od dateFrom minus zakładka. Paragon ma
 * szczegóły zakupów, więc przy zbiegu kwoty i daty (±1 dzień) bankowa kopia
 * przegrywa i nie jest importowana; paragon na innym koncie (płatność inną
 * kartą) jest przy tym przenoszony na konto faktycznie obciążone.
 */
async function loadReceiptDuplicateMatcher(
  supabase: BankSyncClient,
  familyId: string,
  dateFrom: string
) {
  const { data: receiptRows } = await supabase
    .from("imported_receipts")
    .select("transaction_id")
    .eq("family_id", familyId)
    .not("provider", "eq", ENABLE_BANKING_PROVIDER)
    .not("transaction_id", "is", null);
  const receiptIds = new Set(
    (Array.isArray(receiptRows) ? receiptRows : [])
      .map((row) => (row as { transaction_id?: unknown }).transaction_id)
      .filter((id): id is string => typeof id === "string" && id.length > 0)
  );
  if (receiptIds.size === 0) return buildCrossAccountMatcher([]);

  const { data: txRows } = await supabase
    .from("transactions")
    .select("id, account_id, date, amount")
    .eq("family_id", familyId)
    .gte("date", addDaysIso(dateFrom, -DUPLICATE_DATE_SLACK_DAYS));
  const pool = (Array.isArray(txRows) ? txRows : [])
    .map((row) => row as { id?: unknown; account_id?: unknown; date?: unknown; amount?: unknown })
    .filter(
      (row): row is { id: string; account_id: string; date: string; amount: number } =>
        typeof row.id === "string" &&
        receiptIds.has(row.id) &&
        typeof row.account_id === "string" &&
        typeof row.date === "string" &&
        typeof row.amount === "number"
    ) satisfies DuplicateMatchRow[];
  return buildCrossAccountMatcher(pool);
}

/** Historia skategoryzowanych transakcji → reguły payee → koperta. */
async function loadPayeeRules(supabase: BankSyncClient, familyId: string) {
  const { data } = await supabase
    .from("transactions")
    .select("payee, category_id, amount, date")
    .eq("family_id", familyId)
    .not("category_id", "is", null)
    .order("date", { ascending: false })
    .limit(400);
  return buildPayeeCategoryRules(
    (Array.isArray(data) ? data : []) as Array<{
      payee: string;
      category_id: string | null;
      amount?: number;
      date?: string;
    }>
  );
}

/** Po tylu dniach bez bankowego potwierdzenia paragon uznajemy za gotówkę. */
export const CASH_CONFIRM_DAYS = 4;

/**
 * Paragony Lidl bez pokrycia w banku to prawdopodobnie gotówka: przechodzą na
 * konto gotówkowe (jeśli bank zaksięguje płatność później, sync przeniesie
 * paragon na obciążone konto). Bez konta gotówkowego tylko je oznaczamy
 * (payment_unconfirmed = true → czerwone podświetlenie w rejestrze).
 * Sprawdzane są tylko paragony na domyślnym koncie integracji (ręcznie
 * przeniesionych nie ruszamy), starsze niż CASH_CONFIRM_DAYS (bank księguje
 * z opóźnieniem) i nie starsze niż okno tej synchronizacji. Wymaga, by konto
 * paragonów było zmapowane na bank — inaczej brak kopii niczego nie dowodzi.
 */
export async function flagUnconfirmedLidlReceipts(options: {
  supabase: BankSyncClient;
  familyId: string;
  mappedAccountIds: string[];
  dateFrom: string;
  now?: Date;
}): Promise<{ flagged: number; errors: string[] }> {
  const { supabase, familyId, mappedAccountIds, dateFrom } = options;
  const none = { flagged: 0, errors: [] as string[] };

  const lidl = await loadLidlIntegration(supabase, familyId);
  const lidlAccountId =
    "integration" in lidl && lidl.integration ? lidl.integration.accountId : null;
  if (!lidlAccountId || !mappedAccountIds.includes(lidlAccountId)) return none;

  const today = (options.now ?? new Date()).toISOString().slice(0, 10);
  const cutoff = addDaysIso(today, -CASH_CONFIRM_DAYS);
  if (cutoff < dateFrom) return none;

  const { data: txRows, error: txError } = await supabase
    .from("transactions")
    .select("id, date")
    .eq("family_id", familyId)
    .eq("account_id", lidlAccountId)
    .gte("date", dateFrom);
  if (txError) return { flagged: 0, errors: [`Weryfikacja gotówki: ${txError.message}`] };
  const candidateIds = (Array.isArray(txRows) ? txRows : [])
    .map((row) => row as { id?: unknown; date?: unknown })
    .filter(
      (row): row is { id: string; date: string } =>
        typeof row.id === "string" && typeof row.date === "string" && row.date <= cutoff
    )
    .map((row) => row.id);
  if (candidateIds.length === 0) return none;

  // Tylko transakcje z paragonów (np. Lidl Plus) — ręcznych wpisów nie ruszamy.
  const { data: receiptRows } = await supabase
    .from("imported_receipts")
    .select("transaction_id")
    .eq("family_id", familyId)
    .eq("provider", LIDL_PROVIDER)
    .in("transaction_id", candidateIds);
  const receiptIds = (Array.isArray(receiptRows) ? receiptRows : [])
    .map((row) => (row as { transaction_id?: unknown }).transaction_id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  if (receiptIds.length === 0) return none;

  // Potwierdzenie banku: wpis dedupe Enable Banking wskazujący paragon
  // (kopia pominięta przy imporcie banku albo usunięta przy imporcie Lidla).
  const { data: confirmedRows } = await supabase
    .from("imported_receipts")
    .select("transaction_id")
    .eq("family_id", familyId)
    .eq("provider", ENABLE_BANKING_PROVIDER)
    .in("transaction_id", receiptIds);
  const confirmed = new Set(
    (Array.isArray(confirmedRows) ? confirmedRows : [])
      .map((row) => (row as { transaction_id?: unknown }).transaction_id)
      .filter((id): id is string => typeof id === "string")
  );
  const unconfirmed = receiptIds.filter((id) => !confirmed.has(id));
  if (unconfirmed.length === 0) return none;

  const { data: accountRows } = await supabase
    .from("accounts")
    .select("id, name, type")
    .eq("family_id", familyId);
  const cashAccounts = (Array.isArray(accountRows) ? accountRows : [])
    .map((row) => row as { id: string; name: string; type: Account["type"] })
    .filter((account) => account.id !== lidlAccountId && isCashAccount(account));
  // Typ „cash” ma pierwszeństwo przed kontem tylko tak nazwanym.
  const cash = cashAccounts.find((account) => account.type === "cash") ?? cashAccounts[0];

  const write = await supabase
    .from("transactions")
    .update(cash ? { account_id: cash.id, payment_unconfirmed: false } : { payment_unconfirmed: true })
    .eq("family_id", familyId)
    .in("id", unconfirmed);
  if (write.error) {
    return { flagged: 0, errors: [`Weryfikacja gotówki: ${write.error.message}`] };
  }
  return { flagged: unconfirmed.length, errors: [] };
}

// ---------------------------------------------------------------------------
// Blokady (transakcje oczekujące). Wchodzą do budżetu od razu jako
// niezaksięgowane (cleared = false); wpis w imported_receipts z prefiksem
// `pdng:` śledzi je do chwili zaksięgowania albo zwolnienia przez bank.
// ---------------------------------------------------------------------------

/** Blokada może wisieć kilka dni; po tylu bez śladu w banku uznajemy ją za zwolnioną. */
export const PENDING_MAX_DAYS = 14;

/** Otwarta blokada — bank jeszcze jej nie zaksięgował. */
export function pendingExternalId(connectionId: string, externalId: string): string {
  return dedupeExternalId(connectionId, `pdng:${externalId}`);
}

/** Blokada już rozliczona — wpis zostaje, by bank nie wprowadził jej drugi raz. */
export function settledPendingExternalId(connectionId: string, externalId: string): string {
  return dedupeExternalId(connectionId, `pdngdone:${externalId}`);
}

export type OpenPending = {
  externalId: string;
  id: string;
  date: string;
  amount: number;
  /** Noga przelewu własnego — nie usuwamy jej, by nie osierocić drugiej strony. */
  transfer: boolean;
  used: boolean;
};

/**
 * Dopasowuje zaksięgowaną transakcję do otwartej blokady na tym samym koncie:
 * ta sama kwota, blokada najwyżej PENDING_MAX_DAYS przed księgowaniem
 * (i do 1 dnia po — strefy czasowe). Przy kilku kandydatach wygrywa najbliższa data.
 */
export function matchOpenPending(
  open: OpenPending[],
  booked: { amount: number; date: string }
): OpenPending | null {
  const earliest = addDaysIso(booked.date, -PENDING_MAX_DAYS);
  const latest = addDaysIso(booked.date, 1);
  let best: OpenPending | null = null;
  let bestDiff = Infinity;
  for (const candidate of open) {
    if (candidate.used) continue;
    if (Math.abs(candidate.amount - booked.amount) >= 0.005) continue;
    if (candidate.date < earliest || candidate.date > latest) continue;
    const diff = Math.abs(Date.parse(candidate.date) - Date.parse(booked.date));
    if (diff < bestDiff) {
      best = candidate;
      bestDiff = diff;
    }
  }
  return best;
}

/**
 * Ręczny wpis bez odhaczenia „rozliczone” to zapowiedź tego, co bank dopiero
 * pokaże (przelew wpisany z pamięci, zanim import go dowiózł). Zaksięgowana
 * transakcja o tej samej kwocie na tym koncie w oknie ±MANUAL_MATCH_SLACK_DAYS
 * potwierdza ten wpis, zamiast wejść drugi raz obok niego.
 */
export const MANUAL_MATCH_SLACK_DAYS = 3;

export function matchUnclearedManual<T extends Pick<OpenPending, "date" | "amount" | "used">>(
  open: T[],
  booked: { amount: number; date: string },
  slackDays = MANUAL_MATCH_SLACK_DAYS
): T | null {
  const earliest = addDaysIso(booked.date, -slackDays);
  const latest = addDaysIso(booked.date, slackDays);
  let best: T | null = null;
  let bestDiff = Infinity;
  for (const candidate of open) {
    if (candidate.used) continue;
    if (Math.abs(candidate.amount - booked.amount) >= 0.005) continue;
    if (candidate.date < earliest || candidate.date > latest) continue;
    const diff = Math.abs(Date.parse(candidate.date) - Date.parse(booked.date));
    if (diff < bestDiff) {
      best = candidate;
      bestDiff = diff;
    }
  }
  return best;
}

/** Ręczne, nierozliczone wpisy na koncie w oknie synchronizacji (bez sald początkowych i korekt). */
async function loadUnclearedManual(
  supabase: BankSyncClient,
  familyId: string,
  accountId: string,
  dateFrom: string
): Promise<OpenPending[]> {
  const loadTx = (columns: string) =>
    supabase
      .from("transactions")
      .select(columns)
      .eq("family_id", familyId)
      .eq("account_id", accountId)
      .eq("source", "manual")
      .eq("cleared", false)
      .gte("date", addDaysIso(dateFrom, -MANUAL_MATCH_SLACK_DAYS));
  let res = await loadTx("id, date, amount, payee, memo, transfer_id");
  if (res.error) res = await loadTx("id, date, amount, payee, memo");
  return (Array.isArray(res.data) ? res.data : [])
    .map(
      (row) =>
        row as { id?: unknown; date?: unknown; amount?: unknown; payee?: unknown; memo?: unknown; transfer_id?: unknown }
    )
    .filter(
      (row): row is { id: string; date: string; amount: unknown; payee?: string; memo?: string; transfer_id?: unknown } =>
        typeof row.id === "string" && typeof row.date === "string"
    )
    .filter((row) => !isOpeningBalanceTx({ payee: row.payee ?? null, memo: row.memo ?? null }))
    .filter((row) => !isBalanceAdjustmentTx({ payee: row.payee ?? null }))
    .map((row) => ({
      externalId: "",
      id: row.id,
      date: row.date,
      amount: Number(row.amount),
      transfer: row.transfer_id != null,
      used: false,
    }));
}

/** Wiersz z importu pliku (CSV/OFX/zrzut) na koncie — kandydat na kopię operacji z banku. */
export type FileImportRow = OpenPending & { payee: string; memo: string | null; cleared: boolean };

/**
 * Wiersze z importu pliku na koncie w oknie synchronizacji (±zakładka): import
 * bez wpisu dedupe żadnego providera — ani bank, ani paragon ich nie wprowadził.
 * Plik ma datę operacji, bank datę księgowania (Revolut: Started vs Completed
 * Date), więc ta sama operacja może się różnić datą o kilka dni.
 */
async function loadFileImports(
  supabase: BankSyncClient,
  familyId: string,
  accountId: string,
  dateFrom: string
): Promise<FileImportRow[]> {
  const loadTx = (columns: string) =>
    supabase
      .from("transactions")
      .select(columns)
      .eq("family_id", familyId)
      .eq("account_id", accountId)
      .eq("source", "import")
      .gte("date", addDaysIso(dateFrom, -FILE_BANK_DUPLICATE_SLACK_DAYS));
  let res = await loadTx("id, date, amount, payee, memo, cleared, transfer_id");
  if (res.error) res = await loadTx("id, date, amount, payee, memo, cleared");
  const rows = (Array.isArray(res.data) ? res.data : [])
    .map(
      (row) =>
        row as {
          id?: unknown;
          date?: unknown;
          amount?: unknown;
          payee?: unknown;
          memo?: unknown;
          cleared?: unknown;
          transfer_id?: unknown;
        }
    )
    .filter(
      (row): row is { id: string; date: string; amount: unknown; payee?: unknown; memo?: unknown; cleared?: unknown; transfer_id?: unknown } =>
        typeof row.id === "string" && typeof row.date === "string"
    );
  if (rows.length === 0) return [];

  const { data: linkedRows } = await supabase
    .from("imported_receipts")
    .select("transaction_id")
    .eq("family_id", familyId)
    .in(
      "transaction_id",
      rows.map((row) => row.id)
    );
  const linked = new Set(
    (Array.isArray(linkedRows) ? linkedRows : []).map((row) =>
      String((row as { transaction_id?: unknown }).transaction_id)
    )
  );
  return rows
    // Dopisana wypłata na zasilenie to nie wiersz z pliku — zastępuje ją parowanie przelewów.
    .filter((row) => !linked.has(row.id) && !isAwaitingDebit({ memo: typeof row.memo === "string" ? row.memo : null }))
    .map((row) => ({
      externalId: "",
      id: row.id,
      date: row.date,
      amount: Number(row.amount),
      payee: typeof row.payee === "string" ? row.payee : "",
      memo: typeof row.memo === "string" ? row.memo : null,
      cleared: row.cleared !== false,
      transfer: row.transfer_id != null,
      used: false,
    }));
}

/** Pola do nadpisania w wierszu z pliku, gdy bank zna lepszego odbiorcę (plik miał tylko „Import CSV"). */
export function fileImportPatch(
  existing: Pick<FileImportRow, "payee" | "memo" | "cleared">,
  bank: { payee: string; memo: string | null }
): Record<string, unknown> | null {
  const patch: Record<string, unknown> = {};
  if (isGenericBankPayee(existing.payee) && bank.payee && !isGenericBankPayee(bank.payee)) {
    patch.payee = bank.payee;
    if (bank.memo) patch.memo = bank.memo;
  }
  if (!existing.cleared) patch.cleared = true;
  return Object.keys(patch).length > 0 ? patch : null;
}

/** Otwarte blokady połączenia na danym koncie (bez tych przejętych przez paragon). */
async function loadOpenPending(
  supabase: BankSyncClient,
  familyId: string,
  connectionId: string,
  accountId: string
): Promise<OpenPending[]> {
  const { data: trackRows } = await supabase
    .from("imported_receipts")
    .select("external_id, transaction_id")
    .eq("family_id", familyId)
    .eq("provider", ENABLE_BANKING_PROVIDER)
    .like("external_id", `${pendingExternalId(connectionId, "")}%`)
    .not("transaction_id", "is", null);
  const tracked = (Array.isArray(trackRows) ? trackRows : [])
    .map((row) => row as { external_id?: unknown; transaction_id?: unknown })
    .filter(
      (row): row is { external_id: string; transaction_id: string } =>
        typeof row.external_id === "string" && typeof row.transaction_id === "string"
    );
  if (tracked.length === 0) return [];
  const ids = tracked.map((row) => row.transaction_id);

  // Paragon (np. Lidl) mógł przejąć blokadę — taka transakcja nie jest już „nasza”.
  const { data: receiptRows } = await supabase
    .from("imported_receipts")
    .select("transaction_id")
    .eq("family_id", familyId)
    .not("provider", "eq", ENABLE_BANKING_PROVIDER)
    .in("transaction_id", ids);
  const takenOver = new Set(
    (Array.isArray(receiptRows) ? receiptRows : []).map((row) =>
      String((row as { transaction_id?: unknown }).transaction_id)
    )
  );

  const loadTx = (columns: string) =>
    supabase.from("transactions").select(columns).eq("family_id", familyId).in("id", ids);
  let txRes = await loadTx("id, account_id, date, amount, transfer_id");
  // Stary schemat bez kolumn transferu — wtedy żadna blokada nie jest nogą przelewu.
  if (txRes.error) txRes = await loadTx("id, account_id, date, amount");
  const txRows = txRes.data;
  const byId = new Map(
    (Array.isArray(txRows) ? txRows : [])
      .map(
        (row) =>
          row as { id?: unknown; account_id?: unknown; date?: unknown; amount?: unknown; transfer_id?: unknown }
      )
      .filter((row) => typeof row.id === "string" && row.account_id === accountId && typeof row.date === "string")
      .map((row) => [
        row.id as string,
        { date: row.date as string, amount: Number(row.amount), transfer: row.transfer_id != null },
      ])
  );
  return tracked
    .filter((row) => byId.has(row.transaction_id) && !takenOver.has(row.transaction_id))
    .map((row) => ({
      externalId: row.external_id,
      id: row.transaction_id,
      date: byId.get(row.transaction_id)!.date,
      amount: byId.get(row.transaction_id)!.amount,
      transfer: byId.get(row.transaction_id)!.transfer,
      used: false,
    }));
}

/**
 * Blokada, której bank już nie pokazuje i której nie zaksięgował, została
 * zwolniona. Starszych niż okno pobierania nie oceniamy (bank ich nie oddaje,
 * choć mogą wciąż wisieć) — chyba że przekroczyły PENDING_MAX_DAYS.
 */
export function isPendingReleased(
  pending: Pick<OpenPending, "externalId" | "date" | "used">,
  stillListed: ReadonlySet<string>,
  dateFrom: string,
  today: string
): boolean {
  if (pending.used || stillListed.has(pending.externalId)) return false;
  return pending.date >= dateFrom || pending.date < addDaysIso(today, -PENDING_MAX_DAYS);
}

/** Błąd pobrania konta w formie zrozumiałej dla użytkownika (429 = limit PSD2, nie awaria). */
export function describeFetchError(error: unknown): string {
  if (error instanceof EnableBankingError && error.status === 429) {
    return "bank wyczerpał dzienny limit pobrań w tle (PSD2: 4 na dobę) — spróbuj ponownie później, nic nie przepada";
  }
  return error instanceof Error ? error.message : "błąd pobierania";
}

/** IBAN → konto MyBudget dla wszystkich zmapowanych kont ze wszystkich połączeń. */
export function ownAccountsByIban(connections: BankConnection[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const connection of connections) {
    const accountMap = connection.account_map ?? {};
    for (const account of connection.accounts ?? []) {
      const iban = normalizeIban(account.iban);
      const accountId = accountMap[account.uid];
      if (iban && accountId) map.set(iban, accountId);
    }
  }
  return map;
}

export async function syncBankTransactions(options: {
  supabase: BankSyncClient;
  familyId: string;
  userId: string;
  config?: EnableBankingConfig | null;
  fetchImpl?: typeof fetch;
  now?: Date;
  /** Nagłówki PSU żądania użytkownika; brak = pobranie w tle (cron), limitowane przez bank. */
  psuHeaders?: PsuHeaders | null;
}): Promise<BankSyncResult | { error: string; status: number; code?: string }> {
  const { supabase, familyId, userId } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const config = options.config !== undefined ? options.config : getEnableBankingConfig();
  if (!config) {
    return { error: "Brak konfiguracji Enable Banking (ENABLE_BANKING_APP_ID / ENABLE_BANKING_PRIVATE_KEY)", status: 501 };
  }

  const loaded = await loadBankIntegration(supabase, familyId);
  if ("error" in loaded && loaded.error) return { error: loaded.error, status: 500 };
  const integration = "integration" in loaded ? loaded.integration : null;
  const credentials = integration?.credentials ?? { connections: [] };

  const connected = credentials.connections.filter((connection) => Boolean(connection.session_id));
  if (connected.length === 0) {
    return { error: "Bank nie jest połączony — autoryzuj dostęp w Ustawieniach", status: 400, code: "NOT_CONNECTED" };
  }
  const active = connected.filter((connection) => !isSessionExpired(connection.valid_until, options.now));
  if (active.length === 0) {
    return {
      error: "Zgoda PSD2 wygasła — połącz bank ponownie w Ustawieniach",
      status: 400,
      code: "SESSION_EXPIRED",
    };
  }
  const syncable = active.filter((connection) => Object.keys(connection.account_map ?? {}).length > 0);
  if (syncable.length === 0) {
    return { error: "Przypisz konta bankowe do kont MyBudget w Ustawieniach", status: 400, code: "NO_ACCOUNT_MAP" };
  }

  const startDate = await loadFamilyStartDate(supabase, familyId);
  const dateFrom = computeDateFrom({
    lastSyncAt: integration?.lastSyncAt ?? null,
    startDate,
    now: options.now,
  });

  const result: BankSyncResult = {
    imported: 0,
    skipped: 0,
    duplicates: 0,
    reassigned: 0,
    flaggedCash: 0,
    pending: 0,
    confirmed: 0,
    reconciled: 0,
    fileDuplicates: 0,
    released: 0,
    transfersPaired: 0,
    vatRouted: 0,
    errors: [],
    accountsSynced: 0,
    balances: [],
    balanceMismatches: 0,
  };
  /** Saldo z banku per konto MyBudget — porównane z rejestrem po całym imporcie. */
  const bankBalances = new Map<string, { amount: number; type: string }>();
  const payeeRules = await loadPayeeRules(supabase, familyId);
  const ibanToAccount = ownAccountsByIban(syncable);
  const accountNames = await loadAccountNames(supabase, familyId);
  const mappedAccountIds = Array.from(
    new Set(syncable.flatMap((connection) => Object.values(connection.account_map ?? {})))
  );
  const receiptMatcher = await loadReceiptDuplicateMatcher(supabase, familyId, dateFrom);
  let fetchFailures = 0;

  // Wygasłe połączenia nie blokują pozostałych, ale użytkownik ma o nich wiedzieć.
  for (const connection of connected) {
    if (isSessionExpired(connection.valid_until, options.now)) {
      result.errors.push(`${connectionLabel(connection)}: zgoda PSD2 wygasła — odnów połączenie w Ustawieniach`);
    }
  }

  for (const connection of syncable) {
    const label = connectionLabel(connection);
    const accountMap = connection.account_map ?? {};
    for (const uid of Object.keys(accountMap)) {
      const accountId = accountMap[uid];
      let transactions;
      try {
        transactions = await fetchAccountTransactions(
          config,
          uid,
          dateFrom,
          fetchImpl,
          label,
          options.psuHeaders ?? null
        );
      } catch (error) {
        fetchFailures += 1;
        result.errors.push(`${label}, konto ${uid.slice(0, 8)}…: ${describeFetchError(error)}`);
        continue;
      }
      result.accountsSynced += 1;

      // Saldo według banku — do porównania z rejestrem po imporcie. Błąd tutaj
      // nie przerywa importu transakcji ani nie liczy się jako błąd syncu.
      try {
        const picked = pickLedgerComparableBalance(
          await fetchAccountBalances(config, uid, fetchImpl, options.psuHeaders ?? null),
          BUDGET_CURRENCY
        );
        if (picked) bankBalances.set(accountId, { amount: picked.amount, type: picked.type });
      } catch (error) {
        console.warn(`[bank-sync] saldo konta ${uid.slice(0, 8)}…: ${describeFetchError(error)}`);
      }

      // Transakcje sprzed daty startu budżetu i w obcych walutach pomijamy
      // (budżet prowadzony jest w PLN; wielowalutowy Revolut zwraca też EUR itd.).
      const inRange = transactions.filter(
        (tx) => (!startDate || tx.date >= startDate) && (!tx.currency || tx.currency.toUpperCase() === BUDGET_CURRENCY)
      );
      result.skipped += transactions.length - inRange.length;
      const bookedRows = inRange.filter((tx) => tx.booked);
      const pendingRows = inRange.filter((tx) => !tx.booked);
      const openPending = await loadOpenPending(supabase, familyId, connection.id, accountId);
      if (inRange.length === 0 && openPending.length === 0) continue;
      const manualOpen = inRange.length > 0 ? await loadUnclearedManual(supabase, familyId, accountId, dateFrom) : [];
      const fileImports = inRange.length > 0 ? await loadFileImports(supabase, familyId, accountId, dateFrom) : [];

      const ids = [
        ...bookedRows.map((tx) => dedupeExternalId(connection.id, tx.externalId)),
        ...pendingRows.flatMap((tx) => [
          pendingExternalId(connection.id, tx.externalId),
          settledPendingExternalId(connection.id, tx.externalId),
        ]),
      ];
      const { data: knownRows } =
        ids.length > 0
          ? await supabase
              .from("imported_receipts")
              .select("external_id")
              .eq("family_id", familyId)
              .eq("provider", ENABLE_BANKING_PROVIDER)
              .in("external_id", ids)
          : { data: [] };
      const known = new Set(
        (Array.isArray(knownRows) ? knownRows : []).map((row) =>
          String((row as { external_id?: unknown }).external_id)
        )
      );

      for (const tx of bookedRows) {
        const externalId = dedupeExternalId(connection.id, tx.externalId);
        if (known.has(externalId)) {
          result.skipped += 1;
          continue;
        }
        // Bank zaksięgował wcześniejszą blokadę: ta sama transakcja zostaje
        // (z kopertą i ewentualnym powiązaniem w transfer), tylko przestaje
        // być oczekująca. Stary wpis śledzący zmienia się w „rozliczony”.
        const settled = matchOpenPending(openPending, tx);
        if (settled) {
          settled.used = true;
          const confirm = await supabase
            .from("transactions")
            .update({ cleared: true })
            .eq("id", settled.id)
            .eq("family_id", familyId);
          const dedupe = confirm.error
            ? confirm
            : await supabase.from("imported_receipts").insert({
                family_id: familyId,
                provider: ENABLE_BANKING_PROVIDER,
                external_id: externalId,
                transaction_id: settled.id,
              });
          if (dedupe.error) {
            result.errors.push(`Transakcja ${tx.date} ${tx.payee}: potwierdzenie blokady — ${dedupe.error.message}`);
            continue;
          }
          const settledId = settled.externalId.replace("pdng:", "pdngdone:");
          const retire = await supabase
            .from("imported_receipts")
            .update({ external_id: settledId })
            .eq("family_id", familyId)
            .eq("provider", ENABLE_BANKING_PROVIDER)
            .eq("external_id", settled.externalId);
          if (retire.error) {
            result.errors.push(`Transakcja ${tx.date} ${tx.payee}: zamknięcie blokady — ${retire.error.message}`);
          }
          result.confirmed += 1;
          continue;
        }
        // Użytkownik wpisał tę transakcję ręcznie, zanim bank ją dowiózł (wpis bez
        // odhaczenia „rozliczone”): bank ją potwierdza, kopia nie wchodzi.
        const manual = matchUnclearedManual(manualOpen, tx);
        if (manual) {
          manual.used = true;
          const confirm = await supabase
            .from("transactions")
            .update({ cleared: true })
            .eq("id", manual.id)
            .eq("family_id", familyId);
          const dedupe = confirm.error
            ? confirm
            : await supabase.from("imported_receipts").insert({
                family_id: familyId,
                provider: ENABLE_BANKING_PROVIDER,
                external_id: externalId,
                transaction_id: manual.id,
              });
          if (dedupe.error) {
            result.errors.push(`Transakcja ${tx.date} ${tx.payee}: potwierdzenie ręcznego wpisu — ${dedupe.error.message}`);
            continue;
          }
          result.reconciled += 1;
          continue;
        }
        // Ta sama płatność istnieje już jako paragon (np. Lidl Plus) — paragon
        // ma szczegóły zakupów i splity, więc bankowa kopia nie wchodzi.
        // Wpis dedupe wskazuje transakcję paragonu, by bank nie próbował znowu.
        if (tx.amount < 0) {
          const receiptMatch = receiptMatcher.match(accountId, tx.amount, tx.date);
          if (receiptMatch) {
            const dedupe = await supabase.from("imported_receipts").insert({
              family_id: familyId,
              provider: ENABLE_BANKING_PROVIDER,
              external_id: externalId,
              transaction_id: receiptMatch.id,
            });
            if (dedupe.error) {
              result.errors.push(`Transakcja ${tx.date} ${tx.payee}: dedup paragonu — ${dedupe.error.message}`);
            } else {
              result.duplicates += 1;
              // Bank dowiódł konta płatności: paragon z innego konta (np.
              // domyślnego konta Lidla) przechodzi na faktycznie obciążone,
              // a podejrzenie gotówki gaśnie.
              const moved = await updateRowWithSchemaRepair(
                async (row) => {
                  const once = await supabase
                    .from("transactions")
                    .update(row)
                    .eq("id", receiptMatch.id)
                    .eq("family_id", familyId)
                    .select("id")
                    .maybeSingle();
                  return { data: once.data as { id?: unknown } | null, error: once.error };
                },
                { account_id: accountId, payment_unconfirmed: false }
              );
              if (moved.error) {
                result.errors.push(
                  `Transakcja ${tx.date} ${tx.payee}: przeniesienie paragonu na konto płatności — ${moved.error}`
                );
              } else if (receiptMatch.account_id !== accountId) {
                result.reassigned += 1;
              }
            }
            continue;
          }
        }
        // Ta sama operacja weszła wcześniej z pliku (CSV/OFX): plik ma datę
        // zlecenia, bank datę księgowania, stąd szersze okno. Wiersz z pliku
        // zostaje (z kopertą), dostaje identyfikator banku i — gdy miał tylko
        // „Import CSV" — prawdziwego odbiorcę; kopia z banku nie wchodzi.
        const fileRow = matchUnclearedManual(fileImports, tx, FILE_BANK_DUPLICATE_SLACK_DAYS);
        if (fileRow) {
          fileRow.used = true;
          const patch = fileImportPatch(fileRow, tx);
          const repaired = patch
            ? await supabase.from("transactions").update(patch).eq("id", fileRow.id).eq("family_id", familyId)
            : { error: null };
          const dedupe = repaired.error
            ? repaired
            : await supabase.from("imported_receipts").insert({
                family_id: familyId,
                provider: ENABLE_BANKING_PROVIDER,
                external_id: externalId,
                transaction_id: fileRow.id,
              });
          if (dedupe.error) {
            result.errors.push(`Transakcja ${tx.date} ${tx.payee}: dedup wiersza z pliku — ${dedupe.error.message}`);
            continue;
          }
          result.fileDuplicates += 1;
          continue;
        }
        try {
          const ownTarget = tx.counterpartyIban ? ibanToAccount.get(tx.counterpartyIban) : undefined;
          const ownTransfer = ownTarget && ownTarget !== accountId ? ownTarget : null;
          const categoryId =
            tx.amount < 0 && !ownTransfer ? suggestCategoryForPayee(tx.payee, payeeRules) : null;
          const payload: Record<string, unknown> = {
            account_id: accountId,
            category_id: categoryId,
            amount: tx.amount,
            payee: tx.payee,
            memo: tx.memo,
            date: tx.date,
            source: "import",
            cleared: true,
            family_id: familyId,
            added_by: userId,
            paid_by: userId,
          };
          if (ownTransfer) {
            // Druga strona to własne konto (IBAN z mapy połączeń): od razu noga transferu.
            // Drugą nogę (z feedu tamtego konta) dopina przebieg parujący po imporcie.
            payload.transfer_account_id = ownTransfer;
            payload.transfer_id = randomUUID();
            payload.payee = transferLegPayee(tx.amount, accountNames.get(ownTransfer));
            payload.memo = transferLegMemo({ payee: tx.payee, memo: tx.memo });
          }
          const inserted = await insertRowWithSchemaRepair(
            async (row) => {
              const once = await supabase.from("transactions").insert(row).select("id").single();
              return { data: once.data as { id?: unknown } | null, error: once.error };
            },
            payload
          );
          if (inserted.error || !inserted.data) {
            result.errors.push(`Transakcja ${tx.date} ${tx.payee}: ${inserted.error ?? "błąd zapisu"}`);
            continue;
          }
          const transactionId = inserted.data.id;
          const dedupe = await supabase.from("imported_receipts").insert({
            family_id: familyId,
            provider: ENABLE_BANKING_PROVIDER,
            external_id: externalId,
            transaction_id: typeof transactionId === "string" ? transactionId : null,
          });
          if (dedupe.error) {
            result.errors.push(`Transakcja ${tx.date} ${tx.payee}: dedup — ${dedupe.error.message}`);
            continue;
          }
          result.imported += 1;
        } catch (error) {
          result.errors.push(
            `Transakcja ${tx.date} ${tx.payee}: ${error instanceof Error ? error.message : "nieoczekiwany błąd"}`
          );
        }
      }

      // Blokady: płatności, które bank już widzi, ale jeszcze nie zaksięgował.
      const stillListed = new Set<string>();
      for (const tx of pendingRows) {
        const pendingId = pendingExternalId(connection.id, tx.externalId);
        stillListed.add(pendingId);
        if (known.has(pendingId) || known.has(settledPendingExternalId(connection.id, tx.externalId))) continue;
        // Paragon tej płatności już jest w budżecie — blokada byłaby jego kopią.
        if (tx.amount < 0 && receiptMatcher.match(accountId, tx.amount, tx.date)) continue;
        // Operacja z pliku (CSV/OFX) już jest w budżecie: od teraz śledzimy ją jak
        // blokadę z banku (zaksięgowanie ją potwierdzi i wpisze identyfikator).
        const fileRow = matchUnclearedManual(fileImports, tx, FILE_BANK_DUPLICATE_SLACK_DAYS);
        if (fileRow) {
          fileRow.used = true;
          const track = await supabase.from("imported_receipts").insert({
            family_id: familyId,
            provider: ENABLE_BANKING_PROVIDER,
            external_id: pendingId,
            transaction_id: fileRow.id,
          });
          if (track.error) {
            result.errors.push(`Blokada ${tx.date} ${tx.payee}: powiązanie z wierszem z pliku — ${track.error.message}`);
            continue;
          }
          result.fileDuplicates += 1;
          continue;
        }
        // Ręczny, nierozliczony wpis to już ta blokada: od teraz śledzimy go jak
        // blokadę z banku (zaksięgowanie go potwierdzi, zwolnienie — usunie).
        const manual = matchUnclearedManual(manualOpen, tx);
        if (manual) {
          manual.used = true;
          const track = await supabase.from("imported_receipts").insert({
            family_id: familyId,
            provider: ENABLE_BANKING_PROVIDER,
            external_id: pendingId,
            transaction_id: manual.id,
          });
          if (track.error) {
            result.errors.push(`Blokada ${tx.date} ${tx.payee}: powiązanie z ręcznym wpisem — ${track.error.message}`);
            continue;
          }
          result.reconciled += 1;
          continue;
        }
        const inserted = await insertRowWithSchemaRepair(
          async (row) => {
            const once = await supabase.from("transactions").insert(row).select("id").single();
            return { data: once.data as { id?: unknown } | null, error: once.error };
          },
          {
            account_id: accountId,
            category_id: tx.amount < 0 ? suggestCategoryForPayee(tx.payee, payeeRules) : null,
            amount: tx.amount,
            payee: tx.payee,
            memo: tx.memo,
            date: tx.date,
            source: "import",
            cleared: false,
            family_id: familyId,
            added_by: userId,
            paid_by: userId,
          }
        );
        const transactionId = inserted.data?.id;
        if (inserted.error || typeof transactionId !== "string") {
          result.errors.push(`Blokada ${tx.date} ${tx.payee}: ${inserted.error ?? "błąd zapisu"}`);
          continue;
        }
        const track = await supabase.from("imported_receipts").insert({
          family_id: familyId,
          provider: ENABLE_BANKING_PROVIDER,
          external_id: pendingId,
          transaction_id: transactionId,
        });
        if (track.error) {
          result.errors.push(`Blokada ${tx.date} ${tx.payee}: dedup — ${track.error.message}`);
          continue;
        }
        result.pending += 1;
      }

      // Blokady zwolnione przez bank (zniknęły bez zaksięgowania) znikają z budżetu.
      const today = (options.now ?? new Date()).toISOString().slice(0, 10);
      for (const stale of openPending) {
        if (!isPendingReleased(stale, stillListed, dateFrom, today)) continue;
        // Noga przelewu własnego zostaje (druga strona istnieje naprawdę) —
        // kończymy tylko jej śledzenie.
        if (stale.transfer) {
          await supabase
            .from("imported_receipts")
            .update({ external_id: stale.externalId.replace("pdng:", "pdngdone:") })
            .eq("family_id", familyId)
            .eq("provider", ENABLE_BANKING_PROVIDER)
            .eq("external_id", stale.externalId);
          continue;
        }
        const removed = await supabase
          .from("transactions")
          .delete()
          .eq("family_id", familyId)
          .eq("id", stale.id);
        if (removed.error) {
          result.errors.push(`Blokada ${stale.date}: usunięcie zwolnionej — ${removed.error.message}`);
          continue;
        }
        await supabase
          .from("imported_receipts")
          .delete()
          .eq("family_id", familyId)
          .eq("provider", ENABLE_BANKING_PROVIDER)
          .eq("external_id", stale.externalId);
        result.released += 1;
      }
    }
  }

  // Przelewy własne: dwa wiersze z banku (−X na A, +X na B) → jeden transfer.
  // Obejmuje też starszą historię, więc raz naprawia to, co wcześniej weszło jako wydatek + przychód.
  const pairing = await pairOwnTransfers(supabase, familyId, { accountNames });
  result.transfersPaired = pairing.paired;
  result.errors.push(...pairing.errors);

  // Podzielona płatność: „PRZELEW VAT” z głównego konta to transfer na Subkonto VAT, nie wydatek.
  const vat = await routeVatTransfers(supabase, familyId, { userId, accountNames });
  result.vatRouted = vat.routed;
  result.errors.push(...vat.errors);

  // Weryfikacja gotówki tylko przy pełnym pokryciu: każde połączenie aktywne
  // i zmapowane, żadne konto nie odmówiło. Inaczej brak kopii w banku niczego
  // nie dowodzi (mogła być na koncie, którego nie udało się odpytać).
  const fullCoverage = connected.length === syncable.length && fetchFailures === 0;
  if (fullCoverage && result.accountsSynced > 0) {
    const flagged = await flagUnconfirmedLidlReceipts({
      supabase,
      familyId,
      mappedAccountIds,
      dateFrom,
      now: options.now,
    });
    result.flaggedCash = flagged.flagged;
    result.errors.push(...flagged.errors);
  }

  // Porównanie z bankiem dopiero teraz: rejestr ma już wszystkie transakcje,
  // blokady i sparowane przelewy z tego biegu.
  if (bankBalances.size > 0) {
    const checks = await recordBankBalances(supabase, familyId, bankBalances, options.now);
    result.balances = checks;
    result.balanceMismatches = checks.filter((check) => Math.abs(check.diff) >= 0.01).length;
  }

  if (result.errors.length > 0) {
    console.error(`[bank-sync] rodzina ${familyId}: ${result.errors.length} błędów`, result.errors.slice(0, 5));
  }

  // last_sync_at tylko gdy przynajmniej jedno konto odpowiedziało — inaczej
  // następny bieg cofnie się po brakujące dni.
  if (result.accountsSynced > 0) {
    await supabase
      .from("family_integrations")
      .update({ last_sync_at: new Date().toISOString() })
      .eq("family_id", familyId)
      .eq("provider", ENABLE_BANKING_PROVIDER);
  }
  return result;
}

/**
 * Zapisuje saldo z banku przy koncie (accounts.bank_balance*) i zwraca
 * porównanie z saldem w rejestrze. Brak kolumn (stara baza bez migracji 022)
 * nie psuje syncu — porównanie i tak wraca w wyniku, tylko strona Konta go nie pokaże.
 */
export async function recordBankBalances(
  supabase: BankSyncClient,
  familyId: string,
  bankBalances: Map<string, { amount: number; type: string }>,
  now: Date = new Date()
): Promise<BankBalanceCheck[]> {
  const ids = Array.from(bankBalances.keys());
  if (ids.length === 0) return [];
  const { data, error } = await supabase
    .from("accounts")
    .select("id, name, balance")
    .eq("family_id", familyId)
    .in("id", ids);
  if (error) {
    console.warn(`[bank-sync] odczyt sald kont: ${error.message}`);
    return [];
  }
  const ledger = new Map<string, { name: string | null; balance: number }>();
  for (const row of Array.isArray(data) ? data : []) {
    const item = row as { id?: unknown; name?: unknown; balance?: unknown };
    if (typeof item.id !== "string") continue;
    ledger.set(item.id, {
      name: typeof item.name === "string" ? item.name : null,
      balance: Number(item.balance ?? 0),
    });
  }
  const checks: BankBalanceCheck[] = [];
  const at = now.toISOString();
  for (const [accountId, bank] of Array.from(bankBalances.entries())) {
    const current = ledger.get(accountId);
    if (!current) continue;
    const ledgerBalance = money(current.balance);
    const diff = money(bank.amount - ledgerBalance);
    const saved = await supabase
      .from("accounts")
      .update({ bank_balance: bank.amount, bank_balance_type: bank.type, bank_balance_at: at })
      .eq("family_id", familyId)
      .eq("id", accountId);
    if (saved.error) console.warn(`[bank-sync] zapis salda banku dla konta ${accountId}: ${saved.error.message}`);
    checks.push({
      accountId,
      accountName: current.name,
      bankBalance: bank.amount,
      balanceType: bank.type,
      ledgerBalance,
      diff,
      stored: !saved.error,
    });
  }
  return checks;
}

export function isBankSyncFresh(lastSyncAt: string | null, staleHours: number, now: Date = new Date()): boolean {
  if (!lastSyncAt) return false;
  const last = Date.parse(lastSyncAt);
  if (Number.isNaN(last)) return false;
  return now.getTime() - last < staleHours * 3_600_000;
}

export type BankCronFamilyResult = {
  familyId: string;
  result: BankSyncResult | { error: string; status: number; code?: string };
};

/** Tryb cron (service role): iteruje po rodzinach z integracją enable_banking. */
export async function syncAllBankIntegrations(options: {
  supabase: BankSyncClient;
  fetchImpl?: typeof fetch;
  /** Pomija rodziny zsynchronizowane w ostatnich N godzinach (oszczędza limit banku). */
  staleHours?: number;
}): Promise<{ families: BankCronFamilyResult[]; skippedFresh: number } | { error: string }> {
  const { supabase, fetchImpl } = options;
  const { data, error } = await supabase
    .from("family_integrations")
    .select("family_id")
    .eq("provider", ENABLE_BANKING_PROVIDER);
  if (error) return { error: error.message };

  const familyIds = (Array.isArray(data) ? data : [])
    .map((row) => (row as { family_id?: unknown }).family_id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);

  const families: BankCronFamilyResult[] = [];
  let skippedFresh = 0;
  for (const familyId of familyIds) {
    if (options.staleHours) {
      const loaded = await loadBankIntegration(supabase, familyId);
      const lastSyncAt = "integration" in loaded && loaded.integration ? loaded.integration.lastSyncAt : null;
      if (isBankSyncFresh(lastSyncAt, options.staleHours)) {
        skippedFresh += 1;
        continue;
      }
    }
    const userId = await pickLidlSyncUser(supabase, familyId);
    if (!userId) {
      families.push({
        familyId,
        result: { error: "Brak członka rodziny do podpisania transakcji", status: 500 },
      });
      continue;
    }
    const result = await syncBankTransactions({ supabase, familyId, userId, fetchImpl });
    families.push({ familyId, result });
  }
  return { families, skippedFresh };
}
