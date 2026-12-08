import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/api-helpers";
import { getEnableBankingConfig } from "@/lib/enable-banking";
import {
  daysUntilExpiry,
  deleteBankIntegration,
  isSessionExpired,
  loadBankIntegration,
  saveBankCredentials,
  type BankSyncClient,
} from "@/lib/enable-banking-sync";

const saveSchema = z.object({
  /** uid konta Enable Banking → uuid konta MyBudget. */
  account_map: z.record(z.string().min(1), z.string().uuid("Wybierz konto")),
});

export async function GET() {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }
  const supabase = ctx.supabase as unknown as BankSyncClient;
  const loaded = await loadBankIntegration(supabase, ctx.family.id);
  if ("error" in loaded && loaded.error) {
    return NextResponse.json({ error: loaded.error }, { status: 500 });
  }
  const integration = "integration" in loaded ? loaded.integration : null;
  const credentials = integration?.credentials ?? {};
  return NextResponse.json({
    env_ready: Boolean(getEnableBankingConfig()),
    connected: Boolean(credentials.session_id),
    expired: isSessionExpired(credentials.valid_until),
    valid_until: credentials.valid_until ?? null,
    days_left: daysUntilExpiry(credentials.valid_until),
    aspsp_name: credentials.aspsp_name ?? null,
    accounts: credentials.accounts ?? [],
    account_map: credentials.account_map ?? {},
    last_sync_at: integration?.lastSyncAt ?? null,
  });
}

export async function POST(request: Request) {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Nieprawidłowe dane" }, { status: 400 });
  }
  const parsed = saveSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Nieprawidłowe dane" }, { status: 400 });
  }

  const supabase = ctx.supabase as unknown as BankSyncClient;
  const loaded = await loadBankIntegration(supabase, ctx.family.id);
  if ("error" in loaded && loaded.error) {
    return NextResponse.json({ error: loaded.error }, { status: 500 });
  }
  const integration = "integration" in loaded ? loaded.integration : null;
  if (!integration?.credentials.session_id) {
    return NextResponse.json({ error: "Najpierw połącz bank" }, { status: 400 });
  }

  // Każde mapowane konto MyBudget musi należeć do rodziny.
  const targetIds = Array.from(new Set(Object.values(parsed.data.account_map)));
  if (targetIds.length > 0) {
    const { data: rows } = await ctx.supabase
      .from("accounts")
      .select("id")
      .eq("family_id", ctx.family.id)
      .in("id", targetIds);
    const owned = new Set((Array.isArray(rows) ? rows : []).map((row) => String((row as { id: string }).id)));
    if (targetIds.some((id) => !owned.has(id))) {
      return NextResponse.json({ error: "Nie znaleziono konta" }, { status: 400 });
    }
  }

  // Mapować można tylko konta znane z sesji banku.
  const knownUids = new Set((integration.credentials.accounts ?? []).map((account) => account.uid));
  const accountMap = Object.fromEntries(
    Object.entries(parsed.data.account_map).filter(([uid]) => knownUids.has(uid))
  );

  const saved = await saveBankCredentials(supabase, ctx.family.id, {
    ...integration.credentials,
    account_map: accountMap,
  });
  if (saved.error) {
    return NextResponse.json({ error: saved.error }, { status: 500 });
  }
  return NextResponse.json({ ok: true, mapped: Object.keys(accountMap).length });
}

export async function DELETE() {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }
  const removed = await deleteBankIntegration(ctx.supabase as unknown as BankSyncClient, ctx.family.id);
  if (removed.error) {
    return NextResponse.json({ error: removed.error }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
