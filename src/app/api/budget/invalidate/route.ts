import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/api-helpers";
import { invalidateFamilyBudgetCache } from "@/lib/budget-read";

/**
 * Klient czasem pisze do transactions bezpośrednio przez Supabase (masowa
 * kategoryzacja). Serwerowy cache budżetu (TTL 8 s) nie widzi tych zapisów —
 * ten endpoint pozwala go unieważnić, żeby /api/budget nie serwował starych kopert.
 */
export async function POST() {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }
  invalidateFamilyBudgetCache(ctx.family.id);
  return NextResponse.json({ ok: true });
}
