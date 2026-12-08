import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/api-helpers";
import { isMissingRelationError } from "@/lib/schema";

export const dynamic = "force-dynamic";

const MAX_LIMIT = 300;

/** Dziennik aktywności rodziny, najnowsze pierwsze. ?limit=…&before=<ISO> do stronicowania. */
export async function GET(request: Request) {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }

  const url = new URL(request.url);
  const rawLimit = Number(url.searchParams.get("limit") ?? 100);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), MAX_LIMIT) : 100;
  const before = url.searchParams.get("before");

  let query = ctx.supabase
    .from("activity_log")
    .select("id, user_id, action, entity_type, entity_id, summary, details, source, created_at")
    .eq("family_id", ctx.family.id)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (before) {
    query = query.lt("created_at", before);
  }

  const { data, error } = await query;
  if (error) {
    if (isMissingRelationError(error.message)) {
      // Tabela jeszcze nie dociągnięta przez ensure-schema — pusta historia zamiast błędu.
      void import("@/lib/ensure-schema").then(({ applyEnsureSchema }) => void applyEnsureSchema());
      return NextResponse.json({ entries: [], users: {} });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const entries = data ?? [];
  const userIds = Array.from(new Set(entries.map((e) => e.user_id).filter(Boolean))) as string[];
  let users: Record<string, string> = {};
  if (userIds.length) {
    const { data: profiles } = await ctx.supabase
      .from("profiles")
      .select("id, display_name")
      .in("id", userIds);
    users = Object.fromEntries(
      (profiles ?? []).map((p) => [p.id, p.display_name ?? "Użytkownik"])
    );
  }

  return NextResponse.json({ entries, users });
}
