import { BALANCE_ADJUSTMENT_PAYEE } from "./opening-balance";
import { describe, expect, it } from "vitest";
import { needsCardTopUpSource } from "./transfer-scan";
import {
  guessTopUpSource,
  pairOwnTransfers,
  planTransferAutoPairs,
  resetRescanThrottle,
  shouldRescanTransfers,
  TRANSFER_RESCAN_INTERVAL_MS,
  transferLegMemo,
  transferLegPayee,
  type AutoPairTx,
} from "./transfer-autopair";

const names = new Map([
  ["bonea", "BONEA"],
  ["mbank", "mBank eKonto"],
  ["cash", "Gotówka"],
]);

function row(partial: Partial<AutoPairTx> & Pick<AutoPairTx, "id" | "account_id" | "amount">): AutoPairTx {
  return { date: "2026-12-10", payee: "X", source: "import", category_id: null, ...partial };
}

describe("planTransferAutoPairs", () => {
  it("paruje nogę oznaczoną po IBAN-ie z wierszem na koncie docelowym", () => {
    const out = row({
      id: "o",
      account_id: "bonea",
      amount: -9000,
      payee: "Transfer → mBank eKonto",
      transfer_id: "t-1",
      transfer_account_id: "mbank",
    });
    const inn = row({ id: "i", account_id: "mbank", amount: 9000, payee: "BONEA GRZEGORZ B", date: "2026-12-11" });
    const other = row({ id: "x", account_id: "mbank", amount: 9000, payee: "Ktoś inny", date: "2026-12-20" });
    const plan = planTransferAutoPairs([out, inn, other], { accountNames: names });
    expect(plan.pairs).toHaveLength(1);
    const [legOut, legIn] = plan.pairs[0]!;
    expect(legOut.id).toBe("o");
    expect(legIn.id).toBe("i");
    expect(legIn.row).toMatchObject({
      transfer_id: "t-1",
      transfer_account_id: "bonea",
      category_id: null,
      payee: "Transfer ← BONEA",
      memo: "BONEA GRZEGORZ B",
    });
    expect(legOut.row).toMatchObject({ transfer_id: "t-1", transfer_account_id: "mbank" });
  });

  it("łączy dwie połówki z obu feedów bankowych w jeden transfer_id", () => {
    const out = row({ id: "o", account_id: "bonea", amount: -500, transfer_id: "t-a", transfer_account_id: "mbank" });
    const inn = row({ id: "i", account_id: "mbank", amount: 500, transfer_id: "t-b", transfer_account_id: "bonea" });
    const plan = planTransferAutoPairs([out, inn], { accountNames: names });
    expect(plan.pairs).toHaveLength(1);
    expect(plan.pairs[0]![0].row.transfer_id).toBe("t-a");
    expect(plan.pairs[0]![1].row.transfer_id).toBe("t-a");
  });

  it("bez IBAN-u paruje tylko wiersze z wyciągów (bank, CSV) w oknie 3 dni", () => {
    const out = row({ id: "o", account_id: "bonea", amount: -9000, payee: "GRZEGORZ BĄCOL", source: "import_csv" });
    const inn = row({ id: "i", account_id: "mbank", amount: 9000, payee: "BONEA GRZEGORZ B", source: "import_csv" });
    const cashOut = row({ id: "c1", account_id: "cash", amount: -120, source: "manual" });
    const cashIn = row({ id: "c2", account_id: "mbank", amount: 120, payee: "Wpłata" });
    const late = row({ id: "l", account_id: "mbank", amount: 250, date: "2026-12-20" });
    const lateOut = row({ id: "lo", account_id: "bonea", amount: -250, date: "2026-12-10" });
    const plan = planTransferAutoPairs([out, inn, cashOut, cashIn, late, lateOut], { accountNames: names });
    expect(plan.pairs.map(([a, b]) => [a.id, b.id])).toEqual([["o", "i"]]);
    expect(plan.pairs[0]![0].row).toMatchObject({ payee: "Transfer → mBank eKonto", memo: "GRZEGORZ BĄCOL" });
    expect(plan.pairs[0]![0].revert).toMatchObject({ payee: "GRZEGORZ BĄCOL", transfer_id: null });
  });

  it("pomija gotowe transfery, korekty salda i saldo początkowe", () => {
    const done1 = row({ id: "d1", account_id: "bonea", amount: -100, transfer_id: "t", transfer_account_id: "mbank" });
    const done2 = row({ id: "d2", account_id: "mbank", amount: 100, transfer_id: "t", transfer_account_id: "bonea" });
    const corr = row({ id: "k", account_id: "bonea", amount: -300, payee: "Korekta salda" });
    const open = row({ id: "s", account_id: "mbank", amount: 300, payee: "Saldo początkowe" });
    const plan = planTransferAutoPairs([done1, done2, corr, open], { accountNames: names });
    expect(plan.pairs).toHaveLength(0);
  });
});

