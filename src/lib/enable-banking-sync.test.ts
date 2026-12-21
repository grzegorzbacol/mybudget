import { describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import {
  CASH_CONFIRM_DAYS,
  flagUnconfirmedLidlReceipts,
  isPendingReleased,
  matchOpenPending,
  matchUnclearedManual,
  syncBankTransactions,
  type BankSyncClient,
  type OpenPending,
} from "./enable-banking-sync";

type Desc = {
  table: string;
  op: string;
  payload?: unknown;
  filters: Array<{ method: string; args: unknown[] }>;
};

type Respond = (desc: Desc) => { data: unknown; error: { message: string } | null };

/** Minimalny fałszywy klient Supabase — ten sam wzorzec co w lidl-sync.test.ts. */
function makeFakeClient(respond: Respond): BankSyncClient {
  const from = (table: string) => {
    const make = (op: string, payload?: unknown) => {
      const desc: Desc = { table, op, payload, filters: [] };
      const resolve = (onFulfilled?: unknown, onRejected?: unknown) =>
        Promise.resolve(respond(desc)).then(
          onFulfilled as (value: unknown) => unknown,
          onRejected as (reason: unknown) => unknown
        );
      const chain: Record<string, unknown> = {
        then: resolve,
        single: () => ({ then: resolve }),
        maybeSingle: () => ({ then: resolve }),
      };
      for (const method of ["eq", "in", "gte", "like", "not", "order", "limit", "select"]) {
        chain[method] = (...args: unknown[]) => {
          desc.filters.push({ method, args });
          return chain;
        };
      }
      return chain;
    };
    return {
      select: (columns?: string) => make("select", columns),
      insert: (row: unknown) => make("insert", row),
      update: (row: unknown) => make("update", row),
      upsert: (row: unknown) => make("upsert", row),
      delete: () => make("delete"),
    };
  };
  return { from } as unknown as BankSyncClient;
}

function filterValue(desc: Desc, method: string, column: string): unknown {
  const hit = desc.filters.find((f) => f.method === method && f.args[0] === column);
  return hit?.args[1];
}

describe("flagUnconfirmedLidlReceipts", () => {
  // Dzień synchronizacji; paragon "stary" przekroczył okres oczekiwania na bank.
  const now = new Date("2026-12-08T12:00:00Z");
  const oldDate = "2026-12-01"; // > CASH_CONFIRM_DAYS temu
  const freshDate = "2026-12-07"; // wciąż w okresie oczekiwania

  function respondWith(overrides: Partial<Record<string, Respond>> = {}): {
    client: BankSyncClient;
    writes: Desc[];
  } {
    const writes: Desc[] = [];
    const client = makeFakeClient((desc) => {
      if (desc.op === "update") {
        writes.push(desc);
        return { data: null, error: null };
      }
      const custom = overrides[desc.table];
      if (custom) return custom(desc);
      if (desc.table === "family_integrations") {
        return {
          data: { credentials: { refresh_token: "rt" }, account_id: "acc-lidl", last_sync_at: null },
          error: null,
        };
      }
      if (desc.table === "transactions") {
        return {
          data: [
            { id: "tx-old", date: oldDate },
            { id: "tx-fresh", date: freshDate },
            { id: "tx-manual", date: oldDate },
            { id: "tx-confirmed", date: oldDate },
          ],
          error: null,
        };
      }
      if (desc.table === "imported_receipts") {
        const provider = filterValue(desc, "eq", "provider");
        if (provider === "lidl_plus") {
          // tx-manual nie jest paragonem; tx-fresh odpadł już po dacie.
          return {
            data: [{ transaction_id: "tx-old" }, { transaction_id: "tx-confirmed" }],
            error: null,
          };
        }
        // Wpisy dedupe banku: tx-confirmed ma pokrycie w banku.
        return { data: [{ transaction_id: "tx-confirmed" }], error: null };
      }
      return { data: [], error: null };
    });
    return { client, writes };
  }

  it("oznacza stary paragon bez pokrycia w banku, pomijając potwierdzone, świeże i ręczne wpisy", async () => {
    const { client, writes } = respondWith();
    const outcome = await flagUnconfirmedLidlReceipts({
      supabase: client,
      familyId: "fam-1",
      mappedAccountIds: ["acc-lidl", "acc-revolut"],
      dateFrom: "2026-11-25",
      now,
    });
    expect(outcome).toEqual({ flagged: 1, errors: [] });
    expect(writes).toHaveLength(1);
    expect(writes[0].table).toBe("transactions");
    expect(writes[0].payload).toEqual({ payment_unconfirmed: true });
    expect(filterValue(writes[0], "in", "id")).toEqual(["tx-old"]);
    expect(filterValue(writes[0], "eq", "family_id")).toBe("fam-1");
  });

  it("przenosi paragon bez pokrycia w banku na konto gotówkowe", async () => {
    const { client, writes } = respondWith({
      accounts: () => ({
        data: [
          { id: "acc-lidl", name: "Revolut", type: "checking" },
          { id: "acc-named", name: "Gotówka w domu", type: "checking" },
          { id: "acc-cash", name: "Portfel", type: "cash" },
        ],
        error: null,
      }),
    });
    const outcome = await flagUnconfirmedLidlReceipts({
      supabase: client,
      familyId: "fam-1",
      mappedAccountIds: ["acc-lidl"],
      dateFrom: "2026-11-25",
      now,
    });
    expect(outcome).toEqual({ flagged: 1, errors: [] });
    expect(writes[0].payload).toEqual({ account_id: "acc-cash", payment_unconfirmed: false });
    expect(filterValue(writes[0], "in", "id")).toEqual(["tx-old"]);
  });

  it("rozpoznaje konto gotówkowe po nazwie", async () => {
    const { client, writes } = respondWith({
      accounts: () => ({ data: [{ id: "acc-named", name: "Gotówka", type: "checking" }], error: null }),
    });
    await flagUnconfirmedLidlReceipts({
      supabase: client,
      familyId: "fam-1",
      mappedAccountIds: ["acc-lidl"],
      dateFrom: "2026-11-25",
      now,
    });
    expect(writes[0].payload).toEqual({ account_id: "acc-named", payment_unconfirmed: false });
  });

  it("nic nie robi, gdy konto paragonów nie jest zmapowane na bank", async () => {
    const { client, writes } = respondWith();
    const outcome = await flagUnconfirmedLidlReceipts({
      supabase: client,
      familyId: "fam-1",
      mappedAccountIds: ["acc-revolut"],
      dateFrom: "2026-11-25",
      now,
    });
    expect(outcome).toEqual({ flagged: 0, errors: [] });
    expect(writes).toHaveLength(0);
  });

  it("nic nie robi, gdy okno synchronizacji jest młodsze niż okres oczekiwania", async () => {
    const { client, writes } = respondWith();
    const dateFrom = new Date(now.getTime() - (CASH_CONFIRM_DAYS - 1) * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const outcome = await flagUnconfirmedLidlReceipts({
      supabase: client,
      familyId: "fam-1",
      mappedAccountIds: ["acc-lidl"],
      dateFrom,
      now,
    });
    expect(outcome).toEqual({ flagged: 0, errors: [] });
    expect(writes).toHaveLength(0);
  });

  it("zgłasza błąd zapisu (np. brak kolumny przed migracją) zamiast go połykać", async () => {
    const writes: Desc[] = [];
    const client = makeFakeClient((desc) => {
      if (desc.op === "update") {
        writes.push(desc);
        return { data: null, error: { message: "column transactions.payment_unconfirmed does not exist" } };
      }
      if (desc.table === "family_integrations") {
        return {
          data: { credentials: { refresh_token: "rt" }, account_id: "acc-lidl", last_sync_at: null },
          error: null,
        };
      }
      if (desc.table === "transactions") {
        return { data: [{ id: "tx-old", date: oldDate }], error: null };
      }
      if (desc.table === "imported_receipts") {
        const provider = filterValue(desc, "eq", "provider");
        return provider === "lidl_plus"
          ? { data: [{ transaction_id: "tx-old" }], error: null }
          : { data: [], error: null };
      }
      return { data: [], error: null };
    });
    const outcome = await flagUnconfirmedLidlReceipts({
      supabase: client,
      familyId: "fam-1",
      mappedAccountIds: ["acc-lidl"],
      dateFrom: "2026-11-25",
      now,
    });
    expect(outcome.flagged).toBe(0);
    expect(outcome.errors[0]).toContain("payment_unconfirmed");
  });
});

describe("blokady (transakcje oczekujące)", () => {
  const open = (partial: Partial<OpenPending>): OpenPending => ({
    externalId: "c1:pdng:x",
    id: "tx-1",
    date: "2026-12-09",
    amount: -100,
    transfer: false,
    used: false,
    ...partial,
  });

  it("dopasowuje księgowanie do blokady o tej samej kwocie, najbliższej datą", () => {
    const far = open({ id: "far", date: "2026-12-01" });
    const near = open({ id: "near", date: "2026-12-09" });
    expect(matchOpenPending([far, near], { amount: -100, date: "2026-12-11" })?.id).toBe("near");
    expect(matchOpenPending([near], { amount: -100.01, date: "2026-12-11" })).toBeNull();
    // Blokada starsza niż 14 dni przed księgowaniem albo już zużyta nie pasuje.
    expect(matchOpenPending([open({ date: "2026-11-20" })], { amount: -100, date: "2026-12-11" })).toBeNull();
    expect(matchOpenPending([open({ used: true })], { amount: -100, date: "2026-12-11" })).toBeNull();
  });

  it("uznaje blokadę za zwolnioną tylko, gdy bank mógł ją jeszcze pokazać albo jest przeterminowana", () => {
    const listed = new Set(["c1:pdng:x"]);
    const none = new Set<string>();
    expect(isPendingReleased(open({}), listed, "2026-12-05", "2026-12-10")).toBe(false);
    expect(isPendingReleased(open({}), none, "2026-12-05", "2026-12-10")).toBe(true);
    expect(isPendingReleased(open({ used: true }), none, "2026-12-05", "2026-12-10")).toBe(false);
    // Starsza niż okno pobierania: bank jej nie odda, choć może wciąż wisieć.
    expect(isPendingReleased(open({ date: "2026-12-03" }), none, "2026-12-05", "2026-12-10")).toBe(false);
    expect(isPendingReleased(open({ date: "2026-11-20" }), none, "2026-12-05", "2026-12-10")).toBe(true);
  });
});

describe("syncBankTransactions — blokady", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const config = { appId: "app-1", privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
  const now = new Date("2026-12-10T12:00:00Z");
  type Row = Record<string, unknown>;

  /** Pamięciowa baza: tylko tabele i filtry, których używa synchronizacja banku. */
  function makeStore(seed: { transactions?: Row[]; receipts?: Row[]; connections?: Row[]; accounts?: Row[] } = {}) {
    const tables: Record<string, Row[]> = {
      transactions: (seed.transactions ?? []).map((row) => ({ ...row })),
      imported_receipts: (seed.receipts ?? []).map((row) => ({ ...row })),
      accounts: (seed.accounts ?? []).map((row) => ({ ...row })),
      family_integrations: [
        {
          family_id: "fam",
          provider: "enable_banking",
          last_sync_at: "2026-12-09T12:00:00Z",
          credentials: {
            connections: seed.connections ?? [
              { id: "c1", aspsp_name: "mBank", session_id: "s1", account_map: { "uid-1": "acc-mbank" } },
            ],
          },
        },
      ],
      families: [{ id: "fam", start_date: null }],
    };
    let seq = 0;
    const matches = (row: Row, desc: Desc) =>
      desc.filters.every(({ method, args }) => {
        const [column, a, b] = args as [string, unknown, unknown];
        const value = row[column];
        if (method === "eq") return value === a;
        if (method === "in") return (a as unknown[]).includes(value);
        if (method === "gte") return String(value) >= String(a);
        if (method === "like") return String(value).startsWith(String(a).replace(/%$/, ""));
        if (method === "not") return a === "is" ? value != null : value !== b;
        return true;
      });
    const client = makeFakeClient((desc) => {
      const rows = (tables[desc.table] ??= []);
      if (desc.op === "insert") {
        const row = { id: `new-${(seq += 1)}`, ...(desc.payload as Row) };
        rows.push(row);
        return { data: row, error: null };
      }
      const hit = rows.filter((row) => matches(row, desc));
      if (desc.op === "update") {
        hit.forEach((row) => Object.assign(row, desc.payload as Row));
        return { data: hit[0] ?? null, error: null };
      }
      if (desc.op === "delete") {
        tables[desc.table] = rows.filter((row) => !hit.includes(row));
        return { data: null, error: null };
      }
      const single = desc.table === "family_integrations" || desc.table === "families";
      return { data: single ? (hit[0] ?? null) : hit, error: null };
    });
    return { client, tables };
  }

  const bankReturns = (transactions: Row[]): typeof fetch =>
    async () => new Response(JSON.stringify({ transactions }), { status: 200 });
  const bankTx = (status: string, extra: Row = {}): Row => ({
    entry_reference: status === "BOOK" ? "ref-booked" : "ref-hold",
    transaction_amount: { amount: "100.00", currency: "PLN" },
    credit_debit_indicator: "DBIT",
    status,
    transaction_date: "2026-12-09",
    creditor: { name: "Revolut" },
    ...extra,
  });
  const run = (client: BankSyncClient, fetchImpl: typeof fetch) =>
    syncBankTransactions({ supabase: client, familyId: "fam", userId: "user-1", config, fetchImpl, now });

  const openHold = {
    transactions: [
      { id: "tx-hold", family_id: "fam", account_id: "acc-mbank", date: "2026-12-09", amount: -100, cleared: false, category_id: "cat-1" },
    ],
    receipts: [
      { family_id: "fam", provider: "enable_banking", external_id: "c1:pdng:ref-hold", transaction_id: "tx-hold" },
    ],
  };

  it("importuje blokadę jako niezaksięgowaną i nie dubluje jej przy kolejnym biegu", async () => {
    const { client, tables } = makeStore();
    const first = await run(client, bankReturns([bankTx("PDNG")]));
    expect(first).toMatchObject({ pending: 1, imported: 0, errors: [] });
    expect(tables.transactions).toHaveLength(1);
    expect(tables.transactions[0]).toMatchObject({ amount: -100, cleared: false, account_id: "acc-mbank" });
    expect(tables.imported_receipts[0]).toMatchObject({ external_id: "c1:pdng:ref-hold" });

    const second = await run(client, bankReturns([bankTx("PDNG")]));
    expect(second).toMatchObject({ pending: 0, released: 0 });
    expect(tables.transactions).toHaveLength(1);
  });

  it("po zaksięgowaniu potwierdza tę samą transakcję zamiast dodawać drugą", async () => {
    const { client, tables } = makeStore(openHold);
    const result = await run(client, bankReturns([bankTx("BOOK", { booking_date: "2026-12-10" })]));
    expect(result).toMatchObject({ confirmed: 1, imported: 0, released: 0, errors: [] });
    expect(tables.transactions).toHaveLength(1);
    // Koperta i data blokady zostają; znika tylko status oczekującej.
    expect(tables.transactions[0]).toMatchObject({ id: "tx-hold", cleared: true, category_id: "cat-1", date: "2026-12-09" });
    expect(tables.imported_receipts.map((row) => row.external_id).sort()).toEqual([
      "c1:pdngdone:ref-hold",
      "c1:ref-booked",
    ]);

    // Bank przez chwilę pokazuje i blokadę, i księgowanie — nic nie przybywa.
    const again = await run(
      client,
      bankReturns([bankTx("BOOK", { booking_date: "2026-12-10" }), bankTx("PDNG")])
    );
    expect(again).toMatchObject({ pending: 0, confirmed: 0, imported: 0 });
    expect(tables.transactions).toHaveLength(1);
  });

  it("usuwa blokadę zwolnioną przez bank, ale zostawia nogę przelewu własnego", async () => {
    const released = makeStore(openHold);
    expect(await run(released.client, bankReturns([]))).toMatchObject({ released: 1, errors: [] });
    expect(released.tables.transactions).toHaveLength(0);
    expect(released.tables.imported_receipts).toHaveLength(0);

    const transfer = makeStore({
      transactions: [{ ...openHold.transactions[0], transfer_id: "tr-1" }],
      receipts: openHold.receipts,
    });
    expect(await run(transfer.client, bankReturns([]))).toMatchObject({ released: 0 });
    expect(transfer.tables.transactions).toHaveLength(1);
    expect(transfer.tables.imported_receipts[0]).toMatchObject({ external_id: "c1:pdngdone:ref-hold" });
  });
});

describe("syncBankTransactions — ręczne wpisy nierozliczone", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const config = { appId: "app-1", privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
  const now = new Date("2026-12-10T12:00:00Z");
  type Row = Record<string, unknown>;

  function makeStore(seed: { transactions?: Row[]; receipts?: Row[] } = {}) {
    const tables: Record<string, Row[]> = {
      transactions: (seed.transactions ?? []).map((row) => ({ ...row })),
      imported_receipts: (seed.receipts ?? []).map((row) => ({ ...row })),
      accounts: [],
      family_integrations: [
        {
          family_id: "fam",
          provider: "enable_banking",
          last_sync_at: "2026-12-09T12:00:00Z",
          credentials: {
            connections: [{ id: "c1", aspsp_name: "mBank", session_id: "s1", account_map: { "uid-1": "acc-mbank" } }],
          },
        },
      ],
      families: [{ id: "fam", start_date: null }],
    };
    let seq = 0;
    const matches = (row: Row, desc: Desc) =>
      desc.filters.every(({ method, args }) => {
        const [column, a, b] = args as [string, unknown, unknown];
        const value = row[column];
        if (method === "eq") return value === a;
        if (method === "in") return (a as unknown[]).includes(value);
        if (method === "gte") return String(value) >= String(a);
        if (method === "like") return String(value).startsWith(String(a).replace(/%$/, ""));
        if (method === "not") return a === "is" ? value != null : value !== b;
        return true;
      });
    const client = makeFakeClient((desc) => {
      const rows = (tables[desc.table] ??= []);
      if (desc.op === "insert") {
        const row = { id: `new-${(seq += 1)}`, ...(desc.payload as Row) };
        rows.push(row);
        return { data: row, error: null };
      }
      const hit = rows.filter((row) => matches(row, desc));
      if (desc.op === "update") {
        hit.forEach((row) => Object.assign(row, desc.payload as Row));
        return { data: hit[0] ?? null, error: null };
      }
      if (desc.op === "delete") {
        tables[desc.table] = rows.filter((row) => !hit.includes(row));
        return { data: null, error: null };
      }
      const single = desc.table === "family_integrations" || desc.table === "families";
      return { data: single ? (hit[0] ?? null) : hit, error: null };
    });
    return { client, tables };
  }

  const bankReturns = (transactions: Row[]): typeof fetch =>
    async () => new Response(JSON.stringify({ transactions }), { status: 200 });
  const bankTx = (status: string, extra: Row = {}): Row => ({
    entry_reference: status === "BOOK" ? "ref-booked" : "ref-hold",
    transaction_amount: { amount: "300.00", currency: "PLN" },
    credit_debit_indicator: "DBIT",
    status,
    transaction_date: "2026-12-09",
    creditor: { name: "Revolut" },
    ...extra,
  });
  const run = (client: BankSyncClient, fetchImpl: typeof fetch) =>
    syncBankTransactions({ supabase: client, familyId: "fam", userId: "user-1", config, fetchImpl, now });

  /** Przelew wpisany ręcznie 7 gru (bez odhaczenia „rozliczone”), noga transferu. */
  const manualLeg: Row = {
    id: "tx-manual",
    family_id: "fam",
    account_id: "acc-mbank",
    date: "2026-12-07",
    amount: -300,
    cleared: false,
    source: "manual",
    payee: "Transfer → Revolut",
    transfer_id: "tr-1",
  };

  it("zaksięgowana transakcja potwierdza ręczny wpis zamiast dołożyć kopię", async () => {
    const { client, tables } = makeStore({ transactions: [manualLeg] });
    const result = await run(client, bankReturns([bankTx("BOOK")]));
    expect(result).toMatchObject({ reconciled: 1, imported: 0, confirmed: 0, errors: [] });
    expect(tables.transactions).toHaveLength(1);
    expect(tables.transactions[0]).toMatchObject({ id: "tx-manual", cleared: true, transfer_id: "tr-1", date: "2026-12-07" });
    expect(tables.imported_receipts).toEqual([
      expect.objectContaining({ external_id: "c1:ref-booked", transaction_id: "tx-manual" }),
    ]);

    // Kolejny bieg: wpis już potwierdzony, bank nic nie dokłada.
    const again = await run(client, bankReturns([bankTx("BOOK")]));
    expect(again).toMatchObject({ reconciled: 0, imported: 0, skipped: 1 });
    expect(tables.transactions).toHaveLength(1);
  });

  it("blokada z banku przejmuje ręczny wpis, a księgowanie go domyka", async () => {
    const { client, tables } = makeStore({ transactions: [manualLeg] });
    const hold = await run(client, bankReturns([bankTx("PDNG")]));
    expect(hold).toMatchObject({ reconciled: 1, pending: 0, imported: 0, errors: [] });
    expect(tables.transactions).toHaveLength(1);
    expect(tables.imported_receipts[0]).toMatchObject({ external_id: "c1:pdng:ref-hold", transaction_id: "tx-manual" });

    const booked = await run(client, bankReturns([bankTx("BOOK", { booking_date: "2026-12-10" })]));
    expect(booked).toMatchObject({ confirmed: 1, reconciled: 0, imported: 0 });
    expect(tables.transactions).toHaveLength(1);
    expect(tables.transactions[0]).toMatchObject({ id: "tx-manual", cleared: true });
  });

  it("rozliczony wpis ręczny, inna kwota, korekta salda ani odległa data nie łapią się na potwierdzenie", async () => {
    const { client, tables } = makeStore({
      transactions: [
        { ...manualLeg, id: "tx-cleared", cleared: true },
        { ...manualLeg, id: "tx-other", amount: -299.99 },
        { ...manualLeg, id: "tx-adjust", payee: "Korekta salda", transfer_id: null },
        { ...manualLeg, id: "tx-far", date: "2026-12-01" },
      ],
    });
    const result = await run(client, bankReturns([bankTx("BOOK")]));
    expect(result).toMatchObject({ reconciled: 0, imported: 1 });
    expect(tables.transactions).toHaveLength(5);
    expect(tables.transactions.filter((row) => row.id === "tx-far")[0]).toMatchObject({ cleared: false });
  });

  it("matchUnclearedManual: okno symetryczne ±3 dni, wygrywa najbliższa data", () => {
    const open = (patch: Partial<OpenPending>): OpenPending => ({
      externalId: "",
      id: "m",
      date: "2026-12-07",
      amount: -300,
      transfer: false,
      used: false,
      ...patch,
    });
    const before = open({ id: "before", date: "2026-12-07" });
    const after = open({ id: "after", date: "2026-12-11" });
    expect(matchUnclearedManual([before, after], { amount: -300, date: "2026-12-10" })?.id).toBe("after");
    expect(matchUnclearedManual([open({ date: "2026-12-13" })], { amount: -300, date: "2026-12-10" })?.id).toBe("m");
    expect(matchUnclearedManual([open({ date: "2026-12-14" })], { amount: -300, date: "2026-12-10" })).toBeNull();
    expect(matchUnclearedManual([open({ date: "2026-12-06" })], { amount: -300, date: "2026-12-10" })).toBeNull();
    expect(matchUnclearedManual([open({ used: true })], { amount: -300, date: "2026-12-07" })).toBeNull();
  });
});

describe("syncBankTransactions — wiersze z importu CSV", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const config = { appId: "app-1", privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
  const now = new Date("2026-12-10T12:00:00Z");
  type Row = Record<string, unknown>;

  function makeStore(seed: { transactions?: Row[]; receipts?: Row[] } = {}) {
    const tables: Record<string, Row[]> = {
      transactions: (seed.transactions ?? []).map((row) => ({ ...row })),
      imported_receipts: (seed.receipts ?? []).map((row) => ({ ...row })),
      accounts: [],
      family_integrations: [
        {
          family_id: "fam",
          provider: "enable_banking",
          last_sync_at: "2026-12-09T12:00:00Z",
          credentials: {
            connections: [
              { id: "c1", aspsp_name: "Revolut", session_id: "s1", account_map: { "uid-rev": "acc-revolut" } },
            ],
          },
        },
      ],
      families: [{ id: "fam", start_date: null }],
    };
    let seq = 0;
    const matches = (row: Row, desc: Desc) =>
      desc.filters.every(({ method, args }) => {
        const [column, a, b] = args as [string, unknown, unknown];
        const value = row[column];
        if (method === "eq") return value === a;
        if (method === "in") return (a as unknown[]).includes(value);
        if (method === "gte") return String(value) >= String(a);
        if (method === "like") return String(value).startsWith(String(a).replace(/%$/, ""));
        if (method === "not") return a === "is" ? value != null : value !== b;
        return true;
      });
    const client = makeFakeClient((desc) => {
      const rows = (tables[desc.table] ??= []);
      if (desc.op === "insert") {
        const row = { id: `new-${(seq += 1)}`, ...(desc.payload as Row) };
        rows.push(row);
        return { data: row, error: null };
      }
      const hit = rows.filter((row) => matches(row, desc));
      if (desc.op === "update") {
        hit.forEach((row) => Object.assign(row, desc.payload as Row));
        return { data: hit[0] ?? null, error: null };
      }
      if (desc.op === "delete") {
        tables[desc.table] = rows.filter((row) => !hit.includes(row));
        return { data: null, error: null };
      }
      const single = desc.table === "family_integrations" || desc.table === "families";
      return { data: single ? (hit[0] ?? null) : hit, error: null };
    });
    return { client, tables };
  }

  const bankReturns = (transactions: Row[]): typeof fetch =>
    async () => new Response(JSON.stringify({ transactions }), { status: 200 });
  const run = (client: BankSyncClient, fetchImpl: typeof fetch) =>
    syncBankTransactions({ supabase: client, familyId: "fam", userId: "user-1", config, fetchImpl, now });

  /** Wiersz wstawiony przez import CSV Revoluta sprzed poprawki parsera: odbiorca „Import CSV", data zlecenia. */
  const csvRow = (patch: Row): Row => ({
    family_id: "fam",
    account_id: "acc-revolut",
    source: "import",
    cleared: true,
    payee: "Import CSV",
    memo: "Import CSV",
    category_id: null,
    transfer_id: null,
    ...patch,
  });
  const incoming = (ref: string, amount: string, date: string, extra: Row = {}): Row => ({
    entry_reference: ref,
    transaction_amount: { amount, currency: "PLN" },
    credit_debit_indicator: "CRDT",
    status: "BOOK",
    booking_date: date,
    ...extra,
  });

  it("CSV +32,89 zł 5 gru i +300 zł 3 gru: bank (5 i 7 gru) potwierdza wiersze z pliku zamiast dołożyć kopie", async () => {
    const { client, tables } = makeStore({
      transactions: [
        csvRow({ id: "tx-csv-a", date: "2026-12-05", amount: 32.89 }),
        csvRow({ id: "tx-csv-b", date: "2026-12-03", amount: 300 }),
        // Wiersz z pliku z prawdziwym odbiorcą i kopertą — bank go nie nadpisuje.
        csvRow({ id: "tx-csv-c", date: "2026-12-05", amount: -87.43, payee: "Lidl", memo: "Import Revolut (CARD_PAYMENT)", category_id: "cat-food" }),
      ],
    });
    const bank = [
      incoming("ref-a", "32.89", "2026-12-05", { debtor: { name: "GRZEGORZ JACEK BACOL" } }),
      incoming("ref-b", "300.00", "2026-12-07", { remittance_information: ["Apple Pay Top-Up by *7118"] }),
      incoming("ref-c", "87.43", "2026-12-06", { credit_debit_indicator: "DBIT", creditor: { name: "LIDL SP. Z O.O." } }),
      // Nowa operacja bez odpowiednika w pliku — wchodzi normalnie.
      incoming("ref-d", "50.00", "2026-12-09", { credit_debit_indicator: "DBIT", creditor: { name: "Zabka" } }),
    ];
    const result = await run(client, bankReturns(bank));
    expect(result).toMatchObject({ imported: 1, fileDuplicates: 3, reconciled: 0, duplicates: 0, errors: [] });
    expect(tables.transactions).toHaveLength(4);
    const byId = new Map(tables.transactions.map((row) => [row.id, row]));
    expect(byId.get("tx-csv-a")).toMatchObject({ payee: "GRZEGORZ JACEK BACOL", date: "2026-12-05", amount: 32.89 });
    expect(byId.get("tx-csv-b")).toMatchObject({
      payee: "Apple Pay Top-Up by *7118",
      memo: "Apple Pay Top-Up by *7118",
      date: "2026-12-03",
      amount: 300,
    });
    expect(byId.get("tx-csv-c")).toMatchObject({ payee: "Lidl", memo: "Import Revolut (CARD_PAYMENT)", category_id: "cat-food" });
    expect(tables.imported_receipts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ external_id: "c1:ref-a", transaction_id: "tx-csv-a" }),
        expect.objectContaining({ external_id: "c1:ref-b", transaction_id: "tx-csv-b" }),
        expect.objectContaining({ external_id: "c1:ref-c", transaction_id: "tx-csv-c" }),
        expect.objectContaining({ external_id: "c1:ref-d", transaction_id: expect.stringMatching(/^new-/) }),
      ])
    );

    // Kolejny bieg: wszystko znane po identyfikatorze, nic nie dochodzi.
    const again = await run(client, bankReturns(bank));
    expect(again).toMatchObject({ imported: 0, fileDuplicates: 0, skipped: 4 });
    expect(tables.transactions).toHaveLength(4);
  });

  it("pięć dni różnicy albo inna kwota to już nie ta sama operacja; wiersz z pliku już powiązany z bankiem nie łapie drugiej", async () => {
    const { client, tables } = makeStore({
      transactions: [
        csvRow({ id: "tx-far", date: "2026-12-02", amount: 300 }),
        csvRow({ id: "tx-other", date: "2026-12-07", amount: 299.99 }),
        csvRow({ id: "tx-linked", date: "2026-12-07", amount: 120 }),
      ],
      receipts: [{ family_id: "fam", provider: "enable_banking", external_id: "c1:old", transaction_id: "tx-linked" }],
    });
    const result = await run(
      client,
      bankReturns([incoming("ref-b", "300.00", "2026-12-07"), incoming("ref-e", "120.00", "2026-12-08")])
    );
    expect(result).toMatchObject({ imported: 2, fileDuplicates: 0, errors: [] });
    expect(tables.transactions).toHaveLength(5);
    expect(tables.transactions.find((row) => row.id === "tx-far")).toMatchObject({ payee: "Import CSV" });
  });

  it("blokada z banku przejmuje wiersz z pliku, a jej zaksięgowanie go domyka bez kopii", async () => {
    const { client, tables } = makeStore({
      transactions: [csvRow({ id: "tx-csv-b", date: "2026-12-03", amount: 300 })],
    });
    const hold = await run(client, bankReturns([incoming("ref-hold", "300.00", "2026-12-07", { status: "PDNG" })]));
    expect(hold).toMatchObject({ fileDuplicates: 1, pending: 0, imported: 0, errors: [] });
    expect(tables.transactions).toHaveLength(1);
    expect(tables.imported_receipts[0]).toMatchObject({ external_id: "c1:pdng:ref-hold", transaction_id: "tx-csv-b" });

    const booked = await run(client, bankReturns([incoming("ref-hold", "300.00", "2026-12-07")]));
    expect(booked).toMatchObject({ confirmed: 1, fileDuplicates: 0, imported: 0 });
    expect(tables.transactions).toHaveLength(1);
    expect(tables.transactions[0]).toMatchObject({ id: "tx-csv-b", cleared: true });
  });
});

