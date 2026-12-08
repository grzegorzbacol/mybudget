import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/api-helpers";
import { invalidateFamilyBudgetCache } from "@/lib/budget-read";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  isLidlSyncFresh,
  loadLidlIntegration,
  recategorizeLidlReceipts,
  syncAllLidlIntegrations,
  syncLidlReceipts,
  type LidlSyncClient,
} from "@/lib/lidl-sync";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

/**
 * Dwa tryby:
 * - cron: `Authorization: Bearer ${SETUP_SECRET}` — service role, wszystkie rodziny
 *   z wierszem w family_integrations (wzorzec z /api/setup/migrate);
 * - sesja: zalogowany członek rodziny, opcjonalne body { staleHours } dla cichej
 *   synchronizacji (pomija, gdy last_sync_at świeższy niż staleHours).
 */
export async function POST(request: Request) {
  const secret = process.env.SETUP_SECRET;
  const auth = request.headers.get("authorization");
  if (secret && auth === `Bearer ${secret}`) {
    return cronSync();
  }

  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }
  const supabase = ctx.supabase as unknown as LidlSyncClient;

  const body = await readBody(request);

  // Wsteczna kategoryzacja już zaimportowanych paragonów (przycisk w Ustawieniach).
  if (body.recategorize === true) {
    const outcome = await recategorizeLidlReceipts({ supabase, familyId: ctx.family.id });
    if ("error" in outcome) {
      return NextResponse.json({ error: outcome.error }, { status: outcome.status });
    }
    if (outcome.updated > 0) {
      invalidateFamilyBudgetCache(ctx.family.id);
    }
    return NextResponse.json(outcome);
  }

  const staleHours = readStaleHours(body);
  if (staleHours !== null) {
    const loaded = await loadLidlIntegration(supabase, ctx.family.id);
    const integration = "integration" in loaded ? loaded.integration : null;
    if (!integration?.credentials || !integration.accountId) {
      return NextResponse.json({ skipped: true, reason: "not_configured", imported: 0 });
    }
    if (isLidlSyncFresh(integration.lastSyncAt, staleHours)) {
      return NextResponse.json({ skipped: true, reason: "fresh", imported: 0 });
    }
  }

  const result = await syncLidlReceipts({
    supabase,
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

async function readBody(request: Request): Promise<{ staleHours?: unknown; recategorize?: unknown }> {
  try {
    return (await request.json()) as { staleHours?: unknown; recategorize?: unknown };
  } catch {
    return {};
  }
}

function readStaleHours(body: { staleHours?: unknown }): number | null {
  const value = body?.staleHours;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

async function cronSync() {
  const admin = createAdminClient() as unknown as LidlSyncClient;
  const outcome = await syncAllLidlIntegrations({ supabase: admin });
  if ("error" in outcome) {
    return NextResponse.json({ error: outcome.error }, { status: 500 });
  }

  let imported = 0;
  let errors = 0;
  for (const family of outcome.families) {
    if ("error" in family.result) {
      errors += 1;
      continue;
    }
    if (family.result.imported > 0) {
      imported += family.result.imported;
      invalidateFamilyBudgetCache(family.familyId);
    }
    errors += family.result.errors.length;
  }

  return NextResponse.json({
    ok: true,
    familiesSynced: outcome.families.length,
    imported,
    errors,
    families: outcome.families,
  });
}