describe("planTransferAutoPairs — zasilenia kartą", () => {
  it("paruje Apple Pay Top-Up z obciążeniem karty zaksięgowanym później, zostawiając opis w notatce", () => {
    const inflow = row({ id: "tu", account_id: "revolut", amount: 150, date: "2026-12-14", payee: "Apple Pay Top-Up by *7118" });
    const charge = row({ id: "ch", account_id: "mbank", amount: -150, date: "2026-12-18", payee: "REVOLUT**7118*" });
    const names = new Map([
      ["mbank", "mBank eKonto"],
      ["revolut", "Revult"],
    ]);
    const plan = planTransferAutoPairs([inflow, charge], { accountNames: names });
    expect(plan.pairs.map(([a, b]) => [a.id, b.id])).toEqual([["ch", "tu"]]);
    const [legOut, legIn] = plan.pairs[0]!;
    expect(legOut.row).toMatchObject({
      transfer_account_id: "revolut",
      category_id: null,
      payee: "Transfer → Revult",
      memo: "REVOLUT**7118*",
    });
    expect(legIn.row).toMatchObject({
      transfer_account_id: "mbank",
      payee: "Transfer ← mBank eKonto",
      memo: "Apple Pay Top-Up by *7118",
    });
    expect(legOut.row.transfer_id).toBe(legIn.row.transfer_id);
  });

  it("szersze okno top-upu jest parametrem; zakup kartą o tej samej kwocie zostaje wydatkiem", () => {
    const inflow = row({ id: "tu", account_id: "revolut", amount: 100, date: "2026-12-05", payee: "Apple Pay Top-Up by *7118" });
    const charge = row({ id: "ch", account_id: "mbank", amount: -100, date: "2026-12-09", payee: "REVOLUT**7118*" });
    const shop = row({ id: "sh", account_id: "mbank", amount: -100, date: "2026-12-05", payee: "ZABKA Z1234", category_id: "food" });
    expect(planTransferAutoPairs([inflow, charge, shop]).pairs.map(([a, b]) => [a.id, b.id])).toEqual([["ch", "tu"]]);
    expect(planTransferAutoPairs([inflow, charge, shop], { cardTopUpSlackDays: 3 }).pairs).toHaveLength(0);
  });

  it("top-up z wyciągu nie paruje się z ręcznie wpisanym wydatkiem", () => {
    const inflow = row({ id: "tu", account_id: "revolut", amount: 150, payee: "Apple Pay Top-Up by *7118" });
    const manual = row({ id: "m", account_id: "mbank", amount: -150, payee: "Revolut", source: "manual" });
    expect(planTransferAutoPairs([inflow, manual]).pairs).toHaveLength(0);
  });
});

describe("etykiety nogi transferu", () => {
  it("payee wg kierunku, kontrahent z banku zostaje w notatce", () => {
    expect(transferLegPayee(-1, "mBank")).toBe("Transfer → mBank");
    expect(transferLegPayee(1, undefined)).toBe("Transfer ← konto");
    expect(transferLegMemo({ payee: "GRZEGORZ BĄCOL", memo: null })).toBe("GRZEGORZ BĄCOL");
    expect(transferLegMemo({ payee: "GRZEGORZ BĄCOL", memo: "Przelew własny" })).toBe("GRZEGORZ BĄCOL · Przelew własny");
    expect(transferLegMemo({ payee: "Transfer → X", memo: "" })).toBeNull();
  });
});

