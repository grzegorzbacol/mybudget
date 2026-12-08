import { describe, expect, it } from "vitest";
import { CASH_CONFIRM_DAYS, flagUnconfirmedLidlReceipts, type BankSyncClient } from "./enable-banking-sync";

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
      for (const method of ["eq", "in", "gte", "not", "order", "limit", "select"]) {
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
