import {
  LIDL_DEFAULT_COUNTRY,
  LIDL_DEFAULT_LANGUAGE,
  LIDL_PROVIDER,
  fetchLidlTicketDetail,
  fetchLidlTicketPage,
  parseLidlCredentials,
  parseLidlDate,
  parseLidlReceipt,
  refreshLidlTokens,
  type LidlReceipt,
} from "./lidl-plus";
import { buildPayeeCategoryRules, suggestCategoryForPayee } from "./categorize";
import { buildCrossAccountMatcher, DUPLICATE_DATE_SLACK_DAYS } from "./duplicate-scan";
import { ENABLE_BANKING_PROVIDER } from "./enable-banking";
import {
  categorySplitsValid,
  mergeCategorySplitLines,
  replaceCategorySplits,
  type CategorySplitInput,
} from "./category-splits";
import { categorizeLidlItemNames, type CategoryOption } from "./lidl-categorize";
import { money } from "./money";
import { insertRowWithSchemaRepair } from "./schema-write";

type QueryError = { message: string } | null;
type QueryResult = { data: unknown; error: QueryError };

/** Loose on purpose — Supabase builders are too recursive to assign here. */
type LidlFilter = PromiseLike<QueryResult> & {
  eq: (column: string, value: string | boolean) => LidlFilter;
  in: (column: string, values: readonly string[]) => LidlFilter;
  gte: (column: string, value: string) => LidlFilter;
  like: (column: string, pattern: string) => LidlFilter;
  not: (column: string, op: string, value: unknown) => LidlFilter;
  order: (column: string, opts?: { ascending?: boolean }) => LidlFilter;
  limit: (count: number) => LidlFilter;
  select: (columns?: string) => LidlFilter;
  single: () => PromiseLike<QueryResult>;
  maybeSingle: () => PromiseLike<QueryResult>;
};

export type LidlSyncClient = {
  from: (table: string) => {
    select: (columns?: string) => LidlFilter;
    insert: (row: Record<string, unknown> | Record<string, unknown>[]) => LidlFilter;
    update: (row: Record<string, unknown>) => LidlFilter;
    upsert: (row: Record<string, unknown>, opts?: { onConflict?: string }) => LidlFilter;
    delete: () => LidlFilter;
  };
};

export type LidlSyncResult = {
  imported: number;
  skipped: number;
  /** Usunięte bankowe kopie tych samych płatności — paragon ma pierwszeństwo. */
  replaced: number;
  errors: string[];
  tokenRotated: boolean;
};

const MAX_PAGES = 3;
const MAX_NEW_RECEIPTS = 40;

export async function loadLidlIntegration(supabase: LidlSyncClient, familyId: string) {
  const { data, error } = await supabase
    .from("family_integrations")
    .select("credentials, account_id, last_sync_at")
    .eq("family_id", familyId)
    .eq("provider", LIDL_PROVIDER)
    .maybeSingle();
  if (error) return { error: error.message };
  if (!data || typeof data !== "object") return { integration: null };
  const row = data as { credentials?: unknown; account_id?: unknown; last_sync_at?: unknown };
  return {
    integration: {
      credentials: parseLidlCredentials(row.credentials),
      accountId: typeof row.account_id === "string" ? row.account_id : null,
      lastSyncAt: typeof row.last_sync_at === "string" ? row.last_sync_at : null,
    },
  };
}

export async function saveLidlIntegration(
  supabase: LidlSyncClient,
  familyId: string,
  input: { refreshToken: string; accountId: string; country?: string; language?: string }
): Promise<{ error?: string }> {
  const { error } = await supabase.from("family_integrations").upsert(
    {
      family_id: familyId,
      provider: LIDL_PROVIDER,
      credentials: {
        refresh_token: input.refreshToken.trim(),
        country: (input.country ?? LIDL_DEFAULT_COUNTRY).toUpperCase(),
        language: input.language ?? LIDL_DEFAULT_LANGUAGE,
      },
      account_id: input.accountId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "family_id,provider" }
  );
  return error ? { error: error.message } : {};
}

