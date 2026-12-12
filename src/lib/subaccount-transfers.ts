import { randomUUID } from "crypto";
import { createAccountRow, type AccountClient } from "./accounts";
import { isTransferTx } from "./budget";
import { money } from "./money";
import { isBalanceAdjustmentTx, isOpeningBalanceTx } from "./opening-balance";
import { isSchemaLagError } from "./schema";
import {
  isImportedSource,
  loadAccountNames,
  transferLegMemo,
  transferLegPayee,
  type AutoPairClient,
} from "./transfer-autopair";
import { convertTransactionToTransfer } from "./transfer-write";
import {
  detectSubaccountTransfer,
  isVatSubaccountName,
  VAT_SUBACCOUNT_NAME,
} from "./subaccount-detect";

export {
  detectSubaccountTransfer,
  isVatSubaccountName,
  needsSubaccountTarget,
  SUBACCOUNT_TRANSFER_LABEL,
  VAT_SUBACCOUNT_NAME,
  type SubaccountTransferKind,
} from "./subaccount-detect";

export type SubaccountRouteTx = {
  id: string;
  account_id: string;
  amount: number;
  date: string;
  payee: string;
  memo: string | null;
  source: string | null;
  cleared?: boolean | null;
  transfer_id?: string | null;
  transfer_account_id?: string | null;
};

export type SubaccountRoutePlan = {
  existingId: string;
  transferId: string;
  /** Nowe pola istniejącego wiersza — zostaje na swoim koncie. */
  existing: Record<string, unknown>;
  /** Druga noga, wstawiana na subkoncie. */
  counterpart: Record<string, unknown>;
};

/**
 * Zamiana wiersza z wyciągu w transfer z subkontem: istniejący wiersz zostaje na
 * swoim koncie (dedupe importu dalej go widzi), druga noga powstaje na subkoncie
 * z przeciwną kwotą. Kierunek wynika ze znaku: −X to wpłata na subkonto, +X powrót.
 */
export function planSubaccountTransfer(input: {
  tx: SubaccountRouteTx;
  familyId: string;
  userId: string | null;
  subaccountId: string;
  subaccountName: string;
  accountName: string | null | undefined;
}): SubaccountRoutePlan {
  const { tx } = input;
  const transferId = tx.transfer_id ?? randomUUID();
  const amount = money(tx.amount);
  return {
    existingId: tx.id,
    transferId,
    existing: {
      transfer_id: transferId,
      transfer_account_id: input.subaccountId,
      category_id: null,
      payee: transferLegPayee(amount, input.subaccountName),
      memo: transferLegMemo(tx),
    },
    counterpart: {
      family_id: input.familyId,
      account_id: input.subaccountId,
      transfer_account_id: tx.account_id,
      transfer_id: transferId,
      category_id: null,
      amount: money(-amount),
      payee: transferLegPayee(-amount, input.accountName),
      memo: transferLegMemo(tx),
      date: tx.date,
      cleared: tx.cleared ?? true,
      source: "manual",
      added_by: input.userId,
    },
  };
}

/** Wiersze z wyciągów rozpoznane jako przelewy VAT, które wciąż nie są transferem. */
export function selectVatRows<T extends SubaccountRouteTx>(rows: T[]): T[] {
  return rows.filter(
    (row) =>
      isImportedSource(row.source) &&
      !isTransferTx(row) &&
      !isOpeningBalanceTx(row) &&
      !isBalanceAdjustmentTx(row) &&
      money(row.amount) !== 0 &&
      detectSubaccountTransfer(row) === "vat"
  );
}

type SubaccountClient = AutoPairClient & AccountClient;

/** Konto „Subkonto VAT” rodziny — tworzone przy pierwszym przelewie VAT (śledzone: to nie są pieniądze do wydania). */
export async function ensureVatSubaccount(
  supabase: SubaccountClient,
  familyId: string
): Promise<{ id: string; name: string; created: boolean } | { error: string }> {
  const { data, error } = await supabase.from("accounts").select("id, name").eq("family_id", familyId);
  if (error) return { error: `Subkonto VAT: ${error.message}` };
  for (const row of Array.isArray(data) ? data : []) {
    const record = row as { id?: unknown; name?: unknown };
    if (typeof record.id === "string" && typeof record.name === "string" && isVatSubaccountName(record.name)) {
      return { id: record.id, name: record.name, created: false };
    }
  }
  const created = await createAccountRow(supabase, {
    family_id: familyId,
    name: VAT_SUBACCOUNT_NAME,
    type: "checking",
    on_budget: false,
  });
  if (!created.account) return { error: `Subkonto VAT: ${created.error ?? "nie udało się utworzyć konta"}` };
  return { id: created.account.id, name: created.account.name, created: true };
}

