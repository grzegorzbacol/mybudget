import { describe, expect, it } from "vitest";
import {
  parseLidlAmount,
  parseLidlCredentials,
  parseLidlDate,
  parseLidlReceipt,
  refreshLidlTokens,
} from "./lidl-plus";
import { buildLidlTransactionInput } from "./lidl-sync";

describe("parseLidlAmount", () => {
  it("parses comma-decimal strings", () => {
    expect(parseLidlAmount("4,99")).toBe(4.99);
    expect(parseLidlAmount("1 234,50")).toBe(1234.5);
  });
  it("parses dot-decimal strings and numbers", () => {
    expect(parseLidlAmount("4.99")).toBe(4.99);
    expect(parseLidlAmount(12.3)).toBe(12.3);
  });
  it("returns 0 for garbage", () => {
    expect(parseLidlAmount("abc")).toBe(0);
    expect(parseLidlAmount(null)).toBe(0);
    expect(parseLidlAmount(undefined)).toBe(0);
    expect(parseLidlAmount(NaN)).toBe(0);
  });
});

describe("parseLidlDate", () => {
  it("normalizes dates with missing zero padding", () => {
    expect(parseLidlDate("2024-5-1T18:4:21")).toBe("2024-05-01");
    expect(parseLidlDate("2024-11-23T10:15:00")).toBe("2024-11-23");
  });
  it("rejects non-dates", () => {
    expect(parseLidlDate("wczoraj")).toBeNull();
    expect(parseLidlDate(42)).toBeNull();
  });
});

describe("parseLidlReceipt", () => {
  const detail = {
    id: "123456",
    date: "2025-11-30T17:21:00",
    totalAmount: "57,43",
    storeName: "Kraków Wielicka",
    itemsLine: [
      { description: "Mleko 3,2%", quantity: "2", extendedAmount: "7,98", currentUnitPrice: "3,99" },
      { description: "Chleb", quantity: "1", extendedAmount: "4,49" },
      { description: "Masło", quantity: "1", originalAmount: "7,99", extendedAmount: "6,99" },
      { description: "Torba", quantity: "1", extendedAmount: "0,00" },
    ],
  };

  it("parses a Polish v2 ticket", () => {
    const receipt = parseLidlReceipt(detail);
    expect(receipt).not.toBeNull();
    expect(receipt!.id).toBe("123456");
    expect(receipt!.date).toBe("2025-11-30");
    expect(receipt!.total).toBe(57.43);
    expect(receipt!.storeName).toBe("Lidl Kraków Wielicka");
    // zero-amount line dropped
    expect(receipt!.items).toHaveLength(3);
    expect(receipt!.items[0]).toEqual({ name: "Mleko 3,2%", amount: 7.98 });
    expect(receipt!.items[2].amount).toBe(6.99); // discounted amount wins
  });

  it("falls back to item sum when total is missing", () => {
    const receipt = parseLidlReceipt({ ...detail, totalAmount: undefined });
    expect(receipt!.total).toBe(19.46);
  });

  it("supports the lines/ticketId shape", () => {
    const receipt = parseLidlReceipt({
      ticketId: "T-9",
      date: "2025-01-02T08:00:00",
      lines: [{ name: "Woda", extendedAmount: 2.5 }],
    });
    expect(receipt!.id).toBe("T-9");
    expect(receipt!.total).toBe(2.5);
    expect(receipt!.storeName).toBe("Lidl");
  });

  it("rejects receipts without id, date or value", () => {
    expect(parseLidlReceipt(null)).toBeNull();
    expect(parseLidlReceipt({ date: "2025-01-01" })).toBeNull();
    expect(parseLidlReceipt({ id: "1", date: "zepsuta" })).toBeNull();
    expect(parseLidlReceipt({ id: "1", date: "2025-01-01T00:00:00", itemsLine: [] })).toBeNull();
  });
});

describe("buildLidlTransactionInput", () => {
  it("creates a negative cleared import transaction", () => {
    const input = buildLidlTransactionInput(
      {
        id: "1",
        date: "2025-11-30",
        total: 57.43,
        storeName: "Lidl Kraków",
        items: [
          { name: "Mleko", amount: 7.98 },
          { name: "Chleb", amount: 4.49 },
        ],
      },
      "acc-1",
      "cat-1"
    );
    expect(input.amount).toBe(-57.43);
    expect(input.account_id).toBe("acc-1");
    expect(input.category_id).toBe("cat-1");
    expect(input.source).toBe("import");
    expect(input.cleared).toBe(true);
    expect(input.payee).toBe("Lidl Kraków");
    expect(input.memo).toBe("Mleko, Chleb");
  });

  it("uses a fallback memo when there are no items", () => {
    const input = buildLidlTransactionInput(
      { id: "1", date: "2025-11-30", total: 10, storeName: "Lidl", items: [] },
      "acc-1",
      null
    );
    expect(input.memo).toBe("E-paragon Lidl Plus");
    expect(input.category_id).toBeNull();
  });
});

describe("parseLidlCredentials", () => {
  it("normalizes and defaults", () => {
    expect(parseLidlCredentials({ refresh_token: " abc " })).toEqual({
      refresh_token: "abc",
      country: "PL",
      language: "pl",
    });
    expect(parseLidlCredentials({ refresh_token: "abc", country: "de", language: "de" })).toEqual({
      refresh_token: "abc",
      country: "DE",
      language: "de",
    });
  });
  it("rejects missing token", () => {
    expect(parseLidlCredentials({})).toBeNull();
    expect(parseLidlCredentials(null)).toBeNull();
    expect(parseLidlCredentials({ refresh_token: "  " })).toBeNull();
  });
});

describe("refreshLidlTokens", () => {
  it("returns rotated tokens", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ access_token: "A", refresh_token: "R2" }), { status: 200 })) as typeof fetch;
    await expect(refreshLidlTokens("R1", fetchImpl)).resolves.toEqual({
      accessToken: "A",
      refreshToken: "R2",
    });
  });

  it("explains an invalidated token in Polish", async () => {
    const fetchImpl = (async () => new Response("{}", { status: 400 })) as typeof fetch;
    await expect(refreshLidlTokens("R1", fetchImpl)).rejects.toThrow(/wygasł|unieważniony/);
  });
});
