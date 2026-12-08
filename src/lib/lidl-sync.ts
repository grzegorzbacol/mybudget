import {
  LIDL_DEFAULT_COUNTRY,
  LIDL_DEFAULT_LANGUAGE,
  LIDL_PROVIDER,
  fetchLidlTicketDetail,
  fetchLidlTicketPage,
  parseLidlCredentials,
  parseLidlReceipt,
  refreshLidlTokens,
  type LidlReceipt,
} from "./lidl-plus";
import { buildPayeeCategoryRules, suggestCategoryForPayee } from "./categorize";
import { money } from "./money";
import { insertRowWithSchemaRepair } from "./schema-write";

type QueryError = { message: string } | null;
type QueryResult = { data: unknown; error: QueryError };

/** Loose on purpose — Supabase builders are too recursive to assign here. */
type LidlFilter = PromiseLike<QueryResult> & {
  eq: (column: string, value: string) => LidlFilter;
  in: (column: string, values: readonly string[]) => LidlFilter;
  gte: (column: string, value: string) => LidlFilter;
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

  const result: LidlSyncResult = { imported: 0, skipped: 0, errors: [], tokenRotated: true };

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
      const payload = {
        ...buildLidlTransactionInput(receipt, accountId, categoryId),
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
        result.errors.push(`Paragon ${ticketId}: ${inserted.error ?? "błąd zapisu"}`);
        continue;
      }
      const transactionId = inserted.data.id;
      const dedupe = await supabase.from("imported_receipts").insert({
        family_id: familyId,
        provider: LIDL_PROVIDER,
        external_id: receipt.id,
        transaction_id: typeof transactionId === "string" ? transactionId : null,
      });
      if (dedupe.error) {
        result.errors.push(`Paragon ${ticketId}: zapis deduplikacji — ${dedupe.error.message}`);
        continue;
      }
      result.imported += 1;
    } catch (error) {
      result.errors.push(
        `Paragon ${ticketId}: ${error instanceof Error ? error.message : "nieoczekiwany błąd"}`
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
