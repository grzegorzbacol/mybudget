import { createSign, createHash, randomUUID } from "node:crypto";
import { money } from "./money";

export const ENABLE_BANKING_PROVIDER = "enable_banking";
export const ENABLE_BANKING_API = "https://api.enablebanking.com";

/** PSD2 pozwala wnioskować o zgodę do 180 dni; nie prosimy o więcej (bank może pozwalać na mniej). */
export const MAX_CONSENT_SECONDS = 180 * 24 * 3600;

// ---------------------------------------------------------------------------
// Konfiguracja aplikacji (rejestrowana raz w Control Panelu Enable Banking).
// ---------------------------------------------------------------------------

export type EnableBankingConfig = { appId: string; privateKey: string };

export function getEnableBankingConfig(env: NodeJS.ProcessEnv = process.env): EnableBankingConfig | null {
  const appId = env.ENABLE_BANKING_APP_ID?.trim();
  let privateKey = env.ENABLE_BANKING_PRIVATE_KEY;
  if (!appId || !privateKey) return null;
  // Coolify/compose często przechowuje PEM z dosłownym "\n".
  privateKey = privateKey.replace(/\\n/g, "\n").trim();
  if (!privateKey.includes("-----BEGIN")) {
    // Alternatywnie: PEM zakodowany base64 (bez nagłówka).
    try {
      const decoded = Buffer.from(privateKey, "base64").toString("utf8");
      if (decoded.includes("-----BEGIN")) privateKey = decoded;
    } catch {
      /* zostaje jak było — błąd wyjdzie przy podpisie */
    }
  }
  return { appId, privateKey };
}

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

/** JWT RS256 zgodny z wymaganiami Enable Banking (kid = application id). */
export function signEnableBankingJwt(config: EnableBankingConfig, now: Date = new Date()): string {
  const iat = Math.floor(now.getTime() / 1000);
  const header = { typ: "JWT", alg: "RS256", kid: config.appId };
  const payload = { iss: "enablebanking.com", aud: "api.enablebanking.com", iat, exp: iat + 3600 };
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
  const signature = createSign("RSA-SHA256").update(signingInput).sign(config.privateKey);
  return `${signingInput}.${signature.toString("base64url")}`;
}

// ---------------------------------------------------------------------------
// Niskopoziomowy klient HTTP.
// ---------------------------------------------------------------------------

export class EnableBankingError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/**
 * Nagłówki PSU: sygnał dla banku, że użytkownik jest właśnie w aplikacji.
 * Bez nich pobranie liczy się jako „w tle”, a banki (np. mBank) dopuszczają
 * tylko 4 takie na dobę na konto. Zasada Enable Banking: albo komplet
 * wymaganych przez bank nagłówków, albo żaden — stąd nic bez adresu IP.
 */
export type PsuHeaders = Record<string, string>;

const PSU_HEADER_SOURCES: Array<[string, string]> = [
  ["Psu-User-Agent", "user-agent"],
  ["Psu-Referer", "referer"],
  ["Psu-Accept", "accept"],
  ["Psu-Accept-Charset", "accept-charset"],
  ["Psu-Accept-Encoding", "accept-encoding"],
  ["Psu-Accept-language", "accept-language"],
];

/** Publiczny adres klienta; prywatne/loopback (dev, sieć kontenerów) nic bankowi nie mówią. */
function isPublicIp(ip: string): boolean {
  if (!/^[0-9a-fA-F:.]{3,45}$/.test(ip)) return false;
  const lower = ip.toLowerCase();
  if (lower === "::1" || lower.startsWith("fe80:") || lower.startsWith("fc") || lower.startsWith("fd")) return false;
  const v4 = lower.startsWith("::ffff:") ? lower.slice(7) : lower;
  const parts = v4.split(".").map(Number);
  if (parts.length === 4 && parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)) {
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 169 && b === 254) return false;
  }
  return true;
}

/** Buduje nagłówki PSU z żądania przeglądarki; null, gdy nie znamy publicznego IP użytkownika. */
export function psuHeadersFromRequest(headers: Pick<Headers, "get">): PsuHeaders | null {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = forwarded || headers.get("x-real-ip")?.trim() || "";
  if (!ip || !isPublicIp(ip)) return null;
  const out: PsuHeaders = { "Psu-Ip-Address": ip };
  for (const [psuName, source] of PSU_HEADER_SOURCES) {
    const value = headers.get(source)?.trim();
    if (value) out[psuName] = value.slice(0, 500);
  }
  return out;
}

