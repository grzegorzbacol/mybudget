import { money } from "./money";

/**
 * Nieoficjalny klient Lidl Plus (e-paragony).
 *
 * Lidl nie udostępnia publicznego API — to odwzorowanie wywołań aplikacji
 * mobilnej (jak biblioteka `lidl-plus` na PyPI). Może przestać działać po
 * zmianach po stronie Lidla. Refresh token ROTUJE: każde odświeżenie zwraca
 * nowy token i unieważnia poprzedni, więc nowy token trzeba zapisać.
 */

const ACCOUNTS_URL = "https://accounts.lidl.com/connect/token";
// Lista paragonów wciąż żyje w v2, ale szczegóły przeniesiono do v3 (v2 → HTTP 400,
// potwierdzone 2026-12-07). W v3 pozycje są wyłącznie w htmlPrintedReceipt.
const TICKETS_BASE = "https://tickets.lidlplus.com/api/v2";
const TICKET_DETAIL_BASE = "https://tickets.lidlplus.com/api/v3";
// base64("LidlPlusNativeClient:secret") — stały identyfikator aplikacji mobilnej.
const BASIC_AUTH = "Basic TGlkbFBsdXNOYXRpdmVDbGllbnQ6c2VjcmV0";

export const LIDL_PROVIDER = "lidl_plus";
export const LIDL_DEFAULT_COUNTRY = "PL";
export const LIDL_DEFAULT_LANGUAGE = "pl";

export type LidlCredentials = {
  refresh_token: string;
  country?: string;
  language?: string;
};

export type LidlTokens = {
  accessToken: string;
  refreshToken: string;
};

export type LidlTicketSummary = {
  id: string;
  date: string | null;
};

export type LidlReceiptItem = {
  name: string;
  amount: number;
};

export type LidlReceipt = {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  total: number;
  items: LidlReceiptItem[];
  storeName: string;
};

// Akamai przed API Lidla potrafi "tarpitować" (trzymać połączenie bez odpowiedzi);
// bez limitu jedno wiszące zapytanie zjada cały budżet czasu synchronizacji.
const REQUEST_TIMEOUT_MS = 20_000;

function requestTimeout(): AbortSignal | undefined {
  return typeof AbortSignal !== "undefined" && "timeout" in AbortSignal
    ? AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    : undefined;
}

function appHeaders(language: string, accessToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    // Realistyczna wersja aplikacji — zmyślona (999.99.9) jest flagowana przez WAF
    // Lidla, który wtedy trzyma połączenie bez odpowiedzi.
    "App-Version": "16.46.4",
    "Operating-System": "iOS",
    App: "com.lidl.eci.lidl.plus",
    "Accept-Language": language,
  };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  return headers;
}

/** Odświeża parę tokenów. Zwrócony refreshToken MUSI zostać zapisany (rotacja). */
export async function refreshLidlTokens(
  refreshToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<LidlTokens> {
  const response = await fetchImpl(ACCOUNTS_URL, {
    method: "POST",
    headers: {
      Authorization: BASIC_AUTH,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }).toString(),
    signal: requestTimeout(),
  });
  if (!response.ok) {
    throw new Error(
      response.status === 400 || response.status === 401
        ? "Token Lidl Plus wygasł lub został unieważniony. Wygeneruj nowy (lidl-plus auth) i wklej w Ustawieniach."
        : `Lidl Plus: błąd odświeżania tokenu (HTTP ${response.status})`
    );
  }
  const data = (await response.json()) as { access_token?: string; refresh_token?: string };
  if (!data.access_token || !data.refresh_token) {
    throw new Error("Lidl Plus: niepełna odpowiedź tokenu");
  }
  return { accessToken: data.access_token, refreshToken: data.refresh_token };
}

/** Lista paragonów (strona >= 1). Zwraca podsumowania: id + data. */
export async function fetchLidlTicketPage(
  tokens: Pick<LidlTokens, "accessToken">,
  country: string,
  language: string,
  page: number,
  fetchImpl: typeof fetch = fetch
): Promise<LidlTicketSummary[]> {
  const url = `${TICKETS_BASE}/${country.toUpperCase()}/tickets?pageNumber=${page}&onlyFavorite=false&itemId=`;
  const response = await fetchImpl(url, {
    headers: appHeaders(language, tokens.accessToken),
    signal: requestTimeout(),
  });
  if (!response.ok) {
    throw new Error(`Lidl Plus: błąd pobierania listy paragonów (HTTP ${response.status})`);
  }
  const data = (await response.json()) as { tickets?: unknown; records?: unknown };
  const list = Array.isArray(data.tickets) ? data.tickets : Array.isArray(data.records) ? data.records : [];
  return list
    .map((raw) => {
      const row = raw as { id?: unknown; date?: unknown };
      const id = typeof row.id === "string" || typeof row.id === "number" ? String(row.id) : "";
      const date = typeof row.date === "string" ? row.date : null;
      return { id, date };
    })
    .filter((row) => row.id);
}

export async function fetchLidlTicketDetail(
  tokens: Pick<LidlTokens, "accessToken">,
  country: string,
  language: string,
  ticketId: string,
  fetchImpl: typeof fetch = fetch
): Promise<unknown> {
  const url = `${TICKET_DETAIL_BASE}/${country.toUpperCase()}/tickets/${encodeURIComponent(ticketId)}`;
  const response = await fetchImpl(url, {
    headers: appHeaders(language, tokens.accessToken),
    signal: requestTimeout(),
  });
  if (!response.ok) {
    throw new Error(`Lidl Plus: błąd pobierania paragonu ${ticketId} (HTTP ${response.status})`);
  }
  return response.json();
}

