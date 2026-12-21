import { NextResponse } from "next/server";
import { logActivity } from "@/lib/activity-log";
import { getAuthContext } from "@/lib/api-helpers";
import { invalidateFamilyBudgetCache } from "@/lib/budget-read";
import { psuHeadersFromRequest } from "@/lib/enable-banking";
import { createAdminClient } from "@/lib/supabase/admin";
import { pairOwnTransfers, shouldRescanTransfers } from "@/lib/transfer-autopair";
import {
  hasConnectedBank,
  isBankSyncFresh,
  loadBankIntegration,
  syncAllBankIntegrations,
  syncBankTransactions,
  type BankSyncClient,
  type BankSyncResult,
} from "@/lib/enable-banking-sync";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

/**
 * Dwa tryby, jak /api/integrations/lidl/sync:
 * - cron: `Authorization: Bearer ${SETUP_SECRET}` — service role, wszystkie rodziny;
 * - sesja: zalogowany członek rodziny, opcjonalne body { staleHours } dla cichej synchronizacji.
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
  const supabase = ctx.supabase as unknown as BankSyncClient;

  const body = await readBody(request);
  const staleHours = readStaleHours(body);
  if (staleHours !== null) {
    const loaded = await loadBankIntegration(supabase, ctx.family.id);
    const integration = "integration" in loaded ? loaded.integration : null;
    if (!integration || !hasConnectedBank(integration.credentials)) {
      return NextResponse.json({ skipped: true, reason: "not_configured", imported: 0 });
    }
    if (isBankSyncFresh(integration.lastSyncAt, staleHours)) {
      // Bez pobierania z banku: reguły parowania i mapa kart mogły się zmienić
      // od ostatniego syncu (wdrożenie, wpisana końcówka) — tani skan rejestru,
      // najwyżej raz na kilka godzin na proces, zamiast czekać na kolejne pobranie.
      let transfersPaired = 0;
      if (shouldRescanTransfers(ctx.family.id)) {
        const pairing = await pairOwnTransfers(supabase, ctx.family.id);
        transfersPaired = pairing.paired;
        if (pairing.paired > 0) invalidateFamilyBudgetCache(ctx.family.id);
      }
      return NextResponse.json({ skipped: true, reason: "fresh", imported: 0, transfersPaired });
    }
  }

  const result = await syncBankTransactions({
    supabase,
    familyId: ctx.family.id,
    userId: ctx.user.id,
    // Użytkownik jest w aplikacji — pobranie nie zjada dziennego limitu „w tle”.
    psuHeaders: psuHeadersFromRequest(request.headers),
  });

  if ("error" in result) {
    return NextResponse.json({ error: result.error, code: result.code ?? null }, { status: result.status });
  }

  if (hasBankSyncChanges(result)) {
    await logActivity(ctx.supabase, {
      familyId: ctx.family.id,
      userId: ctx.user.id,
      action: "import",
      entityType: "import",
      summary: `Synchronizacja banku (Enable Banking): zaimportowano ${result.imported} transakcji${
        result.duplicates ? `, pominięto ${result.duplicates} duplikatów paragonów` : ""
      }${result.reassigned ? `, przeniesiono ${result.reassigned} paragonów na konto płatności` : ""}${
        result.flaggedCash ? `, ${result.flaggedCash} paragonów bez płatności w banku uznano za gotówkę` : ""
      }${pendingSummary(result)}${result.errors?.length ? `, błędów: ${result.errors.length}` : ""}`,
      details: {
        imported: result.imported,
        duplicates: result.duplicates ?? 0,
        reassigned: result.reassigned ?? 0,
        flaggedCash: result.flaggedCash ?? 0,
        pending: result.pending,
        confirmed: result.confirmed,
        reconciled: result.reconciled ?? 0,
        fileDuplicates: result.fileDuplicates ?? 0,
        released: result.released,
        transfersPaired: result.transfersPaired ?? 0,
        vatRouted: result.vatRouted ?? 0,
        balanceMismatches: result.balanceMismatches ?? 0,
        errors: result.errors ?? [],
      },
      source: "bank_sync",
    });
    invalidateFamilyBudgetCache(ctx.family.id);
  }
  return NextResponse.json(result);
}

/** Czy synchronizacja zmieniła dane budżetu (log aktywności + unieważnienie cache). */
function hasBankSyncChanges(result: BankSyncResult): boolean {
  return (
    result.imported > 0 ||
    result.reassigned > 0 ||
    result.flaggedCash > 0 ||
    result.pending > 0 ||
    result.confirmed > 0 ||
    result.reconciled > 0 ||
    result.fileDuplicates > 0 ||
    result.released > 0 ||
    result.transfersPaired > 0 ||
    result.vatRouted > 0
  );
}

function pendingSummary(result: BankSyncResult): string {
  return `${result.pending ? `, dodano ${result.pending} blokad` : ""}${
    result.confirmed ? `, zaksięgowano ${result.confirmed} blokad` : ""
  }${result.reconciled ? `, potwierdzono ${result.reconciled} ręcznych wpisów` : ""}${
    result.fileDuplicates ? `, potwierdzono ${result.fileDuplicates} wierszy z importu CSV/OFX` : ""
  }${result.released ? `, usunięto ${result.released} zwolnionych blokad` : ""}${
    result.transfersPaired ? `, sparowano ${result.transfersPaired} przelewów własnych` : ""
  }${result.vatRouted ? `, przeksięgowano ${result.vatRouted} przelewów VAT na Subkonto VAT` : ""}`;
}

async function readBody(request: Request): Promise<{ staleHours?: unknown }> {
  try {
    return (await request.json()) as { staleHours?: unknown };
  } catch {
    return {};
  }
}

function readStaleHours(body: { staleHours?: unknown }): number | null {
  const value = body?.staleHours;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Cron chodzi o stałych godzinach co 6 h, a bank liczy każde pobranie w tle
 * (limit 4 na dobę). Rodzinę zsynchronizowaną niedawno (np. ręcznie przez
 * użytkownika) pomijamy — próg poniżej 6 h, by kolejny slot nie odpadł przez
 * last_sync_at zapisany chwilę po poprzednim.
 */
const CRON_MIN_INTERVAL_HOURS = 3;

async function cronSync() {
  const admin = createAdminClient() as unknown as BankSyncClient;
  const outcome = await syncAllBankIntegrations({ supabase: admin, staleHours: CRON_MIN_INTERVAL_HOURS });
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
    if (hasBankSyncChanges(family.result)) {
      imported += family.result.imported;
      await logActivity(admin, {
        familyId: family.familyId,
        action: "import",
        entityType: "import",
        summary: `Automatyczna synchronizacja banku (cron): zaimportowano ${family.result.imported} transakcji${pendingSummary(family.result)}${
          family.result.errors.length ? `, błędów: ${family.result.errors.length}` : ""
        }`,
        details: {
          imported: family.result.imported,
          pending: family.result.pending,
          confirmed: family.result.confirmed,
          reconciled: family.result.reconciled ?? 0,
          released: family.result.released,
          transfersPaired: family.result.transfersPaired ?? 0,
          errors: family.result.errors,
        },
        source: "bank_sync",
      });
      invalidateFamilyBudgetCache(family.familyId);
    }
    errors += family.result.errors.length;
  }

  return NextResponse.json({
    ok: true,
    familiesSynced: outcome.families.length,
    skippedFresh: outcome.skippedFresh,
    imported,
    errors,
    families: outcome.families,
  });
}
