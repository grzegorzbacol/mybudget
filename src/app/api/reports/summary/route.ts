import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/api-helpers";
import { todayIso } from "@/lib/format";
import { buildMonthSummary } from "@/lib/month-summary";
import { addMonths, isPlausibleBudgetYearMonth, monthRange } from "@/lib/money";
import { isMissingRelationError, isSchemaLagError } from "@/lib/schema";
import type { Account, BudgetCategory, LedgerTransaction } from "@/lib/types";

export const dynamic = "force-dynamic";

const TX_SELECT = "id, account_id, category_id, amount, date, payee, memo, transfer_account_id, transfer_id";

/** Podsumowanie miesiąca: bieżący i poprzedni miesiąc w jednym zapytaniu, reszta liczona w buildMonthSummary. */
export async function GET(request: Request) {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }

  const { searchParams } = new URL(request.url);
  const now = new Date();
  const year = parseInt(searchParams.get("year") ?? String(now.getFullYear()), 10);
  const month = parseInt(searchParams.get("month") ?? String(now.getMonth() + 1), 10);
  if (!isPlausibleBudgetYearMonth(year, month)) {
    return NextResponse.json({ error: "Nieprawidłowy miesiąc" }, { status: 400 });
  }

  const previous = addMonths(year, month, -1);
  const start = monthRange(previous.year, previous.month).start;
  const end = monthRange(year, month).end;

  const [categoriesRes, accountsRes, transactionsRes, allocationsRes, prevAllocationsRes, splitsRes] = await Promise.all([
    ctx.supabase.from("budget_categories").select("*").eq("family_id", ctx.family.id),
    ctx.supabase.from("accounts").select("id, on_budget, type, balance, name").eq("family_id", ctx.family.id),
    ctx.supabase.from("transactions").select(TX_SELECT).eq("family_id", ctx.family.id).gte("date", start).lt("date", end),
    ctx.supabase
      .from("budget_allocations")
      .select("year, month, category_id, allocated")
      .eq("family_id", ctx.family.id)
      .eq("year", year)
      .eq("month", month),
    ctx.supabase
      .from("budget_allocations")
      .select("year, month, category_id, allocated")
      .eq("family_id", ctx.family.id)
      .eq("year", previous.year)
      .eq("month", previous.month),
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
  } else if (transactionsRes.error) {
    return NextResponse.json({ error: transactionsRes.error.message }, { status: 500 });
  }
  const splitLines =
    splitsRes.error && (isSchemaLagError(splitsRes.error.message) || isMissingRelationError(splitsRes.error.message))
      ? []
      : ((splitsRes.data ?? []) as Array<{ transaction_id: string; category_id: string; amount: number }>);

  const summary = buildMonthSummary({
    year,
    month,
    categories: (categoriesRes.data ?? []) as BudgetCategory[],
    accounts,
    transactions,
    splitLines,
    allocations: [...(allocationsRes.data ?? []), ...(prevAllocationsRes.data ?? [])] as Array<{
      year: number;
      month: number;
      category_id: string;
      allocated: number;
    }>,
    today: todayIso(),
  });

  const res = NextResponse.json(summary);
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}
