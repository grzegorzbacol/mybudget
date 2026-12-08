import { NextResponse } from "next/server";
import { logActivity } from "@/lib/activity-log";
import { getAuthContext } from "@/lib/api-helpers";
import { createSession, fetchSessionAccounts, getEnableBankingConfig } from "@/lib/enable-banking";
import {
  loadBankIntegration,
  newConnectionId,
  saveBankCredentials,
  type BankConnection,
  type BankSyncClient,
} from "@/lib/enable-banking-sync";

export const dynamic = "force-dynamic";

function redirectToSettings(request: Request, status: "connected" | "error", detail?: string) {
  const base = process.env.NEXT_PUBLIC_APP_URL?.trim() || new URL(request.url).origin;
  const url = new URL("/settings", base);
  url.searchParams.set("bank", status);
  if (detail) url.searchParams.set("bank_error", detail.slice(0, 180));
  return NextResponse.redirect(url);
}

/**
 * Powrót z banku po SCA: ?code=…&state=… (albo ?error=…).
 * Użytkownik wraca we własnej przeglądarce, więc sesja MyBudget jest dostępna.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const errorParam = params.get("error");
  if (errorParam) {
    return redirectToSettings(request, "error", params.get("error_description") ?? errorParam);
  }
  const code = params.get("code");
  const state = params.get("state");
  if (!code || !state) {
    return redirectToSettings(request, "error", "Brak kodu autoryzacji");
  }

  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return redirectToSettings(request, "error", "Zaloguj się i spróbuj ponownie");
  }
  const config = getEnableBankingConfig();
  if (!config) {
    return redirectToSettings(request, "error", "Brak konfiguracji Enable Banking na serwerze");
  }

  const supabase = ctx.supabase as unknown as BankSyncClient;
  const loaded = await loadBankIntegration(supabase, ctx.family.id);
  if ("error" in loaded && loaded.error) {
    return redirectToSettings(request, "error", loaded.error);
  }
  const current = ("integration" in loaded ? loaded.integration : null)?.credentials ?? { connections: [] };
  const pending = current.pending;
  if (!pending || pending.state !== state) {
    return redirectToSettings(request, "error", "Nieprawidłowy stan autoryzacji — zacznij od nowa");
  }

  try {
    const session = await createSession(config, code);

    // Część banków (np. Revolut) nie oddaje kont w POST /sessions — dociągamy
    // je z GET /sessions + szczegółów kont; porażka nie blokuje połączenia
    // (w ustawieniach jest „Pobierz konta ponownie").
    let sessionAccounts = session.accounts;
    if (sessionAccounts.length === 0) {
      try {
        sessionAccounts = await fetchSessionAccounts(config, session.sessionId);
      } catch {
        sessionAccounts = [];
      }
    }

    // Cel: połączenie wskazane przy odnowieniu, w drugiej kolejności ten sam
    // bank (ponowne „dodanie" mBanku nie dubluje wpisu), inaczej nowe.
    const target =
      (pending.connection_id
        ? current.connections.find((connection) => connection.id === pending.connection_id)
        : undefined) ??
      current.connections.find(
        (connection) =>
          (connection.aspsp_name ?? "").toLowerCase() === pending.aspsp_name.toLowerCase() &&
          (connection.aspsp_country ?? "").toUpperCase() === pending.aspsp_country.toUpperCase()
      );

    // Stare mapowanie zachowujemy dla kont, które wróciły z tym samym uid.
    const returnedUids = new Set(sessionAccounts.map((account) => account.uid));
    const previousMap = target?.account_map ?? {};
    const accountMap = Object.fromEntries(
      Object.entries(previousMap).filter(([uid]) => returnedUids.has(uid))
    );

    const updated: BankConnection = {
      id: target?.id ?? newConnectionId(),
      aspsp_name: pending.aspsp_name,
      aspsp_country: pending.aspsp_country,
      session_id: session.sessionId,
      valid_until: session.validUntil ?? undefined,
      accounts: sessionAccounts,
      account_map: accountMap,
    };
    const connections = target
      ? current.connections.map((connection) => (connection.id === target.id ? updated : connection))
      : [...current.connections, updated];

    const saved = await saveBankCredentials(supabase, ctx.family.id, { connections, pending: undefined });
    if (saved.error) {
      return redirectToSettings(request, "error", saved.error);
    }

    await logActivity(ctx.supabase, {
      familyId: ctx.family.id,
      userId: ctx.user.id,
      action: "connect",
      entityType: "integration",
      entityId: "enablebanking",
      summary: `Połączono bank przez Enable Banking (${pending.aspsp_name})`,
      details: { aspsp_name: pending.aspsp_name, accounts: sessionAccounts.length },
    });

    return redirectToSettings(request, "connected");
  } catch (error) {
    return redirectToSettings(
      request,
      "error",
      error instanceof Error ? error.message : "Nie udało się utworzyć sesji"
    );
  }
}