export async function deleteLidlIntegration(
  supabase: LidlSyncClient,
  familyId: string
): Promise<{ error?: string }> {
  const { error } = await supabase
    .from("family_integrations")
    .delete()
    .eq("family_id", familyId)
    .eq("provider", LIDL_PROVIDER);
  return error ? { error: error.message } : {};
}

/** Data startu budżetu: paragony sprzed niej nie są importowane. */
export async function loadFamilyStartDate(
  supabase: LidlSyncClient,
  familyId: string
): Promise<string | null> {
  const { data } = await supabase
    .from("families")
    .select("start_date")
    .eq("id", familyId)
    .maybeSingle();
  const value = (data as { start_date?: unknown } | null)?.start_date;
  return typeof value === "string" && value ? value : null;
}

async function persistRotatedToken(
  supabase: LidlSyncClient,
  familyId: string,
  credentials: { refresh_token: string; country?: string; language?: string }
): Promise<QueryError> {
  const { error } = await supabase
    .from("family_integrations")
    .update({ credentials, updated_at: new Date().toISOString() })
    .eq("family_id", familyId)
    .eq("provider", LIDL_PROVIDER);
  return error;
}

/** Buduje wejście transakcji z paragonu Lidl: jeden paragon = jeden wydatek. */
export function buildLidlTransactionInput(
  receipt: LidlReceipt,
  accountId: string,
  categoryId: string | null
): Record<string, unknown> {
  const memo =
    receipt.items
      .map((item) => item.name)
      .filter(Boolean)
      .join(", ")
      .slice(0, 500) || "E-paragon Lidl Plus";
  return {
    account_id: accountId,
    category_id: categoryId,
    amount: -money(receipt.total),
    payee: receipt.storeName,
    memo,
    date: receipt.date,
    source: "import",
    cleared: true,
  };
}

/** Koperty wydatkowe rodziny — lista dla kategoryzacji pozycji przez LLM. */
async function loadExpenseCategories(
  supabase: LidlSyncClient,
  familyId: string
): Promise<CategoryOption[]> {
  const { data } = await supabase
    .from("budget_categories")
    .select("id, name, group_name")
    .eq("family_id", familyId)
    .not("group_name", "eq", "Przychody");
  if (!Array.isArray(data)) return [];
  return data.filter(
    (row): row is CategoryOption =>
      typeof (row as { id?: unknown }).id === "string" &&
      typeof (row as { name?: unknown }).name === "string"
  );
}

/**
 * Dopasowuje splity kopert do sumy paragonu: różnicę (rabaty, kupony Lidl Plus,
 * których nie ma w kwotach pozycji) domyka największa koperta.
 */
export function fitSplitsToTotal(
  lines: CategorySplitInput[],
  total: number
): CategorySplitInput[] | null {
  const merged = mergeCategorySplitLines(lines);
  if (!merged.length) return null;
  const abs = money(Math.abs(total));
  const sum = money(merged.reduce((acc, line) => acc + line.amount, 0));
  const diff = money(abs - sum);
  if (Math.abs(diff) < 0.005) return merged;
  const largest = merged.reduce((a, b) => (b.amount > a.amount ? b : a));
  if (money(largest.amount + diff) <= 0) return null;
  const adjusted = merged.map((line) =>
    line === largest ? { category_id: line.category_id, amount: money(line.amount + diff) } : line
  );
  return categorySplitsValid(abs, adjusted) ? adjusted : null;
}

/** Główna koperta + splity paragonu z kategorii pozycji (null mapy → fallback). */
export function categorizeLidlReceipt(
  receipt: Pick<LidlReceipt, "items" | "total">,
  itemCategories: Map<string, string> | null,
  fallbackCategoryId: string | null
): { mainCategoryId: string | null; splits: CategorySplitInput[] | null } {
  if (!itemCategories) return { mainCategoryId: fallbackCategoryId, splits: null };
  const lines: CategorySplitInput[] = [];
  let allMatched = receipt.items.length > 0;
  for (const item of receipt.items) {
    const categoryId = itemCategories.get(item.name.trim());
    if (!categoryId) {
      allMatched = false;
      continue;
    }
    lines.push({ category_id: categoryId, amount: item.amount });
  }
  if (!lines.length) return { mainCategoryId: fallbackCategoryId, splits: null };
  // Splity tylko przy pełnym dopasowaniu — częściowe wrzuciłoby resztę paragonu
  // do przypadkowej koperty. Główna kategoria = największa część.
  const fitted = allMatched ? fitSplitsToTotal(lines, receipt.total) : null;
  const pool = fitted ?? mergeCategorySplitLines(lines);
  const main = pool.reduce((a, b) => (b.amount > a.amount ? b : a));
  return {
    mainCategoryId: main.category_id,
    splits: fitted && fitted.length >= 2 ? fitted : null,
  };
}