export const SUBACCOUNT_SCAN_LIMIT = 4000;

/**
 * Przelewy VAT z wyciągów (cały rejestr, do limitu od najnowszych) → transfery na
 * „Subkonto VAT”. Konto powstaje dopiero, gdy jest co na nie przeksięgować.
 */
export async function routeVatTransfers(
  supabase: SubaccountClient,
  familyId: string,
  options: { userId?: string | null; accountNames?: ReadonlyMap<string, string> } = {}
): Promise<{ routed: number; accountCreated: boolean; errors: string[] }> {
  const none = { routed: 0, accountCreated: false, errors: [] as string[] };
  const { data, error } = await supabase
    .from("transactions")
    .select("id, account_id, date, amount, payee, memo, source, cleared, transfer_id, transfer_account_id")
    .eq("family_id", familyId)
    .order("date", { ascending: false })
    .limit(SUBACCOUNT_SCAN_LIMIT);
  if (error) {
    if (isSchemaLagError(error.message)) return none;
    return { ...none, errors: [`Przelewy VAT: ${error.message}`] };
  }
  const rows = (Array.isArray(data) ? data : [])
    .map((row) => row as Record<string, unknown>)
    .filter((row) => typeof row.id === "string" && typeof row.account_id === "string" && typeof row.date === "string")
    .map(
      (row): SubaccountRouteTx => ({
        id: row.id as string,
        account_id: row.account_id as string,
        date: (row.date as string).slice(0, 10),
        amount: Number(row.amount),
        payee: typeof row.payee === "string" ? row.payee : "",
        memo: typeof row.memo === "string" ? row.memo : null,
        source: typeof row.source === "string" ? row.source : null,
        cleared: typeof row.cleared === "boolean" ? row.cleared : null,
        transfer_id: typeof row.transfer_id === "string" ? row.transfer_id : null,
        transfer_account_id: typeof row.transfer_account_id === "string" ? row.transfer_account_id : null,
      })
    );
  const vatRows = selectVatRows(rows);
  if (vatRows.length === 0) return none;

  const subaccount = await ensureVatSubaccount(supabase, familyId);
  if ("error" in subaccount) return { ...none, errors: [subaccount.error] };

  const accountNames = options.accountNames ?? (await loadAccountNames(supabase, familyId));
  let routed = 0;
  const errors: string[] = [];
  for (const tx of vatRows) {
    if (tx.account_id === subaccount.id) continue;
    const plan = planSubaccountTransfer({
      tx,
      familyId,
      userId: options.userId ?? null,
      subaccountId: subaccount.id,
      subaccountName: subaccount.name,
      accountName: accountNames.get(tx.account_id),
    });
    const converted = await convertTransactionToTransfer(
      {
        existingId: plan.existingId,
        familyId,
        outgoing: plan.existing,
        incoming: plan.counterpart,
        existingTransferId: tx.transfer_id ?? null,
      },
      {
        updateOutgoing: async (row) => {
          const once = await supabase
            .from("transactions")
            .update(row)
            .eq("id", plan.existingId)
            .eq("family_id", familyId)
            .select("id")
            .maybeSingle();
          return { data: once.data as { id?: unknown } | null, error: once.error };
        },
        insertIncoming: async (rows) => {
          const once = await supabase.from("transactions").insert(rows).select("id");
          return { data: once.data as Array<{ id?: unknown }> | null, error: once.error };
        },
      }
    );
    if (!converted.data) {
      errors.push(`Przelew VAT ${tx.date} ${tx.payee}: ${converted.error ?? "błąd zapisu"}`);
      continue;
    }
    routed += 1;
  }
  return { routed, accountCreated: subaccount.created, errors };
}