describe("syncBankTransactions — saldo według banku", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const config = { appId: "app-1", privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
  const now = new Date("2026-12-10T12:00:00Z");
  type Row = Record<string, unknown>;

  function makeStore(accounts: Row[]) {
    const tables: Record<string, Row[]> = {
      transactions: [],
      imported_receipts: [],
      accounts: accounts.map((row) => ({ ...row })),
      family_integrations: [
        {
          family_id: "fam",
          provider: "enable_banking",
          last_sync_at: "2026-12-09T12:00:00Z",
          credentials: {
            connections: [{ id: "c1", aspsp_name: "mBank", session_id: "s1", account_map: { "uid-1": "acc-mbank" } }],
          },
        },
      ],
      families: [{ id: "fam", start_date: null }],
    };
    const matches = (row: Row, desc: Desc) =>
      desc.filters.every(({ method, args }) => {
        const [column, a] = args as [string, unknown];
        if (method === "eq") return row[column] === a;
        if (method === "in") return (a as unknown[]).includes(row[column]);
        return true;
      });
    const client = makeFakeClient((desc) => {
      const rows = (tables[desc.table] ??= []);
      if (desc.op === "insert") {
        const row = { id: `new-${rows.length + 1}`, ...(desc.payload as Row) };
        rows.push(row);
        return { data: row, error: null };
      }
      const hit = rows.filter((row) => matches(row, desc));
      if (desc.op === "update") {
        hit.forEach((row) => Object.assign(row, desc.payload as Row));
        return { data: hit[0] ?? null, error: null };
      }
      if (desc.op === "delete") return { data: null, error: null };
      const single = desc.table === "family_integrations" || desc.table === "families";
      return { data: single ? (hit[0] ?? null) : hit, error: null };
    });
    return { client, tables };
  }

  const bank = (balances: Row[] | null): typeof fetch =>
    async (input) => {
      const url = String(typeof input === "string" ? input : (input as Request).url);
      if (url.includes("/balances")) {
        return balances
          ? new Response(JSON.stringify({ balances }), { status: 200 })
          : new Response(JSON.stringify({ message: "nope" }), { status: 500 });
      }
      return new Response(JSON.stringify({ transactions: [] }), { status: 200 });
    };
  const run = (client: BankSyncClient, fetchImpl: typeof fetch) =>
    syncBankTransactions({ supabase: client, familyId: "fam", userId: "user-1", config, fetchImpl, now });

  it("porównuje dostępne środki z rejestrem i zapisuje saldo banku przy koncie", async () => {
    const { client, tables } = makeStore([{ id: "acc-mbank", family_id: "fam", name: "eKonto", balance: 1000 }]);
    const result = await run(
      client,
      bank([
        { balance_type: "CLBD", balance_amount: { amount: "1100.00", currency: "PLN" } },
        { balance_type: "ITAV", balance_amount: { amount: "1050.25", currency: "PLN" } },
      ])
    );
    expect("error" in result).toBe(false);
    if ("error" in result) return;
    expect(result.errors).toEqual([]);
    expect(result.balanceMismatches).toBe(1);
    expect(result.balances).toEqual([
      {
        accountId: "acc-mbank",
        accountName: "eKonto",
        bankBalance: 1050.25,
        balanceType: "ITAV",
        ledgerBalance: 1000,
        diff: 50.25,
        stored: true,
      },
    ]);
    expect(tables.accounts[0]).toMatchObject({
      bank_balance: 1050.25,
      bank_balance_type: "ITAV",
      bank_balance_at: now.toISOString(),
    });
  });

  it("zgodne saldo → zero rozjazdów; błąd endpointu sald nie psuje syncu", async () => {
    const same = makeStore([{ id: "acc-mbank", family_id: "fam", name: "eKonto", balance: 1000 }]);
    const ok = await run(same.client, bank([{ balance_type: "CLBD", balance_amount: { amount: "1000.004", currency: "PLN" } }]));
    expect(ok).toMatchObject({ balanceMismatches: 0, errors: [] });
    expect("balances" in ok && ok.balances[0]).toMatchObject({ diff: 0, balanceType: "CLBD" });

    const failing = makeStore([{ id: "acc-mbank", family_id: "fam", name: "eKonto", balance: 1000 }]);
    const result = await run(failing.client, bank(null));
    expect(result).toMatchObject({ balances: [], balanceMismatches: 0, errors: [], accountsSynced: 1 });
    expect(failing.tables.accounts[0]).not.toHaveProperty("bank_balance");
  });
});

