import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/api-helpers";
import { fetchSessionAccounts, getEnableBankingConfig } from "@/lib/enable-banking";
import {
  daysUntilExpiry,
  deleteBankIntegration,
  findConnection,
  isMappableAccount,
  isSessionExpired,
  loadBankIntegration,
  saveBankCredentials,
  type BankSyncClient,
} from "@/lib/enable-banking-sync";

export const dynamic = "force-dynamic";

const saveSchema = z.union([
  z.object({
    connection_id: z.string().min(1),
    /** uid konta Enable Banking → uuid konta MyBudget. */
    account_map: z.record(z.string().min(1), z.string().uuid("Wybierz konto")),
  }),
  /** Dociągnięcie listy kont bez ponownej autoryzacji (bank nie oddał ich przy łączeniu). */
  z.object({
    connection_id: z.string().min(1),
    refresh_accounts: z.literal(true),
  }),
]);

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
  const credentials = integration?.credentials ?? { connections: [] };
  return NextResponse.json({
    env_ready: Boolean(getEnableBankingConfig()),
    connections: credentials.connections.map((connection) => ({
      id: connection.id,
      aspsp_name: connection.aspsp_name,
      aspsp_country: connection.aspsp_country,
      connected: Boolean(connection.session_id),
      expired: isSessionExpired(connection.valid_until),
      valid_until: connection.valid_until ?? null,
      days_left: daysUntilExpiry(connection.valid_until),
      accounts: connection.accounts ?? [],
      account_map: connection.account_map ?? {},
    })),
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
  const credentials = integration?.credentials ?? { connections: [] };
  const connection = findConnection(credentials, parsed.data.connection_id);
  if (!connection?.session_id) {
    return NextResponse.json({ error: "Najpierw połącz bank" }, { status: 400 });
  }

  // Dociągnięcie kont z istniejącej sesji (GET /sessions + szczegóły kont).
  if ("refresh_accounts" in parsed.data) {
    const config = getEnableBankingConfig();
    if (!config) {
      return NextResponse.json({ error: "Brak konfiguracji Enable Banking na serwerze" }, { status: 501 });
    }
    let accounts;
    try {
      accounts = await fetchSessionAccounts(config, connection.session_id);
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "Enable Banking: błąd pobierania kont" },
        { status: 502 }
      );
    }
    const returnedUids = new Set(accounts.map((account) => account.uid));
    const keptMap = Object.fromEntries(
      Object.entries(connection.account_map ?? {}).filter(([uid]) => returnedUids.has(uid))
    );
    const saved = await saveBankCredentials(supabase, ctx.family.id, {
      ...credentials,
      connections: credentials.connections.map((row) =>
        row.id === connection.id ? { ...row, accounts, account_map: keptMap } : row
      ),
    });
    if (saved.error) {
      return NextResponse.json({ error: saved.error }, { status: 500 });
    }
    return NextResponse.json({ ok: true, accounts: accounts.length });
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

  // Mapować można tylko konta znane z sesji banku i w walucie budżetu (PLN).
  const mappable = new Set(
    (connection.accounts ?? []).filter(isMappableAccount).map((account) => account.uid)
  );
  const accountMap = Object.fromEntries(
    Object.entries(parsed.data.account_map).filter(([uid]) => mappable.has(uid))
  );

  const saved = await saveBankCredentials(supabase, ctx.family.id, {
    ...credentials,
    connections: credentials.connections.map((row) =>
      row.id === connection.id ? { ...row, account_map: accountMap } : row
    ),
  });
  if (saved.error) {
    return NextResponse.json({ error: saved.error }, { status: 500 });
  }
  return NextResponse.json({ ok: true, mapped: Object.keys(accountMap).length });
}

export async function DELETE(request: Request) {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }
  const supabase = ctx.supabase as unknown as BankSyncClient;
  const connectionId = new URL(request.url).searchParams.get("connection_id");

  // Bez connection_id: usuń całą integrację (wszystkie banki).
  if (!connectionId) {
    const removed = await deleteBankIntegration(supabase, ctx.family.id);
    if (removed.error) {
      return NextResponse.json({ error: removed.error }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  }

  const loaded = await loadBankIntegration(supabase, ctx.family.id);
  if ("error" in loaded && loaded.error) {
    return NextResponse.json({ error: loaded.error }, { status: 500 });
  }
  const credentials = ("integration" in loaded ? loaded.integration : null)?.credentials ?? { connections: [] };
  const remaining = credentials.connections.filter((connection) => connection.id !== connectionId);

  if (remaining.length === 0 && !credentials.pending) {
    const removed = await deleteBankIntegration(supabase, ctx.family.id);
    if (removed.error) {
      return NextResponse.json({ error: removed.error }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  }

  const saved = await saveBankCredentials(supabase, ctx.family.id, {
    ...credentials,
    connections: remaining,
    // Oczekująca autoryzacja odnowienia usuwanego połączenia traci sens.
    pending: credentials.pending?.connection_id === connectionId ? undefined : credentials.pending,
  });
  if (saved.error) {
    return NextResponse.json({ error: saved.error }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
