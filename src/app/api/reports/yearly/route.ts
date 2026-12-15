import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/api-helpers";
import { isMissingRelationError, isSchemaLagError } from "@/lib/schema";
import { buildYearlyReport } from "@/lib/yearly-report";
import type { Account, BudgetCategory, LedgerTransaction } from "@/lib/types";

export const dynamic = "force-dynamic";

const TX_SELECT = "id, account_id, category_id, amount, date, payee, memo, transfer_account_id, transfer_id";

/** Cały rok w jednym zapytaniu: przychody, wydatki, struktura, zestawienie miesięczne. */
export async function GET(request: Request) {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }

  const { searchParams } = new URL(request.url);
  const year = parseInt(searchParams.get("year") ?? String(new Date().getFullYear()), 10);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    return NextResponse.json({ error: "Nieprawidłowy rok" }, { status: 400 });
  }
  const start = `${year}-01-01`;
  const end = `${year + 1}-01-01`;

  const [categoriesRes, accountsRes, transactionsRes, allocationsRes, splitsRes] = await Promise.all([
    ctx.supabase.from("budget_categories").select("*").eq("family_id", ctx.family.id),
    ctx.supabase.from("accounts").select("id, on_budget, type, balance, name").eq("family_id", ctx.family.id),
    ctx.supabase.from("transactions").select(TX_SELECT).eq("family_id", ctx.family.id).gte("date", start).lt("date", end),
    ctx.supabase.from("budget_allocations").select("month, allocated").eq("family_id", ctx.family.id).eq("year", year),
    ctx.supabase
      .from("transaction_category_splits")
      .select("transaction_id, category_id, amount")
      .eq("family_id", ctx.family.id),
  ]);

  let accounts = (accountsRes.data ?? []) as Account[];
  if (accountsRes.error && isSchemaLagError(accountsRes.error.message)) {
    const fallback = await ctx.supabase.from("accounts").select("id, type, balance, name").eq("family_id", ctx.family.id);
    accounts = (fallback.data ?? []) as Account[];
  }
  let transactions = (transactionsRes.data ?? []) as LedgerTransaction[];
  if (transactionsRes.error && isSchemaLagError(transactionsRes.error.message)) {
    const fallback = await ctx.supabase
      .from("transactions")
      .select("id, account_id, category_id, amount, date, payee, memo")
      .eq("family_id", ctx.family.id)
      .gte("date", start)
      .lt("date", end);
    transactions = (fallback.data ?? []) as LedgerTransaction[];
  }
  const splitLines =
    splitsRes.error && (isSchemaLagError(splitsRes.error.message) || isMissingRelationError(splitsRes.error.message))
      ? []
      : ((splitsRes.data ?? []) as Array<{ transaction_id: string; category_id: string; amount: number }>);

  const report = buildYearlyReport({
    year,
    categories: (categoriesRes.data ?? []) as BudgetCategory[],
    accounts,
    transactions,
    splitLines,
    allocations: (allocationsRes.data ?? []) as Array<{ month: number; allocated: number }>,
  });
  const res = NextResponse.json(report);
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}
