import type { Account } from "@/lib/types";
import { normalizeCardEnding } from "@/lib/card-endings";
import { isMissingRelationError, isSchemaLagError } from "@/lib/schema";
import { removeCreditPaymentCategory } from "@/lib/credit-cards-write";
import {
  decideAccountDelete,
  type AccountDeleteDecision,
  type AccountRelatedCounts,
} from "@/lib/account-delete-policy";

export {
  accountDeleteBlockedMessage,
  accountHasRelatedData,
  decideAccountDelete,
  emptyRelatedCounts,
  isAccountId,
  isQaLeftoverAccountName,
  relatedCountTotal,
} from "@/lib/account-delete-policy";
export type { AccountDeleteDecision, AccountRelatedCounts } from "@/lib/account-delete-policy";

/** PostgREST client with `from("accounts")` — server, admin, or browser. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AccountClient = { from: (relation: string) => any };

export type AccountCreateInput = {
  family_id: string;
  name: string;
  type: string;
  balance?: number;
  currency?: string;
  on_budget?: boolean;
  owner_user_id?: string | null;
};

export function isAccountTypeCheckError(message?: string | null): boolean {
  if (!message) return false;
  return /accounts_type_check|check constraint.*accounts|invalid input value for enum/i.test(message);
}

export function accountInsertRow(input: AccountCreateInput): Record<string, unknown> {
  const row: Record<string, unknown> = {
    family_id: input.family_id,
    name: input.name.trim(),
    type: input.type,
    balance: input.balance ?? 0,
    currency: input.currency ?? "PLN",
  };
  if (typeof input.on_budget === "boolean") {
    row.on_budget = input.on_budget;
  }
  if (input.owner_user_id) {
    row.owner_user_id = input.owner_user_id;
  }
  return row;
}

export async function createAccountRow(
  supabase: AccountClient,
  input: AccountCreateInput
): Promise<{ account?: Account; warning?: string; error?: string }> {
  const full = accountInsertRow(input);
  const insertOnce = async (row: Record<string, unknown>) =>
    supabase.from("accounts").insert(row).select().single();

  let result = await insertOnce(full);
  if (!result.error && result.data) {
    return { account: result.data as Account };
  }

  const firstMessage = result.error?.message ?? "";
  if (isSchemaLagError(firstMessage) || isAccountTypeCheckError(firstMessage)) {
    const { applyEnsureSchema } = await import("./ensure-schema");
    await applyEnsureSchema();
    result = await insertOnce(full);
    if (!result.error && result.data) {
      return { account: result.data as Account };
    }
  }

  const message = result.error?.message ?? firstMessage;
  if (isSchemaLagError(message) && /on_budget/i.test(message)) {
    const rest = { ...full };
    delete rest.on_budget;
    const stripped = await insertOnce(rest);
    if (!stripped.error && stripped.data) {
      return {
        account: stripped.data as Account,
        warning: "Konto utworzone bez kolumny on_budget — zredeployuj Coolify, żeby dociągnąć schemat.",
      };
    }
    return { error: stripped.error?.message ?? message };
  }

  return { error: message || "Nie udało się utworzyć konta" };
}

export type AccountUpdateInput = {
  name?: string;
  type?: string;
  on_budget?: boolean;
  /** Końcówki kart (4 cyfry) — zasilenia „Top-Up by *dddd” z nich to transfery z tego konta. */
  card_endings?: string[];
};

/** Kolumny dodane po 001, których może brakować na żywej bazie — zapis bez nich z ostrzeżeniem. */
const OPTIONAL_ACCOUNT_COLUMNS = ["on_budget", "card_endings"] as const;

export type AccountPatchResult =
  | { ok: true; row: Record<string, unknown> }
  | { ok: false; error: string };

export function accountPatchRow(input: AccountUpdateInput): AccountPatchResult {
  const row: Record<string, unknown> = {};
  if (typeof input.name === "string") {
    const name = input.name.trim();
    if (!name) return { ok: false, error: "Nazwa nie może być pusta" };
    row.name = name;
  }
  if (typeof input.type === "string" && input.type) {
    row.type = input.type;
  }
  if (typeof input.on_budget === "boolean") {
    row.on_budget = input.on_budget;
  }
  if (Array.isArray(input.card_endings)) {
    const endings: string[] = [];
    for (const value of input.card_endings) {
      const ending = normalizeCardEnding(value);
      if (!ending) return { ok: false, error: `Końcówka karty to 4 cyfry (np. 7118), nie „${String(value)}”` };
      if (!endings.includes(ending)) endings.push(ending);
    }
    row.card_endings = endings;
  }
  if (Object.keys(row).length === 0) {
    return { ok: false, error: "Brak zmian" };
  }
  return { ok: true, row };
}