/** Ostatnia skategoryzowana transakcja "Lidl*" wyznacza kopertę nowych paragonów. */
export async function lidlCategoryFromHistory(
  supabase: LidlSyncClient,
  familyId: string
): Promise<string | null> {
  const { data } = await supabase
    .from("transactions")
    .select("payee, category_id, amount, date")
    .eq("family_id", familyId)
    .not("category_id", "is", null)
    .order("date", { ascending: false })
    .limit(400);
  if (!Array.isArray(data)) return null;
  const rules = buildPayeeCategoryRules(
    data as Array<{ payee: string; category_id: string | null; amount?: number; date?: string }>
  );
  return suggestCategoryForPayee("Lidl", rules);
}

export async function syncLidlReceipts(options: {
  supabase: LidlSyncClient;
  familyId: string;
  userId: string;
  fetchImpl?: typeof fetch;
}): Promise<LidlSyncResult | { error: string; status: number }> {
  const { supabase, familyId, userId } = options;
  const fetchImpl = options.fetchImpl ?? fetch;

  const loaded = await loadLidlIntegration(supabase, familyId);
  if ("error" in loaded && loaded.error) return { error: loaded.error, status: 500 };
  const integration = "integration" in loaded ? loaded.integration : null;
  if (!integration?.credentials) {
    return { error: "Integracja Lidl Plus nie jest skonfigurowana", status: 400 };
  }
  if (!integration.accountId) {
    return { error: "Wybierz konto, na które mają trafiać paragony Lidl", status: 400 };
  }

  const { credentials, accountId } = integration;
  const country = credentials.country ?? LIDL_DEFAULT_COUNTRY;
  const language = credentials.language ?? LIDL_DEFAULT_LANGUAGE;

  let tokens;
  try {
    tokens = await refreshLidlTokens(credentials.refresh_token, fetchImpl);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Lidl Plus: błąd autoryzacji", status: 502 };
  }

  // Rotacja: zapisz nowy refresh token od razu, zanim cokolwiek pójdzie nie tak.
  const rotateError = await persistRotatedToken(supabase, familyId, {
    ...credentials,
    refresh_token: tokens.refreshToken,
  });
  if (rotateError) {
    return { error: `Nie udało się zapisać odświeżonego tokenu: ${rotateError.message}`, status: 500 };
  }

  const result: LidlSyncResult = { imported: 0, skipped: 0, replaced: 0, errors: [], tokenRotated: true };

  let summaries: Array<{ id: string; date: string | null }> = [];
  try {
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const pageRows = await fetchLidlTicketPage(tokens, country, language, page, fetchImpl);
      summaries = summaries.concat(pageRows);
      if (pageRows.length === 0) break;
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Lidl Plus: błąd pobierania paragonów", status: 502 };
  }

  // Najnowsze najpierw: limit MAX_NEW_RECEIPTS ma obcinać najstarsze, nie najświeższe.
  summaries.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));

  // Data startu budżetu: paragony sprzed niej pomijamy przed pobraniem szczegółów.
  const startDate = await loadFamilyStartDate(supabase, familyId);
  if (startDate) {
    const before = summaries.length;
    summaries = summaries.filter((row) => {
      const day = parseLidlDate(row.date);
      return !day || day >= startDate;
    });
    result.skipped += before - summaries.length;
  }

  if (summaries.length === 0) {
    await touchLastSync(supabase, familyId);
    return result;
  }

  const ids = summaries.map((row) => row.id);
  const { data: knownRows } = await supabase
    .from("imported_receipts")
    .select("external_id")
    .eq("family_id", familyId)
    .eq("provider", LIDL_PROVIDER)
    .in("external_id", ids);
  const known = new Set(
    (Array.isArray(knownRows) ? knownRows : []).map((row) => String((row as { external_id?: unknown }).external_id))
  );

  const newIds = ids.filter((id) => !known.has(id)).slice(0, MAX_NEW_RECEIPTS);
  result.skipped = ids.length - newIds.length;
  if (newIds.length === 0) {
    await touchLastSync(supabase, familyId);
    return result;
  }

  const categoryId = await lidlCategoryFromHistory(supabase, familyId);

  // Faza 1: pobierz i sparsuj wszystkie nowe paragony.
  const receipts: LidlReceipt[] = [];
  let firstDetail = true;
  for (const ticketId of newIds) {
    try {
      // Krótka przerwa między zapytaniami — seria 40 strzałów pod rząd prowokuje
      // rate limiting po stronie Lidla.
      if (!firstDetail) await new Promise((resolve) => setTimeout(resolve, 300));
      firstDetail = false;
      const rawDetail = await fetchLidlTicketDetail(tokens, country, language, ticketId, fetchImpl);
      const receipt = parseLidlReceipt(rawDetail);
      if (!receipt) {
        result.errors.push(`Paragon ${ticketId}: nieznany format`);
        continue;
      }
      // Lista mogła nie mieć daty — po sparsowaniu znamy ją na pewno.
      if (startDate && receipt.date < startDate) {
        result.skipped += 1;
        continue;
      }
      receipts.push(receipt);
    } catch (error) {
      result.errors.push(
        `Paragon ${ticketId}: ${error instanceof Error ? error.message : "nieoczekiwany błąd"}`
      );
    }
  }

  // Pula bankowych kopii tych samych płatności (import Enable Banking na
  // dowolnym koncie): paragon ma szczegóły zakupów, więc wygrywa — kopia z
  // banku jest usuwana, a paragon przejmuje jej konto (płatność inną kartą).
  // Wpis dedupe kopii jest przepinany na paragon, by bank nie zaimportował
  // jej ponownie i by weryfikacja gotówki widziała płatność jako potwierdzoną.
  const bankMatcher = await loadBankDuplicateMatcher(supabase, familyId, receipts);

  // Faza 2: zbiorcza kategoryzacja pozycji (jedno wywołanie LLM); null → historia.
  const categories = await loadExpenseCategories(supabase, familyId);
  const itemCategories = await categorizeLidlItemNames(
    receipts.flatMap((receipt) => receipt.items.map((item) => item.name)),
    categories
  );

  // Faza 3: zapis — paragon jako wydatek, pozycje jako splity kopert.
  for (const receipt of receipts) {
    try {
      const bankCopy = bankMatcher.match(accountId, -money(receipt.total), receipt.date);
      // Konto paragonu: domyślne z integracji, chyba że bank dowiódł innego
      // (kopia tej samej płatności na innym koncie — zapłacono inną kartą).
      let receiptAccountId = accountId;
      let takenOverCopyId: string | null = null;
      if (bankCopy) {
        const removed = await supabase
          .from("transactions")
          .delete()
          .eq("family_id", familyId)
          .eq("id", bankCopy.id);
        if (removed.error) {
          result.errors.push(`Paragon ${receipt.id}: usunięcie kopii z banku — ${removed.error.message}`);
        } else {
          result.replaced += 1;
          receiptAccountId = bankCopy.account_id;
          takenOverCopyId = bankCopy.id;
        }
      }
      const { mainCategoryId, splits } = categorizeLidlReceipt(receipt, itemCategories, categoryId);
      const payload = {
        ...buildLidlTransactionInput(receipt, receiptAccountId, mainCategoryId),
        family_id: familyId,
        added_by: userId,
        paid_by: userId,
      };
      // Jak POST /api/transactions: naprawia schemat/cache PostgREST (DDL + NOTIFY)
      // i w ostateczności zapisuje bez opcjonalnych kolumn (paid_by itd.).
      const inserted = await insertRowWithSchemaRepair(
        async (row) => {
          const once = await supabase.from("transactions").insert(row).select("id").single();
          return { data: once.data as { id?: unknown } | null, error: once.error };
        },
        payload
      );
      if (inserted.error || !inserted.data) {
        result.errors.push(`Paragon ${receipt.id}: ${inserted.error ?? "błąd zapisu"}`);
        continue;
      }
      const transactionId = inserted.data.id;
      if (splits && typeof transactionId === "string") {
        const splitWrite = await replaceCategorySplits(supabase, familyId, transactionId, splits);
        if (splitWrite.error) {
          // Transakcja ma już główną kopertę — brak splitów nie blokuje importu.
          console.warn(`[lidl-sync] splity paragonu ${receipt.id}: ${splitWrite.error}`);
        }
      }
      const dedupe = await supabase.from("imported_receipts").insert({
        family_id: familyId,
        provider: LIDL_PROVIDER,
        external_id: receipt.id,
        transaction_id: typeof transactionId === "string" ? transactionId : null,
      });
      if (dedupe.error) {
        result.errors.push(`Paragon ${receipt.id}: zapis deduplikacji — ${dedupe.error.message}`);
        continue;
      }
      if (takenOverCopyId && typeof transactionId === "string") {
        // Wpis dedupe banku wskazywał usuniętą kopię — przepinamy go na paragon,
        // żeby weryfikacja gotówki widziała płatność jako potwierdzoną przez bank.
        const repoint = await supabase
          .from("imported_receipts")
          .update({ transaction_id: transactionId })
          .eq("family_id", familyId)
          .eq("provider", ENABLE_BANKING_PROVIDER)
          .eq("transaction_id", takenOverCopyId);
        if (repoint.error) {
          result.errors.push(`Paragon ${receipt.id}: przepięcie dedupe banku — ${repoint.error.message}`);
        }
      }
      result.imported += 1;
    } catch (error) {
      result.errors.push(
        `Paragon ${receipt.id}: ${error instanceof Error ? error.message : "nieoczekiwany błąd"}`
      );
    }
  }

  if (result.errors.length > 0) {
    // Toast pokazuje tylko licznik — pełne komunikaty muszą trafić do logów serwera.
    console.error(`[lidl-sync] rodzina ${familyId}: ${result.errors.length} błędów`, result.errors.slice(0, 5));
  }

  await touchLastSync(supabase, familyId);
  return result;
}

