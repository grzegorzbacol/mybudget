import { describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import {
  CASH_CONFIRM_DAYS,
  flagUnconfirmedLidlReceipts,
  isPendingReleased,
  matchOpenPending,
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
  function makeStore(seed: { transactions?: Row[]; receipts?: Row[] } = {}) {
    const tables: Record<string, Row[]> = {
      transactions: (seed.transactions ?? []).map((row) => ({ ...row })),
      imported_receipts: (seed.receipts ?? []).map((row) => ({ ...row })),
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
        return { data: null, error: null };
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