export async function updateAccountRow(
  supabase: AccountClient,
  input: { familyId: string; accountId: string } & AccountUpdateInput
): Promise<{ account?: Account; warning?: string; error?: string; status?: number }> {
  const patch = accountPatchRow(input);
  if (!patch.ok) {
    return { error: patch.error, status: 400 };
  }

  const updateOnce = async (row: Record<string, unknown>) =>
    supabase
      .from("accounts")
      .update(row)
      .eq("id", input.accountId)
      .eq("family_id", input.familyId)
      .select()
      .maybeSingle();

  let result = await updateOnce(patch.row);
  if (!result.error && result.data) {
    return { account: result.data as Account };
  }
  if (!result.error && !result.data) {
    return { error: "Nie znaleziono konta", status: 404 };
  }

  const firstMessage = result.error?.message ?? "";
  if (isSchemaLagError(firstMessage) || isAccountTypeCheckError(firstMessage)) {
    const { applyEnsureSchema } = await import("./ensure-schema");
    await applyEnsureSchema();
    result = await updateOnce(patch.row);
    if (!result.error && result.data) {
      return { account: result.data as Account };
    }
    if (!result.error && !result.data) {
      return { error: "Nie znaleziono konta", status: 404 };
    }
  }

  const message = result.error?.message ?? firstMessage;
  const missing = isSchemaLagError(message)
    ? OPTIONAL_ACCOUNT_COLUMNS.filter((col) => col in patch.row && new RegExp(`\\b${col}\\b`, "i").test(message))
    : [];
  if (missing.length > 0) {
    const rest = { ...patch.row };
    for (const col of missing) delete rest[col];
    const columns = missing.join(", ");
    if (Object.keys(rest).length === 0) {
      return {
        error: `Nie udało się zapisać ${columns} — zredeployuj Coolify, żeby dociągnąć schemat (migracje 008/023).`,
        status: 500,
      };
    }
    const stripped = await updateOnce(rest);
    if (!stripped.error && stripped.data) {
      return {
        account: stripped.data as Account,
        warning: `Zapisano bez kolumny ${columns} — zredeployuj Coolify, żeby dociągnąć schemat.`,
      };
    }
    return { error: stripped.error?.message ?? message, status: 500 };
  }

  return { error: message || "Nie udało się zapisać konta", status: 500 };
}

export type LedgerAccount = {
  id: string;
  name: string;
  on_budget?: boolean;
  type?: string;
  balance?: number;
};

function asLedgerAccount(row: {
  id: string;
  name?: string | null;
  on_budget?: boolean | null;
  type?: string | null;
  balance?: number | string | null;
}): LedgerAccount {
  const account: LedgerAccount = {
    id: row.id,
    name: typeof row.name === "string" ? row.name : "",
  };
  if (row.on_budget != null) account.on_budget = row.on_budget;
  if (typeof row.type === "string") account.type = row.type;
  if (row.balance != null && Number.isFinite(Number(row.balance))) account.balance = Number(row.balance);
  return account;
}

export async function loadAccountForLedger(
  supabase: AccountClient,
  familyId: string,
  accountId: string
): Promise<{ account: LedgerAccount | null; error?: string }> {
  const withBudget = await supabase
    .from("accounts")
    .select("id, name, on_budget, type, balance")
    .eq("id", accountId)
    .eq("family_id", familyId)
    .maybeSingle();

  if (!withBudget.error) {
    const row = withBudget.data;
    if (!row) return { account: null };
    return { account: asLedgerAccount(row) };
  }

  if (isSchemaLagError(withBudget.error.message)) {
    const fallback = await supabase
      .from("accounts")
      .select("id, name")
      .eq("id", accountId)
      .eq("family_id", familyId)
      .maybeSingle();
    if (fallback.data) {
      return {
        account: {
          id: fallback.data.id,
          name: typeof fallback.data.name === "string" ? fallback.data.name : "",
          // Live Coolify may still lack accounts.on_budget; default is on-budget.
          on_budget: true,
        },
      };
    }
  }

  return { account: null, error: withBudget.error.message };
}

type RelatedTx = { id: string; transfer_id?: string | null };

async function loadRelatedTransactions(
  supabase: AccountClient,
  familyId: string,
  accountId: string
): Promise<{ rows: RelatedTx[]; error?: string }> {
  let primary = await supabase
    .from("transactions")
    .select("id, transfer_id")
    .eq("family_id", familyId)
    .eq("account_id", accountId);

  if (primary.error && isSchemaLagError(primary.error.message)) {
    primary = await supabase
      .from("transactions")
      .select("id")
      .eq("family_id", familyId)
      .eq("account_id", accountId);
  }

  if (primary.error) {
    return { rows: [], error: primary.error.message };
  }

  const byId = new Map<string, RelatedTx>();
  for (const row of (primary.data ?? []) as RelatedTx[]) {
    byId.set(row.id, row);
  }

  const transferTarget = await supabase
    .from("transactions")
    .select("id, transfer_id")
    .eq("family_id", familyId)
    .eq("transfer_account_id", accountId);

  if (transferTarget.error) {
    if (!isSchemaLagError(transferTarget.error.message)) {
      return { rows: Array.from(byId.values()), error: transferTarget.error.message };
    }
  } else {
    for (const row of (transferTarget.data ?? []) as RelatedTx[]) {
      byId.set(row.id, row);
    }
  }

  return { rows: Array.from(byId.values()) };
}