describe("planTransferAutoPairs — mapa końcówek kart", () => {
  const names = new Map([
    ["mbank", "mBank eKonto"],
    ["bonea", "BONEA"],
    ["revolut", "Revult"],
  ]);
  const topUp = (id: string, amount: number, date: string, last4 = "7118") =>
    row({ id, account_id: "revolut", amount, date, payee: `Apple Pay Top-Up by *${last4}` });

  it("uczy się końcówki z pary top-up ↔ obciążenie i w tym samym biegu oznacza kolejny top-up tej karty", () => {
    const paired = topUp("tu1", 150, "2026-12-01");
    const charge = row({ id: "ch1", account_id: "mbank", amount: -150, date: "2026-12-03", payee: "REVOLUT**7118*" });
    const lonely = topUp("tu2", 300, "2026-12-07");
    const plan = planTransferAutoPairs([paired, charge, lonely], { accountNames: names });
    expect(plan.pairs.map(([a, b]) => [a.id, b.id])).toEqual([["ch1", "tu1"]]);
    expect(plan.learnedCards).toEqual([{ last4: "7118", accountId: "mbank" }]);
    expect(plan.halves.map((half) => half.id)).toEqual(["tu2"]);
  });

  it("top-up z końcówką z mapy bez drugiej nogi staje się połówką transferu z konta karty", () => {
    const lonely = topUp("tu", 300, "2026-12-07");
    const plan = planTransferAutoPairs([lonely], { accountNames: names, cardAccounts: new Map([["7118", "mbank"]]) });
    expect(plan.pairs).toHaveLength(0);
    expect(plan.halves).toHaveLength(1);
    const half = plan.halves[0]!;
    expect(half.id).toBe("tu");
    expect(half.row).toEqual({
      transfer_account_id: "mbank",
      category_id: null,
      payee: "Transfer ← mBank eKonto",
      memo: "Apple Pay Top-Up by *7118",
    });
    expect("transfer_id" in half.row).toBe(false);
    expect(half.revert).toMatchObject({ transfer_account_id: null, payee: "Apple Pay Top-Up by *7118" });
  });

  it("połówkę top-upu dopina do obciążenia karty, które przyszło później, w oknie zasileń (nie tylko 3 dni)", () => {
    const half = row({
      id: "tu",
      account_id: "revolut",
      amount: 300,
      date: "2026-12-07",
      payee: "Transfer ← mBank eKonto",
      memo: "Apple Pay Top-Up by *7118",
      transfer_account_id: "mbank",
    });
    const charge = row({ id: "ch", account_id: "mbank", amount: -300, date: "2026-12-12", payee: "REVOLUT**7118*" });
    // Zakup tego samego dnia o tej samej kwocie na eKoncie nie jest drugą nogą top-upu.
    const shop = row({ id: "sh", account_id: "mbank", amount: -300, date: "2026-12-07", payee: "IKEA", category_id: "home" });
    const plan = planTransferAutoPairs([half, charge, shop], { accountNames: names });
    expect(plan.pairs.map(([a, b]) => [a.id, b.id])).toEqual([["ch", "tu"]]);
    const [legOut, legIn] = plan.pairs[0]!;
    expect(legOut.row.transfer_id).toBeTruthy();
    expect(legOut.row.transfer_id).toBe(legIn.row.transfer_id);
    expect(legOut.row).toMatchObject({ transfer_account_id: "revolut", payee: "Transfer → Revult", memo: "REVOLUT**7118*" });
    expect(plan.halves).toHaveLength(0);
    // Zwykły przelew-połówka nadal ma okno 3 dni.
    const ibanHalf = row({ id: "h", account_id: "bonea", amount: -500, date: "2026-12-01", transfer_account_id: "mbank" });
    const late = row({ id: "l", account_id: "mbank", amount: 500, date: "2026-12-06", payee: "BONEA GRZEGORZ B" });
    expect(planTransferAutoPairs([ibanHalf, late], { accountNames: names }).pairs).toHaveLength(0);
  });

  it("top-up z nieznaną końcówką i jedno inne konto bankowe → transfer z tego konta", () => {
    const lonely = topUp("tu", 300, "2026-12-07", "9999");
    const mbankShop = row({ id: "m1", account_id: "mbank", amount: -45.5, date: "2026-12-06", payee: "ZABKA" });
    const cashManual = row({ id: "c1", account_id: "cash", amount: -20, date: "2026-12-06", payee: "Bazar", source: "manual" });
    const plan = planTransferAutoPairs([lonely, mbankShop, cashManual], { accountNames: names });
    expect(plan.pairs).toHaveLength(0);
    expect(plan.halves.map((half) => [half.id, half.row.transfer_account_id, half.row.payee])).toEqual([
      ["tu", "mbank", "Transfer ← mBank eKonto"],
    ]);
    // Top-up bez końcówki w opisie też jest przelewem własnym.
    const bare = row({ id: "b", account_id: "revolut", amount: 50, date: "2026-12-08", payee: "Top-Up" });
    expect(planTransferAutoPairs([bare, mbankShop], { accountNames: names }).halves.map((h) => h.id)).toEqual(["b"]);
  });

  it("kilka kont bankowych: najczęstsze dotychczasowe źródło zasileń; bez historii lub przy remisie zostaje przychodem z oznaczeniem", () => {
    const lonely = topUp("tu", 300, "2026-12-07", "9999");
    const mbankShop = row({ id: "m1", account_id: "mbank", amount: -45.5, date: "2026-12-06", payee: "ZABKA" });
    const boneaShop = row({ id: "b1", account_id: "bonea", amount: -12, date: "2026-12-06", payee: "ORLEN" });
    const noHistory = planTransferAutoPairs([lonely, mbankShop, boneaShop], { accountNames: names });
    expect(noHistory.halves).toHaveLength(0);
    expect(needsCardTopUpSource(lonely)).toBe(true);

    // Dawniej sparowane zasilenie z eKonta (pełny transfer) przeważa szalę.
    const oldIn = row({
      id: "oi",
      account_id: "revolut",
      amount: 150,
      date: "2026-11-02",
      payee: "Transfer ← mBank eKonto",
      memo: "Apple Pay Top-Up by *7118",
      transfer_id: "t-old",
      transfer_account_id: "mbank",
    });
    const oldOut = row({
      id: "oo",
      account_id: "mbank",
      amount: -150,
      date: "2026-11-03",
      payee: "Transfer → Revult",
      memo: "REVOLUT**7118*",
      transfer_id: "t-old",
      transfer_account_id: "revolut",
    });
    const withHistory = planTransferAutoPairs([lonely, mbankShop, boneaShop, oldIn, oldOut], { accountNames: names });
    expect(withHistory.halves.map((half) => [half.id, half.row.transfer_account_id])).toEqual([["tu", "mbank"]]);
    expect(needsCardTopUpSource({ ...lonely, transfer_account_id: "mbank" })).toBe(false);

    expect(guessTopUpSource("revolut", new Set(["revolut", "mbank", "bonea"]), new Map([["mbank", 2], ["bonea", 2]]))).toBeNull();
    expect(guessTopUpSource("revolut", new Set(["revolut"]), new Map())).toBeNull();
  });

  it("kolejność źródła: mapa kart przed domyślnym kontem rodziny, domyślne przed heurystyką", () => {
    const known = topUp("k", 100, "2026-12-05", "7118");
    const unknown = topUp("u", 200, "2026-12-06", "9999");
    const mbankShop = row({ id: "m1", account_id: "mbank", amount: -45.5, date: "2026-12-06", payee: "ZABKA" });
    const plan = planTransferAutoPairs([known, unknown, mbankShop], {
      accountNames: names,
      cardAccounts: new Map([["7118", "mbank"]]),
      defaultTopUpAccount: "bonea",
    });
    expect(plan.halves.map((half) => [half.id, half.row.transfer_account_id])).toEqual([
      ["k", "mbank"],
      ["u", "bonea"],
    ]);
  });

  it("nie zgaduje bez podstaw: ręczny wpis, zwrot ze sklepu, konflikt końcówek bez przewagi konta", () => {
    const manual = { ...topUp("tu3", 100, "2026-12-05"), source: "manual" };
    const shop = row({ id: "sh", account_id: "revolut", amount: 100, date: "2026-12-05", payee: "Zwrot ZABKA *7118" });
    const mbankShop = row({ id: "m1", account_id: "mbank", amount: -45.5, date: "2026-12-06", payee: "ZABKA" });
    const plan = planTransferAutoPairs([manual, shop, mbankShop], { accountNames: names, cardAccounts: new Map([["7118", "mbank"]]) });
    expect(plan.pairs).toHaveLength(0);
    expect(plan.halves).toHaveLength(0);

    // Ta sama końcówka nauczona dla dwóch kont w jednym biegu — bez wpisu do mapy,
    // a przy remisie źródeł (po jednym zasileniu z każdego) bez połówki.
    const tuA = topUp("a", 150, "2026-12-01");
    const chA = row({ id: "ca", account_id: "mbank", amount: -150, date: "2026-12-02", payee: "REVOLUT**7118*" });
    const tuB = topUp("b", 250, "2026-12-01");
    const chB = row({ id: "cb", account_id: "bonea", amount: -250, date: "2026-12-02", payee: "Revolut" });
    const lonely = topUp("c", 300, "2026-12-07");
    const conflict = planTransferAutoPairs([tuA, chA, tuB, chB, lonely], { accountNames: names });
    expect(conflict.pairs).toHaveLength(2);
    expect(conflict.learnedCards).toEqual([]);
    expect(conflict.halves).toHaveLength(0);
    // Nauka sprzeczna z mapą rodziny nie zmienia mapy; samotny top-up idzie do jedynego innego konta bankowego.
    const vsMap = planTransferAutoPairs([tuA, chA, lonely], { accountNames: names, cardAccounts: new Map([["7118", "bonea"]]) });
    expect(vsMap.learnedCards).toEqual([]);
    expect(vsMap.halves.map((half) => [half.id, half.row.transfer_account_id])).toEqual([["c", "mbank"]]);
  });

  it("źle zgadnięte konto: obciążenie karty na innym koncie dopina się i poprawia konto, mapa uczy się właściwego", () => {
    const guessed = row({
      id: "tu",
      account_id: "revolut",
      amount: 300,
      date: "2026-12-07",
      payee: "Transfer ← mBank eKonto",
      memo: "Apple Pay Top-Up by *7118",
      transfer_account_id: "mbank",
    });
    const charge = row({ id: "ch", account_id: "bonea", amount: -300, date: "2026-12-09", payee: "Revolut" });
    const mbankShop = row({ id: "m1", account_id: "mbank", amount: -300, date: "2026-12-07", payee: "IKEA" });
    const plan = planTransferAutoPairs([guessed, charge, mbankShop], { accountNames: names });
    expect(plan.pairs.map(([a, b]) => [a.id, b.id])).toEqual([["ch", "tu"]]);
    expect(plan.pairs[0]![1].row).toMatchObject({ transfer_account_id: "bonea", payee: "Transfer ← BONEA" });
    expect(plan.learnedCards).toEqual([{ last4: "7118", accountId: "bonea" }]);
    // Zwykła połówka po IBAN-ie nie szuka poza wskazanym kontem.
    const ibanHalf = row({ id: "h", account_id: "bonea", amount: -500, date: "2026-12-01", transfer_account_id: "mbank" });
    const elsewhere = row({ id: "e", account_id: "cash", amount: 500, date: "2026-12-01" });
    expect(planTransferAutoPairs([ibanHalf, elsewhere], { accountNames: names }).pairs).toHaveLength(0);
  });
});

