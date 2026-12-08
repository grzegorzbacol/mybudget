import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext, resetAuthMembershipCache } from "@/lib/api-helpers";

const patchSchema = z.object({
  start_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Data w formacie RRRR-MM-DD")
    .nullable(),
});

export async function PATCH(request: Request) {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }

  if (ctx.role !== "owner" && ctx.role !== "admin") {
    return NextResponse.json(
      { error: "Tylko właściciel lub admin może zmieniać ustawienia rodziny." },
      { status: 403 }
    );
  }

  const body = await request.json();
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const { error } = await ctx.supabase
    .from("families")
    .update({ start_date: parsed.data.start_date })
    .eq("id", ctx.family.id);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  resetAuthMembershipCache();
  return NextResponse.json({ ok: true, start_date: parsed.data.start_date });
}
