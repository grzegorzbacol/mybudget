import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/api-helpers";
import {
  consentValidUntil,
  getEnableBankingConfig,
  listAspsps,
  newAuthState,
  startAuthorization,
} from "@/lib/enable-banking";
import {
  findConnection,
  loadBankIntegration,
  saveBankCredentials,
  type BankSyncClient,
} from "@/lib/enable-banking-sync";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  aspsp_name: z.string().min(1).max(120).optional(),
  aspsp_country: z.string().length(2).optional(),
  /** Odnowienie zgody istniejącego połączenia. */
  connection_id: z.string().min(1).optional(),
});

// Next.js pozwala eksportować z route.ts tylko handlery — stałe zostają lokalne.
const DEFAULT_ASPSP = { name: "mBank", country: "PL" } as const;

/** Adres powrotu z banku — musi być na liście redirect_urls aplikacji w Enable Banking. */
function callbackUrl(request: Request): string {
  const base = process.env.NEXT_PUBLIC_APP_URL?.trim() || new URL(request.url).origin;
  return `${base.replace(/\/+$/, "")}/api/integrations/enablebanking/callback`;
}

/** GET: lista banków w danym kraju (?country=PL) do wyboru w ustawieniach. */
export async function GET(request: Request) {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }
  const config = getEnableBankingConfig();
  if (!config) {
    return NextResponse.json({ error: "Brak konfiguracji Enable Banking na serwerze" }, { status: 501 });
  }
  const country = new URL(request.url).searchParams.get("country")?.toUpperCase() ?? "PL";
  try {
    const aspsps = await listAspsps(config, country);
    return NextResponse.json({ aspsps });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Enable Banking: błąd pobierania listy banków" },
      { status: 502 }
    );
  }
}

/** POST: start autoryzacji — zwraca URL banku, na który frontend przekierowuje. */
export async function POST(request: Request) {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }
  const config = getEnableBankingConfig();
  if (!config) {
    return NextResponse.json(
      { error: "Brak konfiguracji Enable Banking na serwerze (ENABLE_BANKING_APP_ID / ENABLE_BANKING_PRIVATE_KEY)" },
      { status: 501 }
    );
  }

  let body: unknown = {};
  try {
    body = await request.json();
  } catch {
    /* puste body = domyślny mBank */
  }
  const parsed = bodySchema.safeParse(body ?? {});
  if (!parsed.success) {
    return NextResponse.json({ error: "Nieprawidłowe dane" }, { status: 400 });
  }

  const supabase = ctx.supabase as unknown as BankSyncClient;
  const loaded = await loadBankIntegration(supabase, ctx.family.id);
  if ("error" in loaded && loaded.error) {
    return NextResponse.json({ error: loaded.error }, { status: 500 });
  }
  const current = ("integration" in loaded ? loaded.integration : null)?.credentials ?? { connections: [] };

  // Odnowienie: bank bierzemy z istniejącego połączenia, nie z body.
  const renewal = parsed.data.connection_id ? findConnection(current, parsed.data.connection_id) : null;
  if (parsed.data.connection_id && !renewal) {
    return NextResponse.json({ error: "Nie znaleziono połączenia z bankiem" }, { status: 400 });
  }
  const aspspName = renewal?.aspsp_name ?? parsed.data.aspsp_name ?? DEFAULT_ASPSP.name;
  const aspspCountry = (renewal?.aspsp_country ?? parsed.data.aspsp_country ?? DEFAULT_ASPSP.country).toUpperCase();

  try {
    // maximum_consent_validity banku ogranicza, o jak długą zgodę wolno prosić.
    const aspsps = await listAspsps(config, aspspCountry);
    const aspsp = aspsps.find((row) => row.name.toLowerCase() === aspspName.toLowerCase());
    if (!aspsp) {
      return NextResponse.json(
        { error: `Bank „${aspspName}" (${aspspCountry}) nie jest dostępny w Enable Banking` },
        { status: 400 }
      );
    }

    const state = newAuthState();
    const validUntil = consentValidUntil(aspsp.maximumConsentValidity);
    const auth = await startAuthorization(config, {
      aspspName: aspsp.name,
      aspspCountry: aspsp.country,
      redirectUrl: callbackUrl(request),
      state,
      validUntil,
    });

    const saved = await saveBankCredentials(supabase, ctx.family.id, {
      ...current,
      pending: {
        state,
        aspsp_name: aspsp.name,
        aspsp_country: aspsp.country,
        connection_id: renewal?.id,
        started_at: new Date().toISOString(),
      },
    });
    if (saved.error) {
      return NextResponse.json({ error: saved.error }, { status: 500 });
    }
    return NextResponse.json({ url: auth.url });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Enable Banking: błąd startu autoryzacji" },
      { status: 502 }
    );
  }
}