async function ebFetch(
  config: EnableBankingConfig,
  path: string,
  init: { method?: string; body?: unknown; psuHeaders?: PsuHeaders | null } = {},
  fetchImpl: typeof fetch = fetch
): Promise<unknown> {
  const res = await fetchImpl(`${ENABLE_BANKING_API}${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${signEnableBankingJwt(config)}`,
      ...(init.psuHeaders ?? {}),
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const detail =
      data && typeof data === "object" && typeof (data as { message?: unknown }).message === "string"
        ? (data as { message: string }).message
        : text.slice(0, 300);
    throw new EnableBankingError(`Enable Banking: HTTP ${res.status} ${detail}`, res.status);
  }
  return data;
}

// ---------------------------------------------------------------------------
// Endpointy.
// ---------------------------------------------------------------------------

export type EbAspsp = { name: string; country: string; maximumConsentValidity: number | null };

export async function listAspsps(
  config: EnableBankingConfig,
  country: string,
  fetchImpl: typeof fetch = fetch
): Promise<EbAspsp[]> {
  const data = await ebFetch(config, `/aspsps?country=${encodeURIComponent(country)}`, {}, fetchImpl);
  const rows = (data as { aspsps?: unknown })?.aspsps;
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row) => row as { name?: unknown; country?: unknown; maximum_consent_validity?: unknown })
    .filter((row): row is { name: string; country: string; maximum_consent_validity?: unknown } =>
      typeof row.name === "string" && typeof row.country === "string"
    )
    .map((row) => ({
      name: row.name,
      country: row.country,
      maximumConsentValidity:
        typeof row.maximum_consent_validity === "number" && Number.isFinite(row.maximum_consent_validity)
          ? row.maximum_consent_validity
          : null,
    }));
}

/** valid_until: min(180 dni, maximum_consent_validity banku), RFC3339. */
export function consentValidUntil(maximumConsentValidity: number | null, now: Date = new Date()): string {
  const seconds = Math.min(
    MAX_CONSENT_SECONDS,
    maximumConsentValidity && maximumConsentValidity > 0 ? maximumConsentValidity : MAX_CONSENT_SECONDS
  );
  return new Date(now.getTime() + seconds * 1000).toISOString();
}

export async function startAuthorization(
  config: EnableBankingConfig,
  input: {
    aspspName: string;
    aspspCountry: string;
    redirectUrl: string;
    state: string;
    validUntil: string;
  },
  fetchImpl: typeof fetch = fetch
): Promise<{ url: string; authorizationId: string | null }> {
  const data = await ebFetch(
    config,
    "/auth",
    {
      method: "POST",
      body: {
        access: { valid_until: input.validUntil },
        aspsp: { name: input.aspspName, country: input.aspspCountry },
        state: input.state,
        redirect_url: input.redirectUrl,
        psu_type: "personal",
        language: "pl",
      },
    },
    fetchImpl
  );
  const row = data as { url?: unknown; authorization_id?: unknown };
  if (typeof row?.url !== "string" || !row.url) {
    throw new EnableBankingError("Enable Banking: brak adresu autoryzacji w odpowiedzi", 502);
  }
  return {
    url: row.url,
    authorizationId: typeof row.authorization_id === "string" ? row.authorization_id : null,
  };
}

export type EbAccount = {
  uid: string;
  iban: string | null;
  name: string | null;
  currency: string | null;
};

function parseAccount(raw: unknown): EbAccount | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as {
    uid?: unknown;
    name?: unknown;
    currency?: unknown;
    account_id?: unknown;
    iban?: unknown;
    product?: unknown;
  };
  if (typeof row.uid !== "string" || !row.uid) return null;
  const nestedIban =
    row.account_id && typeof row.account_id === "object"
      ? (row.account_id as { iban?: unknown }).iban
      : undefined;
  const iban = typeof nestedIban === "string" ? nestedIban : typeof row.iban === "string" ? row.iban : null;
  const name =
    typeof row.name === "string" && row.name
      ? row.name
      : typeof row.product === "string" && row.product
        ? row.product
        : null;
  return {
    uid: row.uid,
    iban,
    name,
    currency: typeof row.currency === "string" ? row.currency : null,
  };
}

export type EbSession = { sessionId: string; accounts: EbAccount[]; validUntil: string | null };

