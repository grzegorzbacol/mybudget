import { NextResponse } from "next/server";
import { logActivity } from "@/lib/activity-log";
import { getAuthContext } from "@/lib/api-helpers";
import { createSession, getEnableBankingConfig } from "@/lib/enable-banking";
import { loadBankIntegration, saveBankCredentials, type BankSyncClient } from "@/lib/enable-banking-sync";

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
  const current = ("integration" in loaded ? loaded.integration : null)?.credentials ?? {};
  if (!current.pending_state || current.pending_state !== state) {
    return redirectToSettings(request, "error", "Nieprawidłowy stan autoryzacji — zacznij od nowa");
  }

  try {
    const session = await createSession(config, code);

    // Stare mapowanie zachowujemy dla kont, które wróciły z tym samym uid.
    const returnedUids = new Set(session.accounts.map((account) => account.uid));
    const previousMap = current.account_map ?? {};
    const accountMap = Object.fromEntries(
      Object.entries(previousMap).filter(([uid]) => returnedUids.has(uid))
    );

    const saved = await saveBankCredentials(supabase, ctx.family.id, {
      aspsp_name: current.aspsp_name,
      aspsp_country: current.aspsp_country,
      session_id: session.sessionId,
      valid_until: session.validUntil ?? undefined,
      accounts: session.accounts,
      account_map: accountMap,
    });
    if (saved.error) {
      return redirectToSettings(request, "error", saved.error);
    }

    await logActivity(ctx.supabase, {
      familyId: ctx.family.id,
      userId: ctx.user.id,
      action: "connect",
      entityType: "integration",
      entityId: "enablebanking",
      summary: `Połączono bank przez Enable Banking${current.aspsp_name ? ` (${current.aspsp_name})` : ""}`,
      details: { aspsp_name: current.aspsp_name ?? null, accounts: session.accounts.length },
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
