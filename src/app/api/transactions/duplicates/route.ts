import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/api-helpers";
import { isMissingRelationError, isSchemaLagError } from "@/lib/schema";
import { findImportDuplicatePairs, type DuplicateScanTx } from "@/lib/duplicate-scan";
import { ENABLE_BANKING_PROVIDER } from "@/lib/enable-banking";

export const dynamic = "force-dynamic";

const SCAN_LIMIT = 4000;

export async function GET() {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }

  const loadTransactions = async (columns: string) =>
    ctx.supabase
      .from("transactions")
      .select(columns)
      .eq("family_id", ctx.family.id)
      .order("date", { ascending: false })
      .limit(SCAN_LIMIT);

  let txRes = await loadTransactions(
    "id, account_id, date, amount, payee, memo, source, category_id, transfer_id"
  );
  if (txRes.error && isSchemaLagError(txRes.error.message)) {
    // Starsze bazy bez transfer_id — skan i tak działa, tylko bez wykluczania transferów.
    txRes = await loadTransactions("id, account_id, date, amount, payee, memo, source, category_id");
  }
  if (txRes.error) {
    return NextResponse.json({ error: txRes.error.message }, { status: 500 });
  }

  const receiptRes = await ctx.supabase
    .from("imported_receipts")
    .select("transaction_id, provider")
    .eq("family_id", ctx.family.id);
  if (receiptRes.error && !isMissingRelationError(receiptRes.error.message)) {
    return NextResponse.json({ error: receiptRes.error.message }, { status: 500 });
  }
  // Paragony (Lidl Plus itp.) a wiersze z synchronizacji banku to różne rzeczy:
  // paragon wygrywa z każdą kopią, bank tylko z wierszem z pliku bez identyfikatora.
  const receiptLinked = new Set<string>();
  const bankLinked = new Set<string>();
  for (const raw of receiptRes.data ?? []) {
    const row = raw as { transaction_id?: unknown; provider?: unknown };
    if (typeof row.transaction_id !== "string") continue;
    if (row.provider === ENABLE_BANKING_PROVIDER) bankLinked.add(row.transaction_id);
    else receiptLinked.add(row.transaction_id);
  }

  const { data: accounts } = await ctx.supabase
    .from("accounts")
    .select("id, name")
    .eq("family_id", ctx.family.id);
  const accountNames = new Map(
    (accounts ?? []).map((row) => [String(row.id), String(row.name)])
  );

  const pairs = findImportDuplicatePairs(
    (txRes.data ?? []) as unknown as DuplicateScanTx[],
    receiptLinked,
    { bankLinked }
  );

  return NextResponse.json({
    pairs: pairs.map((pair) => ({
      keep: pair.keep,
      drop: pair.drop,
      exact_date: pair.exactDate,
      account_name: accountNames.get(pair.keep.account_id) ?? null,
      keep_is_receipt: receiptLinked.has(pair.keep.id),
    })),
    scanned: (txRes.data ?? []).length,
  });
}