/** "4,99" / "4.99" / 4.99 → 4.99; nieparsowalne → 0. */
export function parseLidlAmount(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return money(value);
  if (typeof value === "string") {
    const normalized = value.replace(/\s/g, "").replace(",", ".");
    const parsed = Number(normalized);
    if (Number.isFinite(parsed)) return money(parsed);
  }
  return 0;
}

/** ISO lub "2024-05-11T18:4:21" (Lidl potrafi gubić zera) → YYYY-MM-DD. */
export function parseLidlDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!match) return null;
  const [, y, m, d] = match;
  return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

type RawItemsLine = {
  description?: unknown;
  name?: unknown;
  quantity?: unknown;
  isWeight?: unknown;
  originalAmount?: unknown;
  extendedAmount?: unknown;
  currentUnitPrice?: unknown;
  discounts?: unknown;
};

function lineName(line: RawItemsLine): string {
  if (typeof line.description === "string" && line.description.trim()) return line.description.trim();
  if (typeof line.name === "string" && line.name.trim()) return line.name.trim();
  return "Pozycja";
}

function lineAmount(line: RawItemsLine): number {
  // extendedAmount = kwota po rabatach dla całej linii; preferowana.
  const extended = parseLidlAmount(line.extendedAmount);
  if (extended > 0) return extended;
  const original = parseLidlAmount(line.originalAmount);
  if (original > 0) return original;
  const unit = parseLidlAmount(line.currentUnitPrice);
  const qty = parseLidlAmount(line.quantity) || 1;
  return money(unit * qty);
}

/** Dekoduje encje spotykane w paragonach Lidla (&oacute; itd.). */
function decodeHtmlEntities(value: string): string {
  const named: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    oacute: "ó",
    Oacute: "Ó",
  };
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return named[body] ?? whole;
  });
}

/**
 * Pozycje z htmlPrintedReceipt (API v3): każda linia kwoty to span
 * class="article" z data-art-description i tekstem "ilość * cena kwota [PTU]".
 */
export function parseLidlHtmlReceiptItems(html: string): LidlReceiptItem[] {
  const items: LidlReceiptItem[] = [];
  const spanRe = /<span\b([^>]*\bclass="[^"]*\barticle\b[^"]*"[^>]*)>([^<]*)<\/span>/g;
  const amountRe = /(\d+(?:[.,]\d+)?)\s*\*\s*\d+[.,]\d+\s+(-?\d+[.,]\d+)/;
  let match: RegExpExecArray | null;
  while ((match = spanRe.exec(html)) !== null) {
    const [, attrs, text] = match;
    const amount = amountRe.exec(text);
    if (!amount) continue; // linia z samą nazwą — kwota jest w bliźniaczej linii
    const description = /data-art-description="([^"]*)"/.exec(attrs)?.[1] ?? "";
    const name = decodeHtmlEntities(description).trim() || "Pozycja";
    const value = parseLidlAmount(amount[2]);
    if (value > 0) items.push({ name, amount: value });
  }
  return items;
}

/** Toleruje znane kształty szczegółów paragonu (v2 strukturalne i v3 z HTML). */
export function parseLidlReceipt(raw: unknown): LidlReceipt | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as {
    id?: unknown;
    ticketId?: unknown;
    date?: unknown;
    totalAmount?: unknown;
    totalAmountNumeric?: unknown;
    itemsLine?: unknown;
    itemsLines?: unknown;
    lines?: unknown;
    htmlPrintedReceipt?: unknown;
    storeName?: unknown;
    store?: { name?: unknown } | null;
  };

  const id =
    typeof data.id === "string" || typeof data.id === "number"
      ? String(data.id)
      : typeof data.ticketId === "string"
        ? data.ticketId
        : "";
  if (!id) return null;

  const date = parseLidlDate(data.date);
  if (!date) return null;

  const rawLines = Array.isArray(data.itemsLine)
    ? data.itemsLine
    : Array.isArray(data.itemsLines)
      ? data.itemsLines
      : Array.isArray(data.lines)
        ? data.lines
        : [];

  let items: LidlReceiptItem[] = rawLines
    .map((line) => {
      const row = line as RawItemsLine;
      return { name: lineName(row), amount: lineAmount(row) };
    })
    .filter((item) => item.amount > 0);

  if (items.length === 0 && typeof data.htmlPrintedReceipt === "string") {
    items = parseLidlHtmlReceiptItems(data.htmlPrintedReceipt);
  }

  const itemSum = money(items.reduce((sum, item) => sum + item.amount, 0));
  const statedTotal = parseLidlAmount(data.totalAmountNumeric ?? data.totalAmount);
  const total = statedTotal > 0 ? statedTotal : itemSum;
  if (total <= 0) return null;

  const storeName =
    typeof data.storeName === "string" && data.storeName.trim()
      ? `Lidl ${data.storeName.trim()}`
      : data.store && typeof data.store === "object" && typeof data.store.name === "string" && data.store.name.trim()
        ? `Lidl ${data.store.name.trim()}`
        : "Lidl";

  return { id, date, total, items, storeName };
}

export function parseLidlCredentials(raw: unknown): LidlCredentials | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as { refresh_token?: unknown; country?: unknown; language?: unknown };
  if (typeof data.refresh_token !== "string" || !data.refresh_token.trim()) return null;
  return {
    refresh_token: data.refresh_token.trim(),
    country:
      typeof data.country === "string" && data.country.trim() ? data.country.trim().toUpperCase() : LIDL_DEFAULT_COUNTRY,
    language:
      typeof data.language === "string" && data.language.trim() ? data.language.trim() : LIDL_DEFAULT_LANGUAGE,
  };
}
