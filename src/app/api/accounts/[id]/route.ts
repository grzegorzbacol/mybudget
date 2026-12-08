import { NextResponse } from "next/server";
import { logActivity } from "@/lib/activity-log";
import { getAuthContext } from "@/lib/api-helpers";
import { isAccountId } from "@/lib/account-delete-policy";
import { deleteAccountRow, updateAccountRow } from "@/lib/accounts";
import { invalidateFamilyBudgetCache } from "@/lib/budget-read";
import { ensureCreditPaymentCategoryForAccount } from "@/lib/credit-cards-write";
import { loadAccountForLedger } from "@/lib/accounts";
import { accountUpdateSchema } from "@/lib/validators";
import { ACCOUNT_TYPE_META } from "@/lib/wealth";

async function readForceFlag(request: Request): Promise<boolean> {
  const url = new URL(request.url);
  const query = url.searchParams.get("force");
  if (query === "1" || query === "true") return true;

  try {
    const body = await request.json();
    return body?.force === true;
  } catch {
    return false;
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }

  const { id } = await params;
  if (!isAccountId(id)) {
    return NextResponse.json({ error: "Nieprawidłowe id konta" }, { status: 400 });
  }

  let body: unknown = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const parsed = accountUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const meta = parsed.data.type ? ACCOUNT_TYPE_META[parsed.data.type] : undefined;
  const previous = await loadAccountForLedger(ctx.supabase, ctx.family.id, id);
  const result = await updateAccountRow(ctx.supabase, {
    familyId: ctx.family.id,
    accountId: id,
    name: parsed.data.name,
    type: parsed.data.type,
    on_budget: parsed.data.on_budget ?? meta?.onBudget,
  });

  if (!result.account) {
    return NextResponse.json(
      { error: result.error, schemaLag: /on_budget|schema|accounts_type/i.test(result.error ?? "") },
      { status: result.status ?? 500 }
    );
  }

  if (result.account.type === "credit") {
    await ensureCreditPaymentCategoryForAccount(
      ctx.supabase,
      ctx.family.id,
      result.account,
      previous.account?.name
    );
    invalidateFamilyBudgetCache(ctx.family.id);
  }

  await logActivity(ctx.supabase, {
    familyId: ctx.family.id,
    userId: ctx.user.id,
    action: "update",
    entityType: "account",
    entityId: id,
    summary: `Zmieniono konto „${result.account.name}” (${Object.keys(parsed.data).join(", ") || "bez zmian"})`,
    details: { patch: parsed.data, previous_name: previous.account?.name },
  });

  return NextResponse.json(result.warning ? { ...result.account, warning: result.warning } : result.account);
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await getAuthContext();
  if ("error" in ctx) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }

  const { id } = await params;
  if (!isAccountId(id)) {
    return NextResponse.json({ error: "Nieprawidłowe id konta" }, { status: 400 });
  }

  const force = await readForceFlag(request);
  const { data: doomed } = await ctx.supabase
    .from("accounts")
    .select("name, type")
    .eq("id", id)
    .eq("family_id", ctx.family.id)
    .maybeSingle();
  const result = await deleteAccountRow(ctx.supabase, {
    familyId: ctx.family.id,
    accountId: id,
    force,
  });

  if (!result.ok) {
    if (result.reason === "has_related") {
      return NextResponse.json(
        {
          error: result.error,
          code: result.code,
          counts: result.counts,
          qaLeftover: result.qaLeftover,
        },
        { status: result.status }
      );
    }
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  await logActivity(ctx.supabase, {
    familyId: ctx.family.id,
    userId: ctx.user.id,
    action: "delete",
    entityType: "account",
    entityId: id,
    summary: `Usunięto konto${doomed ? ` „${doomed.name}”` : ""}${force ? " (wymuszone, z powiązanymi danymi)" : ""}`,
    details: { force, mode: result.mode, counts: result.counts },
  });

  return NextResponse.json({
    ok: true,
    id,
    mode: result.mode,
    counts: result.counts,
    qaLeftover: result.qaLeftover,
  });
}
