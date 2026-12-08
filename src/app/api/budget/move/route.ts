import { NextResponse } from "next/server";
import { logActivity, plnAmount } from "@/lib/activity-log";
import { getAuthContext, getOrCreateAllocation } from "@/lib/api-helpers";
import { invalidateFamilyBudgetCache } from "@/lib/budget-read";
import { moveMoneySchema } from "@/lib/validators";
import { money } from "@/lib/money";

export async function POST(request: Request) {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }

  const body = await request.json();
  const parsed = moveMoneySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const { from_category_id, to_category_id, amount, year, month } = parsed.data;
  if (from_category_id === to_category_id) {
    return NextResponse.json({ error: "Wybierz inną kategorię docelową" }, { status: 400 });
  }

  let from;
  let to;
  try {
    [from, to] = await Promise.all([
      getOrCreateAllocation(ctx.supabase, ctx.family.id, from_category_id, year, month),
      getOrCreateAllocation(ctx.supabase, ctx.family.id, to_category_id, year, month),
    ]);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Błąd przenoszenia";
    return NextResponse.json({ error: message }, { status: 500 });
  }

  const value = money(amount);

  const { error: fromError } = await ctx.supabase
    .from("budget_allocations")
    .update({ moved: money(Number(from.moved ?? 0) - value) })
    .eq("id", from.id);
  if (fromError) {
    return NextResponse.json({ error: fromError.message }, { status: 500 });
  }

  const { error: toError } = await ctx.supabase
    .from("budget_allocations")
    .update({ moved: money(Number(to.moved ?? 0) + value) })
    .eq("id", to.id);
  if (toError) {
    return NextResponse.json({ error: toError.message }, { status: 500 });
  }

  const { data: pair } = await ctx.supabase
    .from("budget_categories")
    .select("id, name")
    .eq("family_id", ctx.family.id)
    .in("id", [from_category_id, to_category_id]);
  const nameOf = (id: string) => pair?.find((c) => c.id === id)?.name ?? "?";
  await logActivity(ctx.supabase, {
    familyId: ctx.family.id,
    userId: ctx.user.id,
    action: "move",
    entityType: "allocation",
    summary: `Przeniesiono ${plnAmount(value)} z koperty „${nameOf(from_category_id)}” do „${nameOf(to_category_id)}” (${month}/${year})`,
    details: { from_category_id, to_category_id, amount: value, year, month },
  });

  invalidateFamilyBudgetCache(ctx.family.id);
  return NextResponse.json({ ok: true });
}
