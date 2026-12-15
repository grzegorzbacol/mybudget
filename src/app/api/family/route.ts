import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext, resetAuthMembershipCache } from "@/lib/api-helpers";
import { invalidateFamilyBudgetCache } from "@/lib/budget-read";
import { applyEnsureSchema } from "@/lib/ensure-schema";
import { isSchemaLagError } from "@/lib/schema";
import { pairOwnTransfers } from "@/lib/transfer-autopair";

const patchSchema = z
  .object({
    start_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Data w formacie RRRR-MM-DD")
      .nullable()
      .optional(),
    /** Domyślne konto zasileń kartą; null = heurystyka. */
    card_topup_account_id: z.string().uuid().nullable().optional(),
  })
  .refine((value) => value.start_date !== undefined || value.card_topup_account_id !== undefined, {
    message: "Brak zmian",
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

  const patch: Record<string, unknown> = {};
  if (parsed.data.start_date !== undefined) patch.start_date = parsed.data.start_date;
  if (parsed.data.card_topup_account_id !== undefined) {
    if (parsed.data.card_topup_account_id) {
      const { data: account } = await ctx.supabase
        .from("accounts")
        .select("id")
        .eq("id", parsed.data.card_topup_account_id)
        .eq("family_id", ctx.family.id)
        .maybeSingle();
      if (!account) return NextResponse.json({ error: "Nie znaleziono konta" }, { status: 400 });
    }
    patch.card_topup_account_id = parsed.data.card_topup_account_id;
  }

  const update = async () => ctx.supabase.from("families").update(patch).eq("id", ctx.family.id);
  let { error } = await update();

  // Kolumna mogła nie dojechać z migracją (boot pominął 018/024) — dołóż ją
  // mechanizmem ensure-schema i spróbuj raz jeszcze.
  if (error && isSchemaLagError(error.message)) {
    await applyEnsureSchema(process.env, { force: true });
    ({ error } = await update());
  }

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  resetAuthMembershipCache();

  // Nowe domyślne konto zasileń od razu działa na stare wiersze: zasilenia kartą
  // z całego rejestru stają się transferami bez czekania na synchronizację banku.
  let pairing: Awaited<ReturnType<typeof pairOwnTransfers>> | null = null;
  if (parsed.data.card_topup_account_id !== undefined) {
    pairing = await pairOwnTransfers(ctx.supabase as unknown as Parameters<typeof pairOwnTransfers>[0], ctx.family.id, {
      defaultTopUpAccount: parsed.data.card_topup_account_id,
    });
    if (pairing.paired > 0) invalidateFamilyBudgetCache(ctx.family.id);
  }

  return NextResponse.json({
    ok: true,
    ...patch,
    ...(pairing ? { transfersPaired: pairing.paired, cardTopUps: pairing.cardTopUps, pairingErrors: pairing.errors } : {}),
  });
}
