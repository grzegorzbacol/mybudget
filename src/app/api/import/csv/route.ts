import { NextResponse } from "next/server";
import { logActivity } from "@/lib/activity-log";
import { getAuthContext } from "@/lib/api-helpers";
import { invalidateFamilyBudgetCache } from "@/lib/budget-read";
import { pairOwnTransfers } from "@/lib/transfer-autopair";
import { isAwaitingDebit } from "@/lib/transfer-scan";
import { routeVatTransfers } from "@/lib/subaccount-transfers";
import { parseBankFile } from "@/lib/ofx-import";
import { planImportedPayeeUpdates } from "@/lib/csv-import";
import { applyPayeeRules, buildPayeeCategoryRules } from "@/lib/categorize";
import { insertRowsWithSchemaRepair } from "@/lib/schema-write";
import { z } from "zod";

const importSchema = z.object({
  content: z.string().min(1),
  account_id: z.string().uuid(),
});

export async function POST(request: Request) {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }

  const body = await request.json();
  const parsed = importSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  let rows = parseBankFile(parsed.data.content);
  if (rows.length === 0) {
    return NextResponse.json({ error: "Nie znaleziono transakcji w pliku" }, { status: 400 });
  }

  // Data startu budżetu: transakcje sprzed niej pomijamy.
  const startDate = ctx.family.start_date ?? null;
  let skippedBeforeStart = 0;
  if (startDate) {
    const before = rows.length;
    rows = rows.filter((row) => row.date >= startDate);
    skippedBeforeStart = before - rows.length;
  }
  if (rows.length === 0) {
    return NextResponse.json({
      imported: 0,
      updated: 0,
      skipped: 0,
      skipped_before_start: skippedBeforeStart,
      transactions: [],
    });
  }

  const { data: past } = await ctx.supabase
    .from("transactions")
    .select("payee, category_id, amount, date")
    .eq("family_id", ctx.family.id)
    .not("category_id", "is", null)
    .lt("amount", 0)
    .order("date", { ascending: false })
    .limit(400);
  const rules = buildPayeeCategoryRules(past ?? []);
  const tagged = applyPayeeRules(
    rows.map((row) => ({ ...row, category_id: null as string | null })),
    rules
  );

  const existingRes = await ctx.supabase
    .from("transactions")
    .select("id, date, amount, payee, memo")
    .eq("family_id", ctx.family.id)
    .eq("account_id", parsed.data.account_id)
    .eq("source", "import");
  if (existingRes.error) {
    return NextResponse.json({ error: existingRes.error.message }, { status: 500 });
  }

  const plan = planImportedPayeeUpdates(tagged, (existingRes.data ?? []).filter((tx) => !isAwaitingDebit(tx)).map((tx) => ({
    id: tx.id,
    date: String(tx.date),
    amount: Number(tx.amount),
    payee: tx.payee,
  })));

  let updated = 0;
  for (const patch of plan.updates) {
    const { error } = await ctx.supabase
      .from("transactions")
      .update({ payee: patch.payee, memo: patch.memo })
      .eq("id", patch.id)
      .eq("family_id", ctx.family.id);
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    updated += 1;
  }

  const taggedInserts = plan.inserts;

  if (taggedInserts.length === 0) {
    if (updated > 0) {
      await logActivity(ctx.supabase, {
        familyId: ctx.family.id,
        userId: ctx.user.id,
        action: "import",
        entityType: "import",
        summary: `Import CSV: uzupełniono nazwy przy ${updated} istniejących transakcjach (0 nowych, ${plan.skipped} pominiętych)`,
        details: { imported: 0, updated, skipped: plan.skipped, account_id: parsed.data.account_id },
        source: "import_csv",
      });
    }
    return NextResponse.json({
      imported: 0,
      updated,
      skipped: plan.skipped,
      skipped_before_start: skippedBeforeStart,
      transactions: [],
    });
  }

  const transactions = taggedInserts.map((row) => ({
    family_id: ctx.family.id,
    account_id: parsed.data.account_id,
    added_by: ctx.user.id,
    amount: row.amount,
    payee: row.payee,
    memo: row.memo ?? "Import CSV",
    date: row.date,
    source: "import" as const,
    cleared: true,
    paid_by: ctx.user.id,
    category_id: row.amount < 0 ? row.category_id : null,
  }));

  const created = await insertRowsWithSchemaRepair(
    async (rows) => ctx.supabase.from("transactions").insert(rows).select(),
    transactions,
    ["paid_by"]
  );

  if (!created.data) {
    return NextResponse.json({ error: created.error }, { status: 500 });
  }

  // Przelew na własne konto jest w obu wyciągach: po imporcie drugiego staje się transferem.
  const pairing = await pairOwnTransfers(
    ctx.supabase as unknown as Parameters<typeof pairOwnTransfers>[0],
    ctx.family.id
  );
  // Podzielona płatność: „PRZELEW VAT” to transfer na Subkonto VAT, nie wydatek.
  const vat = await routeVatTransfers(
    ctx.supabase as unknown as Parameters<typeof routeVatTransfers>[0],
    ctx.family.id,
    { userId: ctx.user.id }
  );
  if (pairing.paired > 0 || vat.routed > 0) invalidateFamilyBudgetCache(ctx.family.id);

  await logActivity(ctx.supabase, {
    familyId: ctx.family.id,
    userId: ctx.user.id,
    action: "import",
    entityType: "import",
    summary: `Import CSV/OFX: ${created.data.length} nowych transakcji, ${updated} zaktualizowanych, ${plan.skipped} pominiętych (duplikaty)${
      vat.routed ? `, ${vat.routed} przelewów VAT na Subkonto VAT` : ""
    }`,
    details: {
      imported: created.data.length,
      updated,
      skipped: plan.skipped,
      skipped_before_start: skippedBeforeStart,
      account_id: parsed.data.account_id,
      transfers_paired: pairing.paired,
      vat_routed: vat.routed,
      errors: vat.errors,
    },
    source: "import_csv",
  });

  return NextResponse.json({
    imported: created.data.length,
    updated,
    skipped: plan.skipped,
    skipped_before_start: skippedBeforeStart,
    transfers_paired: pairing.paired,
    vat_routed: vat.routed,
    transactions: created.data,
  });
}
