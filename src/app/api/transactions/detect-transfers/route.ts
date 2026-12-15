import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/api-helpers";
import { invalidateFamilyBudgetCache } from "@/lib/budget-read";
import { isSchemaLagError } from "@/lib/schema";
import { findTransferPairs, type TransferScanTx } from "@/lib/transfer-scan";
import { pairOwnTransfers } from "@/lib/transfer-autopair";
import { routeVatTransfers } from "@/lib/subaccount-transfers";
import { updateTransferRow } from "@/lib/transfer-write";

export const dynamic = "force-dynamic";

const SCAN_LIMIT = 4000;

const applySchema = z.union([
  z.object({
    apply: z.literal(true),
    pairs: z
      .array(z.object({ out_id: z.string().uuid(), in_id: z.string().uuid() }))
      .min(1)
      .max(200),
  }),
  /** Automat: te same reguły co po synchronizacji banku — bez wskazywania par. */
  z.object({ auto: z.literal(true) }),
]);

type Ctx = Extract<Awaited<ReturnType<typeof getAuthContext>>, { supabase: unknown }>;

async function loadScanRows(ctx: Ctx) {
  const load = async (columns: string) =>
    ctx.supabase
      .from("transactions")
      .select(columns)
      .eq("family_id", ctx.family.id)
      .order("date", { ascending: false })
      .limit(SCAN_LIMIT);

  // memo: po stronie karty operator („REVOLUT**…”) bywa tylko w opisie, nie w odbiorcy.
  let res = await load(
    "id, account_id, date, amount, payee, memo, source, category_id, transfer_id, transfer_account_id"
  );
  if (res.error && isSchemaLagError(res.error.message)) {
    res = await load("id, account_id, date, amount, payee, memo, source, category_id");
  }
  return res;
}

async function loadAccountNames(ctx: Ctx): Promise<Map<string, string>> {
  const { data } = await ctx.supabase
    .from("accounts")
    .select("id, name")
    .eq("family_id", ctx.family.id);
  return new Map((data ?? []).map((row) => [String(row.id), String(row.name)]));
}

/** GET: skan — pary wyglądające na przelewy własne (bez zmian w danych). */
export async function GET() {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }
  const txRes = await loadScanRows(ctx);
  if (txRes.error) {
    return NextResponse.json({ error: txRes.error.message }, { status: 500 });
  }
  const accountNames = await loadAccountNames(ctx);
  const pairs = findTransferPairs((txRes.data ?? []) as unknown as TransferScanTx[]);
  return NextResponse.json({
    pairs: pairs.map((pair) => ({
      out: pair.out,
      in: pair.in,
      day_diff: pair.dayDiff,
      kind: pair.kind,
      from_account: accountNames.get(pair.out.account_id) ?? null,
      to_account: accountNames.get(pair.in.account_id) ?? null,
    })),
    scanned: (txRes.data ?? []).length,
  });
}

/**
 * POST { apply: true, pairs: [{ out_id, in_id }] }: zamienia wskazane pary na
 * transfery — wspólny transfer_id, wzajemne transfer_account_id, bez koperty.
 * Pary są walidowane od nowa na świeżych danych, nie w ciemno z requestu.
 */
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
  const parsed = applySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Nieprawidłowe dane" }, { status: 400 });
  }

  if ("auto" in parsed.data) {
    const auto = await pairOwnTransfers(ctx.supabase as unknown as Parameters<typeof pairOwnTransfers>[0], ctx.family.id);
    const vat = await routeVatTransfers(
      ctx.supabase as unknown as Parameters<typeof routeVatTransfers>[0],
      ctx.family.id,
      { userId: ctx.user.id }
    );
    if (auto.paired > 0 || vat.routed > 0) invalidateFamilyBudgetCache(ctx.family.id);
    return NextResponse.json({
      converted: auto.paired + vat.routed,
      vat_routed: vat.routed,
      errors: [...auto.errors, ...vat.errors],
    });
  }

  const txRes = await loadScanRows(ctx);
  if (txRes.error) {
    return NextResponse.json({ error: txRes.error.message }, { status: 500 });
  }
  const accountNames = await loadAccountNames(ctx);

  // Wskazane pary muszą nadal wynikać ze skanu świeżych danych (anty-TOCTOU).
  const validPairs = new Map(
    findTransferPairs((txRes.data ?? []) as unknown as TransferScanTx[]).map((pair) => [
      `${pair.out.id}|${pair.in.id}`,
      pair,
    ])
  );

  let converted = 0;
  const errors: string[] = [];
  for (const requested of parsed.data.pairs) {
    const pair = validPairs.get(`${requested.out_id}|${requested.in_id}`);
    if (!pair) {
      errors.push(`Para ${requested.out_id.slice(0, 8)}… nie jest już aktualna — pominięto`);
      continue;
    }
    const transferId = crypto.randomUUID();
    const toName = accountNames.get(pair.in.account_id) ?? "konto";
    const fromName = accountNames.get(pair.out.account_id) ?? "konto";

    const updateLeg = async (id: string, row: Record<string, unknown>) =>
      updateTransferRow(
        async (payload) => {
          const once = await ctx.supabase
            .from("transactions")
            .update(payload)
            .eq("id", id)
            .eq("family_id", ctx.family.id)
            .select("id")
            .single();
          return { data: once.data as { id?: unknown } | null, error: once.error };
        },
        row,
        { id, familyId: ctx.family.id, ensureBeforeWrite: true }
      );

    const outUpdate = await updateLeg(pair.out.id, {
      transfer_id: transferId,
      transfer_account_id: pair.in.account_id,
      category_id: null,
      payee: `Transfer → ${toName}`,
    });
    if (!outUpdate.data) {
      errors.push(`${pair.out.date} ${fromName}: ${outUpdate.error ?? "błąd zapisu"}`);
      continue;
    }
    const inUpdate = await updateLeg(pair.in.id, {
      transfer_id: transferId,
      transfer_account_id: pair.out.account_id,
      category_id: null,
      payee: `Transfer ← ${fromName}`,
    });
    if (!inUpdate.data) {
      // Odkręć nogę wychodzącą, żeby nie zostawić połowicznego transferu.
      await updateLeg(pair.out.id, {
        transfer_id: null,
        transfer_account_id: null,
        payee: pair.out.payee,
      });
      errors.push(`${pair.in.date} ${toName}: ${inUpdate.error ?? "błąd zapisu"}`);
      continue;
    }
    converted += 1;
  }

  if (converted > 0) {
    invalidateFamilyBudgetCache(ctx.family.id);
  }
  return NextResponse.json({ converted, errors });
}
