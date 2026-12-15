import { describe, expect, it } from "vitest";
import {
  cardAccountMap,
  cardEndingsOf,
  loadFamilyCardEndings,
  normalizeCardEnding,
  parseCardEndingsInput,
  rememberCardEndings,
  type FamilyCardEndings,
} from "./card-endings";

describe("końcówki kart — normalizacja", () => {
  it("przyjmuje 4 cyfry w różnych zapisach, odrzuca resztę", () => {
    expect(normalizeCardEnding("7118")).toBe("7118");
    expect(normalizeCardEnding(" *7118 ")).toBe("7118");
    expect(normalizeCardEnding("**** 7118")).toBe("7118");
    expect(normalizeCardEnding(7118)).toBe("7118");
    expect(normalizeCardEnding("718")).toBeNull();
    expect(normalizeCardEnding("71189")).toBeNull();
    expect(normalizeCardEnding("ab7118")).toBeNull();
    expect(normalizeCardEnding(null)).toBeNull();
  });

  it("parsuje pole formularza z przecinkami i zgłasza błędne fragmenty", () => {
    expect(parseCardEndingsInput("7118, 1234; *7118\n")).toEqual({ endings: ["7118", "1234"], invalid: [] });
    expect(parseCardEndingsInput("7118, abc")).toEqual({ endings: ["7118"], invalid: ["abc"] });
    expect(parseCardEndingsInput("   ")).toEqual({ endings: [], invalid: [] });
  });

  it("czyta kolumnę card_endings tolerancyjnie (brak, null, śmieci)", () => {
    expect(cardEndingsOf({ card_endings: ["7118", "x", "7118", 1234] })).toEqual(["7118", "1234"]);
    expect(cardEndingsOf({ card_endings: null })).toEqual([]);
    expect(cardEndingsOf({})).toEqual([]);
  });
});

describe("cardAccountMap", () => {
  it("mapuje końcówkę na konto, a wspólną końcówkę dwóch kont pomija", () => {
    const { map, ambiguous } = cardAccountMap([
      { id: "mbank", card_endings: ["7118", "0001"] },
      { id: "bonea", card_endings: ["0001", "4242"] },
      { id: "cash" },
    ]);
    expect(Array.from(map.entries())).toEqual([
      ["7118", "mbank"],
      ["4242", "bonea"],
    ]);
    expect(ambiguous).toEqual(["0001"]);
  });
});

type Update = { accountId: string; row: Record<string, unknown> };

function fakeClient(accounts: Array<{ id: string; card_endings?: unknown }>, options: { schemaLag?: boolean } = {}) {
  const updates: Update[] = [];
  const client = {
    from: (table: string) => {
      if (table !== "accounts") throw new Error(`nieoczekiwana tabela ${table}`);
      return {
        select: () => ({
          eq: async () =>
            options.schemaLag
              ? { data: null, error: { message: "column accounts.card_endings does not exist" } }
              : { data: accounts, error: null },
        }),
        update: (row: Record<string, unknown>) => ({
          eq: (_col: string, accountId: string) => ({
            eq: async () => {
              if (options.schemaLag) {
                return { error: { message: "Could not find the 'card_endings' column of 'accounts' in the schema cache" } };
              }
              updates.push({ accountId, row });
              return { error: null };
            },
          }),
        }),
      };
    },
  };
  return { client, updates };
}

describe("loadFamilyCardEndings / rememberCardEndings", () => {
  it("ładuje mapę rodziny i zapisuje nauczone końcówki przy koncie karty", async () => {
    const { client, updates } = fakeClient([
      { id: "mbank", card_endings: ["1111"] },
      { id: "bonea", card_endings: null },
    ]);
    const known = await loadFamilyCardEndings(client, "fam");
    expect(known.available).toBe(true);
    expect(known.map.get("1111")).toBe("mbank");

    const saved = await rememberCardEndings(client, "fam", [{ last4: "7118", accountId: "mbank" }], known);
    expect(saved).toEqual({ saved: 1, errors: [] });
    expect(updates).toEqual([{ accountId: "mbank", row: { card_endings: ["1111", "7118"] } }]);
    // Stan w pamięci nadąża, kolejny bieg nie zapisuje tego samego.
    expect(known.map.get("7118")).toBe("mbank");
    const again = await rememberCardEndings(client, "fam", [{ last4: "7118", accountId: "mbank" }], known);
    expect(again.saved).toBe(0);
    expect(updates).toHaveLength(1);
  });

  it("nie przenosi końcówki znanej przy innym koncie ani nie zapisuje końcówki nauczonej dla dwóch kont", async () => {
    const { client, updates } = fakeClient([
      { id: "mbank", card_endings: ["7118"] },
      { id: "bonea", card_endings: [] },
    ]);
    const known = await loadFamilyCardEndings(client, "fam");
    const saved = await rememberCardEndings(
      client,
      "fam",
      [
        { last4: "7118", accountId: "bonea" },
        { last4: "4242", accountId: "bonea" },
        { last4: "4242", accountId: "mbank" },
      ],
      known
    );
    expect(saved.saved).toBe(0);
    expect(updates).toEqual([]);
  });

  it("stary schemat bez kolumny: pusta mapa, brak zapisów i brak błędów", async () => {
    const { client, updates } = fakeClient([], { schemaLag: true });
    const known = await loadFamilyCardEndings(client, "fam");
    expect(known).toEqual<FamilyCardEndings>({ byAccount: new Map(), map: new Map(), available: false });
    const saved = await rememberCardEndings(client, "fam", [{ last4: "7118", accountId: "mbank" }], known);
    expect(saved).toEqual({ saved: 0, errors: [] });
    expect(updates).toEqual([]);
  });
});
