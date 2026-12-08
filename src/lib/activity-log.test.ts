import { describe, expect, it, vi } from "vitest";
import { activityRow, logActivity, plnAmount } from "./activity-log";

function fakeClient(result: { error: { message: string } | null }) {
  const insert = vi.fn(async () => result);
  const from = vi.fn(() => ({ insert }));
  return { client: { from }, from, insert };
}

describe("activityRow", () => {
  it("mapuje wpis na wiersz tabeli z domyślnymi wartościami", () => {
    const row = activityRow({
      familyId: "fam-1",
      action: "create",
      entityType: "transaction",
      summary: "Dodano transakcję",
    });
    expect(row).toEqual({
      family_id: "fam-1",
      user_id: null,
      action: "create",
      entity_type: "transaction",
      entity_id: null,
      summary: "Dodano transakcję",
      details: {},
      source: "app",
    });
  });

  it("zachowuje userId, entityId, details i source", () => {
    const row = activityRow({
      familyId: "fam-1",
      userId: "user-1",
      action: "import",
      entityType: "import",
      entityId: 42 as unknown as string,
      summary: "Import CSV",
      details: { imported: 3 },
      source: "import_csv",
    });
    expect(row.user_id).toBe("user-1");
    expect(row.entity_id).toBe("42");
    expect(row.details).toEqual({ imported: 3 });
    expect(row.source).toBe("import_csv");
  });
});

describe("logActivity", () => {
  it("wstawia wiersz do activity_log", async () => {
    const { client, from, insert } = fakeClient({ error: null });
    await logActivity(client, {
      familyId: "fam-1",
      action: "delete",
      entityType: "account",
      summary: "Usunięto konto",
    });
    expect(from).toHaveBeenCalledWith("activity_log");
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it("połyka błąd zapisu (logowanie nie wywraca operacji)", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = fakeClient({ error: { message: "boom" } });
    await expect(
      logActivity(client, {
        familyId: "fam-1",
        action: "create",
        entityType: "transaction",
        summary: "x",
      })
    ).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("połyka wyjątek klienta", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      logActivity(
        {
          from() {
            throw new Error("no table");
          },
        },
        { familyId: "fam-1", action: "create", entityType: "transaction", summary: "x" }
      )
    ).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("plnAmount", () => {
  it("formatuje kwotę po polsku", () => {
    expect(plnAmount(1234.5)).toBe("1234,50 zł");
    expect(plnAmount(-45)).toBe("-45,00 zł");
  });

  it("nie wywraca się na NaN", () => {
    expect(plnAmount(Number.NaN)).toBe("? zł");
  });
});