describe("pairOwnTransfers — zapis połówek i nauka mapy", () => {
  type Written = { table: string; id: string | null; row: Record<string, unknown> };

  function fakeSupabase(
    transactions: AutoPairTx[],
    accounts: Array<Record<string, unknown>>,
    family: Record<string, unknown> = { card_topup_account_id: null }
  ) {
    const writes: Written[] = [];
    const supabase = {
      from: (table: string) => ({
        select: (columns?: string) => {
          const chain = {
            eq: () => chain,
            order: () => chain,
            limit: async () => ({ data: transactions, error: null }),
            then: undefined as unknown,
          };
          if (table === "families") {
            return { eq: () => ({ maybeSingle: async () => ({ data: family, error: null }) }) };
          }
          // accounts: select(...).eq(...) kończy się bezpośrednio wynikiem
          if (table === "accounts") {
            return {
              eq: async () => ({
                data: columns?.includes("card_endings") ? accounts : accounts.map(({ id, name }) => ({ id, name })),
                error: null,
              }),
            };
          }
          return chain;
        },
        insert: async (row: Record<string, unknown>) => {
          writes.push({ table: `${table}+`, id: String(row.id), row });
          return { error: null };
        },
        delete: () => ({
          eq: (_col: string, id: string) => ({
            eq: async () => {
              writes.push({ table: `${table}-`, id, row: {} });
              return { error: null };
            },
          }),
        }),
        update: (row: Record<string, unknown>) => ({
          eq: (_col: string, id: string) => ({
            eq: () => ({
              // transactions: updateTransferRow kończy łańcuch select().single()
              select: () => ({
                single: async () => {
                  writes.push({ table, id, row });
                  return { data: { id }, error: null };
                },
              }),
              // accounts: rememberCardEndings czeka na sam łańcuch
              then: (resolve: (value: { error: null }) => void) => {
                writes.push({ table, id, row });
                resolve({ error: null });
              },
            }),
          }),
        }),
      }),
    };
    return { supabase, writes };
  }

  it("oznacza top-upy z mapy, paruje pary i dopisuje nauczoną końcówkę przy koncie", async () => {
    const names = [
      { id: "mbank", name: "mBank eKonto", card_endings: null },
      { id: "revolut", name: "Revult", card_endings: null },
    ];
    const tuOld = row({ id: "tu1", account_id: "revolut", amount: 150, date: "2026-11-20", payee: "Apple Pay Top-Up by *7118" });
    const chOld = row({ id: "ch1", account_id: "mbank", amount: -150, date: "2026-11-22", payee: "REVOLUT**7118*" });
    const tu5 = row({ id: "tu5", account_id: "revolut", amount: 100, date: "2026-12-05", payee: "Apple Pay Top-Up by *7118" });
    const tu7 = row({ id: "tu7", account_id: "revolut", amount: 300, date: "2026-12-07", payee: "Apple Pay Top-Up by *7118" });
    const { supabase, writes } = fakeSupabase([tu7, tu5, chOld, tuOld], names);
    const result = await pairOwnTransfers(supabase as unknown as Parameters<typeof pairOwnTransfers>[0], "fam");
    expect(result).toEqual({ paired: 3, cardTopUps: 2, errors: [] });
    const byId = new Map(writes.map((w) => [`${w.table}:${w.id}`, w.row]));
    expect(byId.get("transactions:tu5")).toMatchObject({ transfer_account_id: "mbank", payee: "Transfer ← mBank eKonto" });
    expect(byId.get("transactions:tu7")).toMatchObject({ transfer_account_id: "mbank", memo: "Apple Pay Top-Up by *7118" });
    expect(byId.get("transactions:tu1")?.transfer_id).toBeTruthy();
    expect(byId.get("accounts:mbank")).toEqual({ card_endings: ["7118"] });
  });

  it("domyślne konto zasileń rodziny (families.card_topup_account_id) działa bez mapy i bez historii", async () => {
    const accounts = [
      { id: "mbank", name: "mBank eKonto", card_endings: null },
      { id: "bonea", name: "BONEA", card_endings: null },
      { id: "revolut", name: "Revult", card_endings: null },
    ];
    const tu = row({ id: "tu", account_id: "revolut", amount: 300, date: "2026-12-07", payee: "Apple Pay Top-Up by *7118" });
    const m = row({ id: "m", account_id: "mbank", amount: -10, date: "2026-12-07", payee: "ZABKA" });
    const b = row({ id: "b", account_id: "bonea", amount: -10, date: "2026-12-07", payee: "ORLEN" });
    const { supabase, writes } = fakeSupabase([tu, m, b], accounts, { card_topup_account_id: "bonea" });
    const result = await pairOwnTransfers(supabase as unknown as Parameters<typeof pairOwnTransfers>[0], "fam");
    expect(result).toEqual({ paired: 1, cardTopUps: 1, errors: [] });
    // Najpierw wypłata z konta zasilającego, potem wpływ spięty z nią tym samym transfer_id.
    expect(writes).toEqual([
      { table: "transactions+", id: expect.any(String), row: expect.objectContaining({ account_id: "bonea", amount: -300 }) },
      { table: "transactions", id: "tu", row: expect.objectContaining({ transfer_account_id: "bonea", payee: "Transfer ← BONEA" }) },
    ]);
    expect(writes[1]!.row.transfer_id).toBe(writes[0]!.row.transfer_id);
  });
});