export async function createSession(
  config: EnableBankingConfig,
  code: string,
  fetchImpl: typeof fetch = fetch
): Promise<EbSession> {
  const data = await ebFetch(config, "/sessions", { method: "POST", body: { code } }, fetchImpl);
  const row = data as { session_id?: unknown; accounts?: unknown; access?: unknown };
  if (typeof row?.session_id !== "string" || !row.session_id) {
    throw new EnableBankingError("Enable Banking: brak session_id w odpowiedzi", 502);
  }
  const accounts = (Array.isArray(row.accounts) ? row.accounts : [])
    .map(parseAccount)
    .filter((account): account is EbAccount => account !== null);
  const validUntil =
    row.access && typeof row.access === "object" && typeof (row.access as { valid_until?: unknown }).valid_until === "string"
      ? ((row.access as { valid_until: string }).valid_until)
      : null;
  return { sessionId: row.session_id, accounts, validUntil };
}

/** Uid-y kont sesji z GET /sessions/{id} (bez szczegółów typu IBAN). */
export async function fetchSessionAccountUids(
  config: EnableBankingConfig,
  sessionId: string,
  fetchImpl: typeof fetch = fetch
): Promise<string[]> {
  const data = await ebFetch(config, `/sessions/${encodeURIComponent(sessionId)}`, {}, fetchImpl);
  const rows = (data as { accounts?: unknown })?.accounts;
  return Array.isArray(rows) ? rows.filter((row): row is string => typeof row === "string" && row.length > 0) : [];
}

/** Szczegóły konta (IBAN, nazwa, waluta) z GET /accounts/{uid}/details. */
export async function fetchAccountDetails(
  config: EnableBankingConfig,
  accountUid: string,
  fetchImpl: typeof fetch = fetch
): Promise<EbAccount> {
  const data = await ebFetch(config, `/accounts/${encodeURIComponent(accountUid)}/details`, {}, fetchImpl);
  const parsed = parseAccount(
    data && typeof data === "object" ? { ...(data as Record<string, unknown>), uid: accountUid } : { uid: accountUid }
  );
  return parsed ?? { uid: accountUid, iban: null, name: null, currency: null };
}

/**
 * Konta sesji dociągane po fakcie: część banków (np. Revolut) nie zwraca listy
 * kont w POST /sessions — wtedy bierzemy uid-y z GET /sessions i uzupełniamy
 * szczegóły per konto. Błąd szczegółów jednego konta nie ucina pozostałych.
 */
