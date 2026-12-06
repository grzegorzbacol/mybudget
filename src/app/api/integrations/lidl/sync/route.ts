import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/api-helpers";
import { invalidateFamilyBudgetCache } from "@/lib/budget-read";
import { syncLidlReceipts, type LidlSyncClient } from "@/lib/lidl-sync";

export const maxDuration = 60;

export async function POST() {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }

  const result = await syncLidlReceipts({
    supabase: ctx.supabase as unknown as LidlSyncClient,
    familyId: ctx.family.id,
    userId: ctx.user.id,
  });

  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  if (result.imported > 0) {
    invalidateFamilyBudgetCache(ctx.family.id);
  }
  return NextResponse.json(result);
}
