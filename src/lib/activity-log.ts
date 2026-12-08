/**
 * Dziennik aktywności: każdy zapis (ręczny i z importu) zostawia wpis
 * w tabeli activity_log. Logowanie nigdy nie może wywrócić właściwej
 * operacji — błędy połykamy i tylko raportujemy do konsoli.
 */

export type ActivityEntry = {
  familyId: string;
  /** Brak przy syncach cron (service role). */
  userId?: string | null;
  /** create | update | delete | import | transfer | pay | unpay | allocate | move | settle | reorder | connect | disconnect | reset | repair */
  action: string;
  /** transaction | account | category | scheduled | goal | allocation | settlement | family | integration | import */
  entityType: string;
  entityId?: string | null;
  /** Czytelna, polska linia — to widzi użytkownik na /history. */
  summary: string;
  details?: Record<string, unknown>;
  /** app (domyślnie) | import_csv | import_screenshot | bank_sync | lidl_sync | cron */
  source?: string;
};

type InsertResult = { error: { message: string } | null };

type ActivityLogClient = {
  from(table: string): {
    insert(values: Record<string, unknown>): PromiseLike<InsertResult>;
  };
};

export function activityRow(entry: ActivityEntry): Record<string, unknown> {
  return {
    family_id: entry.familyId,
    user_id: entry.userId ?? null,
    action: entry.action,
    entity_type: entry.entityType,
    entity_id: entry.entityId == null ? null : String(entry.entityId),
    summary: entry.summary,
    details: entry.details ?? {},
    source: entry.source ?? "app",
  };
}

export async function logActivity(supabase: unknown, entry: ActivityEntry): Promise<void> {
  try {
    const client = supabase as ActivityLogClient;
    const { error } = await client.from("activity_log").insert(activityRow(entry));
    if (error) {
      console.error("[activity-log]", error.message);
    }
  } catch (error) {
    console.error("[activity-log]", error instanceof Error ? error.message : error);
  }
}

/** Kwota do czytelnej linii dziennika: 1234.5 → "1234,50 zł". */
export function plnAmount(amount: number): string {
  const value = Number(amount);
  if (!Number.isFinite(value)) return "? zł";
  return `${value.toFixed(2).replace(".", ",")} zł`;
}