/**
 * Matcher bankowych kopii: transakcje zaimportowane przez Enable Banking na
 * dowolnym koncie, w oknie dat nowych paragonów (±1 dzień). Konto paragonów
 * ma pierwszeństwo, ale kopia na innym koncie też się dopasowuje (płatność
 * inną kartą) — paragon przejmuje wtedy jej konto. Nogi transferów wykluczamy;
 * przy braku kolumny transfer_id (stary schemat) nie podmieniamy nic.
 */
async function loadBankDuplicateMatcher(
  supabase: LidlSyncClient,
  familyId: string,
  receipts: Array<Pick<LidlReceipt, "date">>
) {
  if (receipts.length === 0) return buildCrossAccountMatcher([]);
  const { data: bankRows } = await supabase
    .from("imported_receipts")
    .select("transaction_id")
    .eq("family_id", familyId)
    .eq("provider", ENABLE_BANKING_PROVIDER)
    .not("transaction_id", "is", null);
  const bankIds = new Set(
    (Array.isArray(bankRows) ? bankRows : [])
      .map((row) => (row as { transaction_id?: unknown }).transaction_id)
      .filter((id): id is string => typeof id === "string" && id.length > 0)
  );
  if (bankIds.size === 0) return buildCrossAccountMatcher([]);

  const minDate = receipts.reduce((min, r) => (r.date < min ? r.date : min), receipts[0].date);
  const since = new Date(Date.parse(`${minDate}T00:00:00Z`) - DUPLICATE_DATE_SLACK_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const { data: txRows, error: txError } = await supabase
    .from("transactions")
    .select("id, account_id, date, amount, transfer_id")
    .eq("family_id", familyId)
    .gte("date", since);
  if (txError) return buildCrossAccountMatcher([]);
  const pool = (Array.isArray(txRows) ? txRows : [])
    .map((row) => row as { id?: unknown; account_id?: unknown; date?: unknown; amount?: unknown; transfer_id?: unknown })
    .filter(
      (row): row is { id: string; account_id: string; date: string; amount: number } =>
        typeof row.id === "string" &&
        bankIds.has(row.id) &&
        row.transfer_id == null &&
        typeof row.account_id === "string" &&
        typeof row.date === "string" &&
        typeof row.amount === "number"
    );
  return buildCrossAccountMatcher(pool);
}

export type LidlRecategorizeResult = {
  updated: number;
  skipped: number;
  errors: string[];
};

/**
 * Wsteczna kategoryzacja już zaimportowanych paragonów: pobiera ich szczegóły
 * z Lidla po external_id z imported_receipts, kategoryzuje pozycje LLM-em i
 * dopisuje splity kopert + główną kategorię do istniejących transakcji.
 * Pomija transakcje, które już mają splity. Kwot, dat i notatek nie rusza.
 */
export async function recategorizeLidlReceipts(options: {
  supabase: LidlSyncClient;
  familyId: string;
  fetchImpl?: typeof fetch;
}): Promise<LidlRecategorizeResult | { error: string; status: number }> {
  const { supabase, familyId } = options;
  const fetchImpl = options.fetchImpl ?? fetch;

  const loaded = await loadLidlIntegration(supabase, familyId);
  if ("error" in loaded && loaded.error) return { error: loaded.error, status: 500 };
  const integration = "integration" in loaded ? loaded.integration : null;
  if (!integration?.credentials) {
    return { error: "Integracja Lidl Plus nie jest skonfigurowana", status: 400 };
  }
  const { credentials } = integration;
  const country = credentials.country ?? LIDL_DEFAULT_COUNTRY;
  const language = credentials.language ?? LIDL_DEFAULT_LANGUAGE;

  const { data: importedRows } = await supabase
    .from("imported_receipts")
    .select("external_id, transaction_id")
    .eq("family_id", familyId)
    .eq("provider", LIDL_PROVIDER);
  const imported = (Array.isArray(importedRows) ? importedRows : [])
    .map((row) => row as { external_id?: unknown; transaction_id?: unknown })
    .filter(
      (row): row is { external_id: string; transaction_id: string } =>
        typeof row.external_id === "string" && typeof row.transaction_id === "string"
    );
  const result: LidlRecategorizeResult = { updated: 0, skipped: 0, errors: [] };
  if (imported.length === 0) return result;

  const { data: splitRows } = await supabase
    .from("transaction_category_splits")
    .select("transaction_id")
    .eq("family_id", familyId)
    .in(
      "transaction_id",
      imported.map((row) => row.transaction_id)
    );
  const withSplits = new Set(
    (Array.isArray(splitRows) ? splitRows : []).map((row) =>
      String((row as { transaction_id?: unknown }).transaction_id)
    )
  );
  const pending = imported.filter((row) => !withSplits.has(row.transaction_id));
  result.skipped = imported.length - pending.length;
  if (pending.length === 0) return result;

  const categories = await loadExpenseCategories(supabase, familyId);
  if (categories.length === 0) {
    return { error: "Brak kopert wydatkowych — najpierw utwórz kategorie budżetu", status: 400 };
  }

  let tokens;
  try {
    tokens = await refreshLidlTokens(credentials.refresh_token, fetchImpl);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Lidl Plus: błąd autoryzacji", status: 502 };
  }
  const rotateError = await persistRotatedToken(supabase, familyId, {
    ...credentials,
    refresh_token: tokens.refreshToken,
  });
  if (rotateError) {
    return { error: `Nie udało się zapisać odświeżonego tokenu: ${rotateError.message}`, status: 500 };
  }

  const parsed: Array<{ transactionId: string; receipt: LidlReceipt }> = [];
  let firstDetail = true;
  for (const row of pending) {
    try {
      if (!firstDetail) await new Promise((resolve) => setTimeout(resolve, 300));
      firstDetail = false;
      const rawDetail = await fetchLidlTicketDetail(tokens, country, language, row.external_id, fetchImpl);
      const receipt = parseLidlReceipt(rawDetail);
      if (!receipt) {
        result.errors.push(`Paragon ${row.external_id}: nieznany format`);
        continue;
      }
      parsed.push({ transactionId: row.transaction_id, receipt });
    } catch (error) {
      result.errors.push(
        `Paragon ${row.external_id}: ${error instanceof Error ? error.message : "nieoczekiwany błąd"}`
      );
    }
  }
  if (parsed.length === 0) return result;

  const itemCategories = await categorizeLidlItemNames(
    parsed.flatMap((entry) => entry.receipt.items.map((item) => item.name)),
    categories
  );
  if (!itemCategories) {
    return { error: "Kategoryzacja LLM jest niedostępna — spróbuj później", status: 502 };
  }

  for (const { transactionId, receipt } of parsed) {
    const { mainCategoryId, splits } = categorizeLidlReceipt(receipt, itemCategories, null);
    if (!mainCategoryId) {
      result.errors.push(`Paragon ${receipt.id}: nie dopasowano żadnej koperty`);
      continue;
    }
    const updated = await supabase
      .from("transactions")
      .update({ category_id: mainCategoryId })
      .eq("id", transactionId)
      .eq("family_id", familyId);
    if (updated.error) {
      result.errors.push(`Paragon ${receipt.id}: ${updated.error.message}`);
      continue;
    }
    if (splits) {
      const splitWrite = await replaceCategorySplits(supabase, familyId, transactionId, splits);
      if (splitWrite.error) {
        result.errors.push(`Paragon ${receipt.id}: splity — ${splitWrite.error}`);
        continue;
      }
    }
    result.updated += 1;
  }

  if (result.errors.length > 0) {
    console.error(
      `[lidl-sync] przekategoryzowanie, rodzina ${familyId}: ${result.errors.length} błędów`,
      result.errors.slice(0, 5)
    );
  }
  return result;
}

/** Czy ostatnia synchronizacja jest świeższa niż staleHours (dla cichej synchronizacji). */
export function isLidlSyncFresh(
  lastSyncAt: string | null,
  staleHours: number,
  now: Date = new Date()
): boolean {
  if (!lastSyncAt) return false;
  const last = Date.parse(lastSyncAt);
  if (Number.isNaN(last)) return false;
  return now.getTime() - last < staleHours * 3_600_000;
}

/** Konto członka rodziny, na które cron podpisuje importowane transakcje: owner, potem najstarszy. */
export async function pickLidlSyncUser(
  supabase: LidlSyncClient,
  familyId: string
): Promise<string | null> {
  const { data } = await supabase
    .from("family_members")
    .select("user_id, role")
    .eq("family_id", familyId)
    .order("joined_at", { ascending: true });
  if (!Array.isArray(data)) return null;
  const rows = data as Array<{ user_id?: unknown; role?: unknown }>;
  const owner = rows.find((row) => row.role === "owner");
  const chosen = owner ?? rows[0];
  return chosen && typeof chosen.user_id === "string" ? chosen.user_id : null;
}

export type LidlCronFamilyResult = {
  familyId: string;
  result: LidlSyncResult | { error: string; status: number };
};

/**
 * Tryb cron (service role): iteruje po rodzinach z integracją Lidl Plus.
 * Service role omija RLS, więc każde zapytanie wewnątrz jawnie filtruje po family_id.
 */
export async function syncAllLidlIntegrations(options: {
  supabase: LidlSyncClient;
  fetchImpl?: typeof fetch;
}): Promise<{ families: LidlCronFamilyResult[] } | { error: string }> {
  const { supabase, fetchImpl } = options;
  const { data, error } = await supabase
    .from("family_integrations")
    .select("family_id")
    .eq("provider", LIDL_PROVIDER);
  if (error) return { error: error.message };

  const familyIds = (Array.isArray(data) ? data : [])
    .map((row) => (row as { family_id?: unknown }).family_id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);

  const families: LidlCronFamilyResult[] = [];
  for (const familyId of familyIds) {
    const userId = await pickLidlSyncUser(supabase, familyId);
    if (!userId) {
      families.push({
        familyId,
        result: { error: "Brak członka rodziny do podpisania transakcji", status: 500 },
      });
      continue;
    }
    const result = await syncLidlReceipts({ supabase, familyId, userId, fetchImpl });
    families.push({ familyId, result });
  }
  return { families };
}

async function touchLastSync(supabase: LidlSyncClient, familyId: string) {
  await supabase
    .from("family_integrations")
    .update({ last_sync_at: new Date().toISOString() })
    .eq("family_id", familyId)
    .eq("provider", LIDL_PROVIDER);
}
