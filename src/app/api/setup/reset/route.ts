import { NextResponse } from "next/server";
import { logActivity } from "@/lib/activity-log";
import { getAuthContext } from "@/lib/api-helpers";
import { isMissingRelationError } from "@/lib/schema";

// Kolejność ma znaczenie: najpierw tabele zależne, na końcu transakcje.
// Usunięcie transakcji odpala trigger korygujący salda kont, dlatego
// po wszystkim jawnie zerujemy accounts.balance.
const TABLES_TO_CLEAR = [
  "imported_receipts",
  "transaction_category_splits",
  "expense_splits",
  "settlements",
  "scheduled_occurrences",
  "scheduled_transactions",
  "goals",
  "budget_allocations",
  "transactions",
] as const;

export async function POST() {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }

  if (ctx.role !== "owner" && ctx.role !== "admin") {
    return NextResponse.json(
      { error: "Tylko właściciel lub admin może wyzerować dane." },
      { status: 403 }
    );
  }

  for (const table of TABLES_TO_CLEAR) {
    const { error } = await ctx.supabase.from(table).delete().eq("family_id", ctx.family.id);
    if (error && !isMissingRelationError(error.message)) {
      return NextResponse.json(
        { error: `Nie udało się wyczyścić ${table}: ${error.message}` },
        { status: 500 }
      );
    }
  }

  const { error: balanceError } = await ctx.supabase
    .from("accounts")
    .update({ balance: 0 })
    .eq("family_id", ctx.family.id);
  if (balanceError) {
    return NextResponse.json(
      { error: `Nie udało się wyzerować sald kont: ${balanceError.message}` },
      { status: 500 }
    );
  }

  await logActivity(ctx.supabase, {
    familyId: ctx.family.id,
    userId: ctx.user.id,
    action: "reset",
    entityType: "family",
    entityId: ctx.family.id,
    summary: "Wyzerowano dane budżetu (transakcje, przydziały, cele, rozliczenia; salda kont = 0)",
    details: { tables: TABLES_TO_CLEAR },
  });

  return NextResponse.json({ ok: true });
}