describe("syncBankTransactions — przelewy własne", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const config = { appId: "app-1", privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
  const now = new Date("2026-12-10T12:00:00Z");
  type Row = Record<string, unknown>;
  const IBAN_MBANK = "PL11114020040000300201355387";
  const IBAN_BONEA = "PL22109010140000071219812874";

  const twoAccounts: Row[] = [
    {
      id: "c1",
      aspsp_name: "mBank",
      session_id: "s1",
      accounts: [
        { uid: "uid-1", iban: IBAN_MBANK, name: "eKonto", currency: "PLN" },
        { uid: "uid-2", iban: IBAN_BONEA, name: "BONEA", currency: "PLN" },
      ],
      account_map: { "uid-1": "acc-mbank", "uid-2": "acc-bonea" },
    },
  ];
  const accounts: Row[] = [
    { id: "acc-mbank", family_id: "fam", name: "mBank eKonto" },
    { id: "acc-bonea", family_id: "fam", name: "BONEA" },
  ];

  function makeStore(seed: { transactions?: Row[]; receipts?: Row[] } = {}) {
    const tables: Record<string, Row[]> = {
      transactions: (seed.transactions ?? []).map((row) => ({ ...row })),
      imported_receipts: (seed.receipts ?? []).map((row) => ({ ...row })),
      accounts: accounts.map((row) => ({ ...row })),
      family_integrations: [
        {
          family_id: "fam",
          provider: "enable_banking",
          last_sync_at: "2026-12-09T12:00:00Z",
          credentials: { connections: twoAccounts },
        },
      ],
      families: [{ id: "fam", start_date: null }],
    };
    let seq = 0;
    const matches = (row: Row, desc: Desc) =>
      desc.filters.every(({ method, args }) => {
        const [column, a, b] = args as [string, unknown, unknown];
        const value = row[column];
        if (method === "eq") return value === a;
        if (method === "in") return (a as unknown[]).includes(value);
        if (method === "gte") return String(value) >= String(a);
        if (method === "like") return String(value).startsWith(String(a).replace(/%$/, ""));
        if (method === "not") return a === "is" ? value != null : value !== b;
        return true;
      });
    const client = makeFakeClient((desc) => {
      const rows = (tables[desc.table] ??= []);
      if (desc.op === "insert") {
        const row = { id: `new-${(seq += 1)}`, ...(desc.payload as Row) };
        rows.push(row);
        return { data: row, error: null };
      }
      const hit = rows.filter((row) => matches(row, desc));
      if (desc.op === "update") {
        hit.forEach((row) => Object.assign(row, desc.payload as Row));
        return { data: hit[0] ?? null, error: null };
      }
      if (desc.op === "delete") {
        tables[desc.table] = rows.filter((row) => !hit.includes(row));
        return { data: null, error: null };
      }
      const single = desc.table === "family_integrations" || desc.table === "families";
      return { data: single ? (hit[0] ?? null) : hit, error: null };
    });
    return { client, tables };
  }

  /** Bank oddaje inny zestaw transakcji dla każdego konta (uid w ścieżce). */
  const bankByAccount = (byUid: Record<string, Row[]>): typeof fetch =>
    async (input) => {
      const url = String(typeof input === "string" ? input : (input as Request).url);
      const uid = Object.keys(byUid).find((key) => url.includes(`/accounts/${key}/`)) ?? "";
      return new Response(JSON.stringify({ transactions: byUid[uid] ?? [] }), { status: 200 });
    };
  const run = (client: BankSyncClient, fetchImpl: typeof fetch) =>
    syncBankTransactions({ supabase: client, familyId: "fam", userId: "user-1", config, fetchImpl, now });

  const outgoing: Row = {
    entry_reference: "ref-out",
    transaction_amount: { amount: "9000.00", currency: "PLN" },
    credit_debit_indicator: "DBIT",
    status: "BOOK",
    transaction_date: "2026-12-10",
    creditor: { name: "GRZEGORZ BĄCOL" },
    creditor_account: { iban: IBAN_MBANK },
  };
  const incoming: Row = {
    entry_reference: "ref-in",
    transaction_amount: { amount: "9000.00", currency: "PLN" },
    credit_debit_indicator: "CRDT",
    status: "BOOK",
    transaction_date: "2026-12-10",
    debtor: { name: "BONEA GRZEGORZ BĄCOL" },
    debtor_account: { iban: IBAN_BONEA },
  };

  it("przelew między własnymi kontami wchodzi jako jeden transfer, nie wydatek + przychód", async () => {
    const { client, tables } = makeStore();
    const result = await run(client, bankByAccount({ "uid-1": [incoming], "uid-2": [outgoing] }));
    expect("error" in result).toBe(false);
    if ("error" in result) return;
    expect(result.imported).toBe(2);
    expect(result.transfersPaired).toBe(1);
    expect(result.errors).toEqual([]);

    const legs = tables.transactions;
    expect(legs).toHaveLength(2);
    const out = legs.find((row) => row.account_id === "acc-bonea")!;
    const inn = legs.find((row) => row.account_id === "acc-mbank")!;
    expect(out).toMatchObject({
      amount: -9000,
      transfer_account_id: "acc-mbank",
      category_id: null,
      payee: "Transfer → mBank eKonto",
      memo: "GRZEGORZ BĄCOL",
    });
    expect(inn).toMatchObject({ amount: 9000, transfer_account_id: "acc-bonea", payee: "Transfer ← BONEA" });
    expect(out.transfer_id).toBeTruthy();
    expect(inn.transfer_id).toBe(out.transfer_id);
  });

  it("naprawia starą historię: dwa luźne wiersze z importu stają się transferem", async () => {
    const { client, tables } = makeStore({
      transactions: [
        { id: "old-out", family_id: "fam", account_id: "acc-bonea", date: "2026-11-02", amount: -2500, payee: "GRZEGORZ BĄCOL", source: "import", category_id: "cat-x" },
        { id: "old-in", family_id: "fam", account_id: "acc-mbank", date: "2026-11-03", amount: 2500, payee: "BONEA GRZEGORZ B", source: "import", category_id: null },
        { id: "salary", family_id: "fam", account_id: "acc-mbank", date: "2026-11-10", amount: 8000, payee: "Pracodawca", source: "import", category_id: null },
      ],
    });
    const result = await run(client, bankByAccount({}));
    if ("error" in result) throw new Error(result.error);
    expect(result.transfersPaired).toBe(1);
    const byId = new Map(tables.transactions.map((row) => [row.id, row]));
    expect(byId.get("old-out")).toMatchObject({ transfer_account_id: "acc-mbank", category_id: null, payee: "Transfer → mBank eKonto" });
    expect(byId.get("old-in")).toMatchObject({ transfer_account_id: "acc-bonea", payee: "Transfer ← BONEA" });
    expect(byId.get("old-in")!.transfer_id).toBe(byId.get("old-out")!.transfer_id);
    expect(byId.get("salary")!.payee).toBe("Pracodawca");
    expect(byId.get("salary")!.transfer_id).toBeUndefined();
  });

  it("druga noga z późniejszego biegu dopina się do nogi oznaczonej po IBAN-ie", async () => {
    const { client, tables } = makeStore();
    const first = await run(client, bankByAccount({ "uid-2": [outgoing] }));
    if ("error" in first) throw new Error(first.error);
    expect(first.transfersPaired).toBe(0);
    expect(tables.transactions[0]).toMatchObject({ transfer_account_id: "acc-mbank", payee: "Transfer → mBank eKonto" });
    const halfId = tables.transactions[0]!.transfer_id;

    const second = await run(client, bankByAccount({ "uid-1": [incoming] }));
    if ("error" in second) throw new Error(second.error);
    expect(second.transfersPaired).toBe(1);
    expect(tables.transactions).toHaveLength(2);
    expect(tables.transactions[1]).toMatchObject({ transfer_id: halfId, transfer_account_id: "acc-bonea" });
  });
});

