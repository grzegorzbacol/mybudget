import {
  ENABLE_BANKING_PROVIDER,
  fetchAccountTransactions,
  getEnableBankingConfig,
  type EbAccount,
  type EnableBankingConfig,
} from "./enable-banking";
import { buildPayeeCategoryRules, suggestCategoryForPayee } from "./categorize";
import { insertRowWithSchemaRepair } from "./schema-write";
import type { LidlSyncClient } from "./lidl-sync";
import { loadFamilyStartDate, pickLidlSyncUser } from "./lidl-sync";

/** Klient Supabase o tym samym luźnym kontrakcie co w lidl-sync. */
export type BankSyncClient = LidlSyncClient;

// ---------------------------------------------------------------------------
// Kształt credentials w family_integrations (provider: enable_banking).
// ---------------------------------------------------------------------------

export type BankCredentials = {
  /** Sesja Enable Banking po autoryzacji w banku. */
  session_id?: string;
  valid_until?: string;
  aspsp_name?: string;
  aspsp_country?: string;
  /** Konta zwrócone przez bank (do pokazania w ustawieniach). */
  accounts?: EbAccount[];
  /** Mapowanie: uid konta w Enable Banking → id konta MyBudget. */
  account_map?: Record<string, string>;
  /** Oczekująca autoryzacja (anty-CSRF state). */
  pending_state?: string;
  pending_started_at?: string;
};

export function parseBankCredentials(raw: unknown): BankCredentials {
  if (!raw || typeof raw !== "object") return {};
  const row = raw as Record<string, unknown>;
  const accounts = Array.isArray(row.accounts)
    ? row.accounts
        .map((item) => item as { uid?: unknown; iban?: unknown; name?: unknown; currency?: unknown })
        .filter((item): item is { uid: string } & Record<string, unknown> => typeof item.uid === "string")
        .map((item) => ({
          uid: item.uid as string,
          iban: typeof item.iban === "string" ? item.iban : null,
          name: typeof item.name === "string" ? item.name : null,
          currency: typeof item.currency === "string" ? item.currency : null,
        }))
    : undefined;
  const accountMap =
    row.account_map && typeof row.account_map === "object"
      ? Object.fromEntries(
          Object.entries(row.account_map as Record<string, unknown>).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length > 0
          )
        )
      : undefined;
  return {
    session_id: typeof row.session_id === "string" ? row.session_id : undefined,
    valid_until: typeof row.valid_until === "string" ? row.valid_until : undefined,
    aspsp_name: typeof row.aspsp_name === "string" ? row.aspsp_name : undefined,
    aspsp_country: typeof row.aspsp_country === "string" ? row.aspsp_country : undefined,
    accounts,
    account_map: accountMap,
    pending_state: typeof row.pending_state === "string" ? row.pending_state : undefined,
    pending_started_at: typeof row.pending_started_at === "string" ? row.pending_started_at : undefined,
  };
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
  errors: string[];
  accountsSynced: number;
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

export async function syncBankTransactions(options: {
  supabase: BankSyncClient;
  familyId: string;
  userId: string;
  config?: EnableBankingConfig | null;
  fetchImpl?: typeof fetch;
  now?: Date;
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
  const credentials = integration?.credentials;
  if (!credentials?.session_id) {
    return { error: "Bank nie jest połączony — autoryzuj dostęp w Ustawieniach", status: 400, code: "NOT_CONNECTED" };
  }
  if (isSessionExpired(credentials.valid_until, options.now)) {
    return {
      error: "Zgoda PSD2 wygasła — połącz bank ponownie w Ustawieniach",
      status: 400,
      code: "SESSION_EXPIRED",
    };
  }
  const accountMap = credentials.account_map ?? {};
  const mappedUids = Object.keys(accountMap);
  if (mappedUids.length === 0) {
    return { error: "Przypisz konta bankowe do kont MyBudget w Ustawieniach", status: 400, code: "NO_ACCOUNT_MAP" };
  }

  const startDate = await loadFamilyStartDate(supabase, familyId);
  const dateFrom = computeDateFrom({
    lastSyncAt: integration?.lastSyncAt ?? null,
    startDate,
    now: options.now,
  });

  const result: BankSyncResult = { imported: 0, skipped: 0, errors: [], accountsSynced: 0 };
  const payeeRules = await loadPayeeRules(supabase, familyId);

  for (const uid of mappedUids) {
    const accountId = accountMap[uid];
    let transactions;
    try {
      transactions = await fetchAccountTransactions(config, uid, dateFrom, fetchImpl);
    } catch (error) {
      result.errors.push(
        `Konto ${uid.slice(0, 8)}…: ${error instanceof Error ? error.message : "błąd pobierania"}`
      );
      continue;
    }
    result.accountsSynced += 1;
    if (transactions.length === 0) continue;

    // Transakcje sprzed daty startu budżetu pomijamy.
    const inRange = transactions.filter((tx) => !startDate || tx.date >= startDate);
    result.skipped += transactions.length - inRange.length;
    if (inRange.length === 0) continue;

    const ids = inRange.map((tx) => tx.externalId);
    const { data: knownRows } = await supabase
      .from("imported_receipts")
      .select("external_id")
      .eq("family_id", familyId)
      .eq("provider", ENABLE_BANKING_PROVIDER)
      .in("external_id", ids);
    const known = new Set(
      (Array.isArray(knownRows) ? knownRows : []).map((row) =>
        String((row as { external_id?: unknown }).external_id)
      )
    );

    for (const tx of inRange) {
      if (known.has(tx.externalId)) {
        result.skipped += 1;
        continue;
      }
      try {
        const categoryId = tx.amount < 0 ? suggestCategoryForPayee(tx.payee, payeeRules) : null;
        const payload = {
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
          external_id: tx.externalId,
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
}): Promise<{ families: BankCronFamilyResult[] } | { error: string }> {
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
  for (const familyId of familyIds) {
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
  return { families };
}
