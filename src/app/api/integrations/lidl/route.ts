import { NextResponse } from "next/server";
import { z } from "zod";
import { logActivity } from "@/lib/activity-log";
import { getAuthContext } from "@/lib/api-helpers";
import { deleteLidlIntegration, loadLidlIntegration, saveLidlIntegration, type LidlSyncClient } from "@/lib/lidl-sync";

export const dynamic = "force-dynamic";

const saveSchema = z.object({
  refresh_token: z.string().min(10, "Wklej refresh token z Lidl Plus"),
  account_id: z.string().uuid("Wybierz konto"),
  country: z.string().length(2).optional(),
  language: z.string().min(2).max(5).optional(),
});

export async function GET() {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }
  const loaded = await loadLidlIntegration(ctx.supabase as unknown as LidlSyncClient, ctx.family.id);
  if ("error" in loaded && loaded.error) {
    return NextResponse.json({ error: loaded.error }, { status: 500 });
  }
  const integration = "integration" in loaded ? loaded.integration : null;
  return NextResponse.json({
    configured: Boolean(integration?.credentials),
    account_id: integration?.accountId ?? null,
    country: integration?.credentials?.country ?? null,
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

  // Konto musi należeć do rodziny.
  const { data: account } = await ctx.supabase
    .from("accounts")
    .select("id")
    .eq("family_id", ctx.family.id)
    .eq("id", parsed.data.account_id)
    .maybeSingle();
  if (!account) {
    return NextResponse.json({ error: "Nie znaleziono konta" }, { status: 400 });
  }

  const saved = await saveLidlIntegration(ctx.supabase as unknown as LidlSyncClient, ctx.family.id, {
    refreshToken: parsed.data.refresh_token,
    accountId: parsed.data.account_id,
    country: parsed.data.country,
    language: parsed.data.language,
  });
  if (saved.error) {
    return NextResponse.json({ error: saved.error }, { status: 500 });
  }

  await logActivity(ctx.supabase, {
    familyId: ctx.family.id,
    userId: ctx.user.id,
    action: "connect",
    entityType: "integration",
    entityId: "lidl",
    summary: "Połączono integrację Lidl Plus (e-paragony)",
    details: { account_id: parsed.data.account_id },
  });

  return NextResponse.json({ ok: true });
}

export async function DELETE() {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }
  const removed = await deleteLidlIntegration(ctx.supabase as unknown as LidlSyncClient, ctx.family.id);
  if (removed.error) {
    return NextResponse.json({ error: removed.error }, { status: 500 });
  }

  await logActivity(ctx.supabase, {
    familyId: ctx.family.id,
    userId: ctx.user.id,
    action: "disconnect",
    entityType: "integration",
    entityId: "lidl",
    summary: "Odłączono integrację Lidl Plus",
  });

  return NextResponse.json({ ok: true });
}