async function countScheduledForAccount(
  supabase: AccountClient,
  familyId: string,
  accountId: string
): Promise<{ count: number; error?: string }> {
  const onAccount = await supabase
    .from("scheduled_transactions")
    .select("id")
    .eq("family_id", familyId)
    .eq("account_id", accountId);

  if (onAccount.error) {
    if (isMissingRelationError(onAccount.error.message)) {
      return { count: 0 };
    }
    return { count: 0, error: onAccount.error.message };
  }

  const ids = new Set(((onAccount.data ?? []) as Array<{ id: string }>).map((r) => r.id));

  const asTransfer = await supabase
    .from("scheduled_transactions")
    .select("id")
    .eq("family_id", familyId)
    .eq("transfer_account_id", accountId);

  if (asTransfer.error) {
    if (isSchemaLagError(asTransfer.error.message) || isMissingRelationError(asTransfer.error.message)) {
      return { count: ids.size };
    }
    return { count: ids.size, error: asTransfer.error.message };
  }

  for (const row of (asTransfer.data ?? []) as Array<{ id: string }>) {
    ids.add(row.id);
  }
  return { count: ids.size };
}

async function deleteRelatedAccountData(
  supabase: AccountClient,
  familyId: string,
  accountId: string,
  rows: RelatedTx[]
): Promise<{ error?: string }> {
  const transferIds = Array.from(
    new Set(rows.map((row) => row.transfer_id).filter((id): id is string => Boolean(id)))
  );

  if (transferIds.length > 0) {
    const paired = await supabase
      .from("transactions")
      .delete()
      .eq("family_id", familyId)
      .in("transfer_id", transferIds);
    if (paired.error) {
      return { error: paired.error.message };
    }
  }

  const leftover = await supabase
    .from("transactions")
    .delete()
    .eq("family_id", familyId)
    .eq("account_id", accountId);
  if (leftover.error) {
    return { error: leftover.error.message };
  }

  const scheduledOnAccount = await supabase
    .from("scheduled_transactions")
    .delete()
    .eq("family_id", familyId)
    .eq("account_id", accountId);
  if (scheduledOnAccount.error && !isMissingRelationError(scheduledOnAccount.error.message)) {
    return { error: scheduledOnAccount.error.message };
  }

  const clearTransferTarget = await supabase
    .from("scheduled_transactions")
    .update({ transfer_account_id: null })
    .eq("family_id", familyId)
    .eq("transfer_account_id", accountId);
  if (
    clearTransferTarget.error &&
    !isMissingRelationError(clearTransferTarget.error.message) &&
    !isSchemaLagError(clearTransferTarget.error.message)
  ) {
    return { error: clearTransferTarget.error.message };
  }

  return {};
}

export async function deleteAccountRow(
  supabase: AccountClient,
  input: { familyId: string; accountId: string; force?: boolean }
): Promise<
  AccountDeleteDecision & {
    account?: { id: string; name: string };
    error?: string;
  }
> {
  const loaded = await supabase
    .from("accounts")
    .select("id, name, type")
    .eq("id", input.accountId)
    .eq("family_id", input.familyId)
    .maybeSingle();

  if (loaded.error) {
    return { ok: false, status: 500, reason: "failed", error: loaded.error.message };
  }

  const account = (loaded.data as { id: string; name: string; type?: string } | null) ?? null;
  const related = await loadRelatedTransactions(supabase, input.familyId, input.accountId);
  if (related.error) {
    return { ok: false, status: 500, reason: "failed", error: related.error };
  }

  const scheduled = await countScheduledForAccount(supabase, input.familyId, input.accountId);
  if (scheduled.error) {
    return { ok: false, status: 500, reason: "failed", error: scheduled.error };
  }

  const counts: AccountRelatedCounts = {
    transactions: related.rows.length,
    scheduled: scheduled.count,
    transferPairs: new Set(
      related.rows.map((row) => row.transfer_id).filter((id): id is string => Boolean(id))
    ).size,
  };

  const decision = decideAccountDelete({ account, counts, force: input.force });
  if (!decision.ok || !account) {
    return { ...decision, account: account ?? undefined };
  }

  if (decision.mode === "cascade") {
    const removed = await deleteRelatedAccountData(
      supabase,
      input.familyId,
      input.accountId,
      related.rows
    );
    if (removed.error) {
      return { ok: false, status: 500, reason: "failed", error: removed.error, account };
    }
  }

  if (account.type === "credit") {
    await removeCreditPaymentCategory(supabase, input.familyId, {
      id: account.id,
      name: account.name,
      type: "credit",
    });
  }

  const deleted = await supabase
    .from("accounts")
    .delete()
    .eq("id", input.accountId)
    .eq("family_id", input.familyId);

  if (deleted.error) {
    return { ok: false, status: 500, reason: "failed", error: deleted.error.message, account };
  }

  return { ...decision, account };
}