describe("wypłata od razu przy zasileniu kartą", () => {
  const names = new Map([
    ["mbank", "mBank eKonto"],
    ["revolut", "Revult"],
  ]);
  const options = { accountNames: names, cardAccounts: new Map([["7118", "mbank"]]) };
  const history = row({ id: "h", account_id: "mbank", amount: -10, date: "2026-12-01", payee: "ZABKA" });
  const inflow = row({ id: "tu", account_id: "revolut", amount: 2200, date: "2026-12-21", payee: "Apple Pay Top-Up by *7118" });

  it("dopisuje wypłatę z konta karty", () => {
    const plan = planTransferAutoPairs([inflow, history], options);
    expect(plan.halves[0]!.pendingDebit!.row).toMatchObject({ account_id: "mbank", amount: -2200, date: "2026-12-21" });
  });

  it("nie rusza salda ustawionego ręcznie po zasileniu ani historii sprzed wyciągu", () => {
    const adjusted = row({ id: "adj", account_id: "mbank", amount: 5, date: "2026-12-21", payee: BALANCE_ADJUSTMENT_PAYEE });
    expect(planTransferAutoPairs([inflow, history, adjusted], options).halves[0]!.pendingDebit).toBeUndefined();
    const later = { ...history, date: "2026-12-22" };
    expect(planTransferAutoPairs([inflow, later], options).halves[0]!.pendingDebit).toBeUndefined();
  });

  it("zastępuje dopisaną wypłatę prawdziwym obciążeniem z banku, bez dubla", () => {
    const first = planTransferAutoPairs([inflow, history], options).halves[0]!;
    const debit = first.pendingDebit!;
    const placeholder = row({ ...debit.row, transfer_id: debit.transferId } as Partial<AutoPairTx> as AutoPairTx);
    const paired = { ...inflow, ...first.row, transfer_id: debit.transferId } as AutoPairTx;
    const real = row({ id: "real", account_id: "mbank", amount: -2200, date: "2026-12-23", payee: "REVOLUT**7118*" });
    const waiting = planTransferAutoPairs([paired, placeholder, history], options);
    expect([waiting.confirmed.length, waiting.halves.length]).toEqual([0, 0]);
    const plan = planTransferAutoPairs([paired, placeholder, history, real], options);
    expect(plan.confirmed).toHaveLength(1);
    expect(plan.confirmed[0]!.removeId).toBe(debit.row.id);
    expect(plan.confirmed[0]!.debit.row).toMatchObject({ transfer_id: debit.transferId, transfer_account_id: "revolut" });
    expect(plan.pairs).toHaveLength(0);
  });
});

describe("shouldRescanTransfers", () => {
  it("przepuszcza raz na okres per rodzina", () => {
    resetRescanThrottle();
    const t0 = 1_000_000;
    expect(shouldRescanTransfers("fam", t0)).toBe(true);
    expect(shouldRescanTransfers("fam", t0 + 60_000)).toBe(false);
    expect(shouldRescanTransfers("other", t0 + 60_000)).toBe(true);
    expect(shouldRescanTransfers("fam", t0 + TRANSFER_RESCAN_INTERVAL_MS)).toBe(true);
    resetRescanThrottle();
  });
});