export async function fetchSessionAccounts(
  config: EnableBankingConfig,
  sessionId: string,
  fetchImpl: typeof fetch = fetch
): Promise<EbAccount[]> {
  const uids = await fetchSessionAccountUids(config, sessionId, fetchImpl);
  const out: EbAccount[] = [];
  for (const uid of uids) {
    try {
      out.push(await fetchAccountDetails(config, uid, fetchImpl));
    } catch {
      out.push({ uid, iban: null, name: null, currency: null });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Salda.
// ---------------------------------------------------------------------------

export type EbBalance = {
  /** Kod ISO 20022, np. CLBD (księgowe), ITAV (dostępne), XPCD (oczekiwane). */
  type: string;
  amount: number;
  currency: string | null;
  referenceDate: string | null;
};

/**
 * Które saldo z banku odpowiada rejestrowi MyBudget. Rejestr zawiera też
 * blokady (niezaksięgowane), więc najbliżej mu do „dostępnych środków”, nie
 * do salda księgowego — to ostatnie bierzemy dopiero, gdy bank nie daje innego.
 */
export const BALANCE_TYPE_PREFERENCE = ["ITAV", "XPCD", "CLAV", "ITBD", "CLBD", "OTHR"] as const;

export { BALANCE_TYPE_LABELS } from "./enable-banking-balance-labels";

export function parseAccountBalances(raw: unknown): EbBalance[] {
  const rows = (raw as { balances?: unknown })?.balances;
  if (!Array.isArray(rows)) return [];
  const out: EbBalance[] = [];
  for (const item of rows) {
    if (!item || typeof item !== "object") continue;
    const row = item as { balance_type?: unknown; balance_amount?: unknown; reference_date?: unknown };
    const amountRaw =
      row.balance_amount && typeof row.balance_amount === "object"
        ? (row.balance_amount as { amount?: unknown; currency?: unknown })
        : null;
    const amount = amountRaw ? Number(amountRaw.amount) : NaN;
    if (!Number.isFinite(amount)) continue;
    out.push({
      type: typeof row.balance_type === "string" && row.balance_type ? row.balance_type.toUpperCase() : "OTHR",
      amount: Math.round(amount * 100) / 100,
      currency: amountRaw && typeof amountRaw.currency === "string" ? amountRaw.currency : null,
      referenceDate: typeof row.reference_date === "string" ? row.reference_date.slice(0, 10) : null,
    });
  }
  return out;
}

/** Saldo do porównania z rejestrem: pierwsze z listy preferencji, inaczej pierwsze zwrócone. */
export function pickLedgerComparableBalance(balances: EbBalance[], currency = "PLN"): EbBalance | null {
  const inCurrency = balances.filter((b) => !b.currency || b.currency.toUpperCase() === currency.toUpperCase());
  if (inCurrency.length === 0) return null;
  for (const type of BALANCE_TYPE_PREFERENCE) {
    const hit = inCurrency.find((b) => b.type === type);
    if (hit) return hit;
  }
  return inCurrency[0];
}

/** Salda konta z GET /accounts/{uid}/balances (jak przy transakcjach: 422 → ponów bez nagłówków PSU). */
export async function fetchAccountBalances(
  config: EnableBankingConfig,
  accountUid: string,
  fetchImpl: typeof fetch = fetch,
  psuHeaders: PsuHeaders | null = null
): Promise<EbBalance[]> {
  const path = `/accounts/${encodeURIComponent(accountUid)}/balances`;
  let data: unknown;
  try {
    data = await ebFetch(config, path, { psuHeaders }, fetchImpl);
  } catch (error) {
    if (!psuHeaders || !(error instanceof EnableBankingError) || error.status !== 422) throw error;
    data = await ebFetch(config, path, {}, fetchImpl);
  }
  return parseAccountBalances(data);
}

// ---------------------------------------------------------------------------
// Transakcje.
// ---------------------------------------------------------------------------

export type EbTransaction = {
  externalId: string;
  /** Ujemna = wydatek, dodatnia = wpływ (konwencja MyBudget). */
  amount: number;
  currency: string | null;
  date: string;
  payee: string;
  memo: string | null;
  booked: boolean;
  /** Blokada / autoryzacja czekająca na zaksięgowanie (status PDNG lub HOLD). */
  pending: boolean;
  /** IBAN drugiej strony (znormalizowany) — pozwala rozpoznać przelew na własne konto. */
  counterpartyIban: string | null;
};

type RawTransaction = {
  entry_reference?: unknown;
  transaction_amount?: unknown;
  credit_debit_indicator?: unknown;
  status?: unknown;
  booking_date?: unknown;
  value_date?: unknown;
  transaction_date?: unknown;
  creditor?: unknown;
  debtor?: unknown;
  creditor_account?: unknown;
  debtor_account?: unknown;
  remittance_information?: unknown;
  note?: unknown;
};

/** IBAN bez spacji, wielkimi literami — tak samo po stronie banku i w mapie kont. */
export function normalizeIban(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const compact = raw.replace(/\s+/g, "").toUpperCase();
  return /^[A-Z]{2}[0-9A-Z]{10,32}$/.test(compact) ? compact : null;
}

function partyIban(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as { iban?: unknown; other?: unknown };
  const direct = normalizeIban(record.iban);
  if (direct) return direct;
  // STET: identyfikator inny niż IBAN siedzi w other.identification — też bywa IBAN-em.
  const other = record.other && typeof record.other === "object" ? (record.other as { identification?: unknown }) : null;
  return normalizeIban(other?.identification);
}

function partyName(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const name = (raw as { name?: unknown }).name;
  return typeof name === "string" && name.trim() ? name.trim() : null;
}

function remittanceText(raw: unknown): string | null {
  if (typeof raw === "string") return raw.trim() || null;
  if (Array.isArray(raw)) {
    const joined = raw
      .filter((line): line is string => typeof line === "string")
      .map((line) => line.trim())
      .filter(Boolean)
      .join(" · ");
    return joined || null;
  }
  return null;
}

/** Deterministyczny zapasowy identyfikator, gdy bank nie daje entry_reference. */
export function fallbackExternalId(parts: {
  date: string;
  amount: number;
  payee: string;
  memo: string | null;
}): string {
  const hash = createHash("sha256")
    .update(`${parts.date}|${parts.amount.toFixed(2)}|${parts.payee}|${parts.memo ?? ""}`)
    .digest("hex");
  return `h:${hash.slice(0, 32)}`;
}

/** Mapuje transakcję Enable Banking (model STET) na wiersz MyBudget. */
export function parseEbTransaction(raw: unknown, fallbackPayee = "Bank"): EbTransaction | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as RawTransaction;

  const amountRaw =
    row.transaction_amount && typeof row.transaction_amount === "object"
      ? (row.transaction_amount as { amount?: unknown; currency?: unknown })
      : null;
  const amountValue = amountRaw ? Number(amountRaw.amount) : NaN;
  if (!Number.isFinite(amountValue) || amountValue === 0) return null;

  const indicator = typeof row.credit_debit_indicator === "string" ? row.credit_debit_indicator : "";
  // DBIT = obciążenie (wydatek), CRDT = uznanie (wpływ).
  const signed = indicator === "DBIT" ? -Math.abs(amountValue) : Math.abs(amountValue);

  const date = [row.booking_date, row.transaction_date, row.value_date].find(
    (value): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)
  );
  if (!date) return null;

  const memo = remittanceText(row.remittance_information) ?? (typeof row.note === "string" ? row.note.trim() || null : null);
  const counterparty = signed < 0 ? partyName(row.creditor) : partyName(row.debtor);
  const counterpartyIban = signed < 0 ? partyIban(row.creditor_account) : partyIban(row.debtor_account);
  const payee = counterparty ?? memo?.slice(0, 80) ?? fallbackPayee;

  const status = typeof row.status === "string" ? row.status : "BOOK";
  const normalizedDate = date.slice(0, 10);
  const normalizedAmount = money(signed);
  const entryReference =
    typeof row.entry_reference === "string" && row.entry_reference.trim() ? row.entry_reference.trim() : null;

  return {
    externalId:
      entryReference ??
      fallbackExternalId({ date: normalizedDate, amount: normalizedAmount, payee, memo: memo ?? null }),
    amount: normalizedAmount,
    currency: amountRaw && typeof amountRaw.currency === "string" ? amountRaw.currency : null,
    date: normalizedDate,
    payee: payee.slice(0, 120),
    memo: memo ? memo.slice(0, 500) : null,
    booked: status === "BOOK",
    pending: status === "PDNG" || status === "HOLD",
    counterpartyIban,
  };
}

const MAX_TRANSACTION_PAGES = 20;

export async function fetchAccountTransactions(
  config: EnableBankingConfig,
  accountUid: string,
  dateFrom: string,
  fetchImpl: typeof fetch = fetch,
  fallbackPayee = "Bank",
  psuHeaders: PsuHeaders | null = null
): Promise<EbTransaction[]> {
  const out: EbTransaction[] = [];
  let continuationKey: string | null = null;
  let psu = psuHeaders;
  for (let page = 0; page < MAX_TRANSACTION_PAGES; page += 1) {
    const params = new URLSearchParams({ date_from: dateFrom });
    if (continuationKey) params.set("continuation_key", continuationKey);
    const path = `/accounts/${encodeURIComponent(accountUid)}/transactions?${params.toString()}`;
    let data: unknown;
    try {
      data = await ebFetch(config, path, { psuHeaders: psu }, fetchImpl);
    } catch (error) {
      // 422 = bank wymaga nagłówka PSU, którego nie mamy (np. geolokalizacji);
      // niepełny zestaw jest odrzucany, więc wracamy do trybu „w tle”.
      if (!psu || !(error instanceof EnableBankingError) || error.status !== 422) throw error;
      psu = null;
      data = await ebFetch(config, path, {}, fetchImpl);
    }
    const row = data as { transactions?: unknown; continuation_key?: unknown };
    const rawRows = Array.isArray(row?.transactions) ? row.transactions : [];
    for (const rawTx of rawRows) {
      const parsed = parseEbTransaction(rawTx, fallbackPayee);
      // Zaksięgowane i blokady; anulowane, odrzucone i zaplanowane pomijamy.
      if (parsed && (parsed.booked || parsed.pending)) out.push(parsed);
    }
    continuationKey =
      typeof row?.continuation_key === "string" && row.continuation_key ? row.continuation_key : null;
    if (!continuationKey) break;
  }
  return out;
}

export function newAuthState(): string {
  return randomUUID();
}
