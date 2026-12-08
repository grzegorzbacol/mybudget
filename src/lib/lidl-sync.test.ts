import { describe, expect, it, vi } from "vitest";
import {
  isLidlSyncFresh,
  loadFamilyStartDate,
  pickLidlSyncUser,
  recategorizeLidlReceipts,
  syncAllLidlIntegrations,
  type LidlSyncClient,
} from "./lidl-sync";

vi.mock("./lidl-categorize", () => ({
  categorizeLidlItemNames: vi.fn(async () =>
    new Map([
      ["Mleko", "cat-food"],
      ["Piwo", "cat-alco"],
    ])
  ),
}));

type Desc = {
  table: string;
  op: string;
  payload?: unknown;
  filters: Array<{ method: string; args: unknown[] }>;
  mode?: "single" | "maybeSingle";
};

type Respond = (desc: Desc) => { data: unknown; error: { message: string } | null };

/** Minimalny fałszywy klient Supabase zgodny z LidlSyncClient. */
function makeFakeClient(respond: Respond): LidlSyncClient {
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
        single: () => {
          desc.mode = "single";
          return { then: resolve };
        },
        maybeSingle: () => {
          desc.mode = "maybeSingle";
          return { then: resolve };
        },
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
  return { from } as unknown as LidlSyncClient;
}

function filterValue(desc: Desc, method: string, column: string): unknown {
  const hit = desc.filters.find((f) => f.method === method && f.args[0] === column);
  return hit?.args[1];
}

describe("isLidlSyncFresh", () => {
  const now = new Date("2026-12-07T12:00:00Z");
  it("is stale without last_sync_at or with garbage", () => {
    expect(isLidlSyncFresh(null, 12, now)).toBe(false);
    expect(isLidlSyncFresh("wczoraj", 12, now)).toBe(false);
  });
  it("is fresh within the window and stale outside it", () => {
    expect(isLidlSyncFresh("2026-12-07T06:00:00Z", 12, now)).toBe(true);
    expect(isLidlSyncFresh("2026-12-06T23:00:00Z", 12, now)).toBe(false);
    expect(isLidlSyncFresh("2026-12-07T00:00:00Z", 12, now)).toBe(false);
  });
});

describe("loadFamilyStartDate", () => {
  it("returns the family's start date", async () => {
    const client = makeFakeClient((desc) =>
      desc.table === "families"
        ? { data: { start_date: "2026-12-08" }, error: null }
        : { data: null, error: null }
    );
    expect(await loadFamilyStartDate(client, "fam-1")).toBe("2026-12-08");
  });

  it("is null when unset or when the column is missing", async () => {
    const unset = makeFakeClient(() => ({ data: { start_date: null }, error: null }));
    expect(await loadFamilyStartDate(unset, "fam-1")).toBeNull();

    const missing = makeFakeClient(() => ({
      data: null,
      error: { message: "column families.start_date does not exist" },
    }));
    expect(await loadFamilyStartDate(missing, "fam-1")).toBeNull();
  });
});

describe("pickLidlSyncUser", () => {
  it("prefers the owner over earlier members", async () => {
    const client = makeFakeClient(() => ({
      data: [
        { user_id: "user-member", role: "member" },
        { user_id: "user-owner", role: "owner" },
      ],
      error: null,
    }));
    expect(await pickLidlSyncUser(client, "fam-1")).toBe("user-owner");
  });
  it("falls back to the first member and to null", async () => {
    const withMembers = makeFakeClient(() => ({
      data: [{ user_id: "user-a", role: "member" }],
      error: null,
    }));
    expect(await pickLidlSyncUser(withMembers, "fam-1")).toBe("user-a");
    const empty = makeFakeClient(() => ({ data: [], error: null }));
    expect(await pickLidlSyncUser(empty, "fam-1")).toBeNull();
  });
});

describe("syncAllLidlIntegrations", () => {
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("accounts.lidl.com")) {
      return new Response(
        JSON.stringify({ access_token: "at-1", refresh_token: "rt-new" }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (url.includes("/tickets?pageNumber=")) {
      return new Response(JSON.stringify({ tickets: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`Nieoczekiwany URL w teście: ${url}`);
  };

  it("iterates families, rotates the token and touches last_sync_at", async () => {
    const updates: Desc[] = [];
    const client = makeFakeClient((desc) => {
      if (desc.table === "family_integrations" && desc.op === "select") {
        if (desc.payload === "family_id") {
          return { data: [{ family_id: "fam-1" }], error: null };
        }
        return {
          data: {
            credentials: { refresh_token: "rt-old", country: "PL", language: "pl" },
            account_id: "acc-1",
            last_sync_at: null,
          },
          error: null,
        };
      }
      if (desc.table === "family_members") {
        return { data: [{ user_id: "user-owner", role: "owner" }], error: null };
      }
      if (desc.op === "update") {
        updates.push(desc);
        return { data: null, error: null };
      }
      return { data: [], error: null };
    });

    const outcome = await syncAllLidlIntegrations({ supabase: client, fetchImpl });
    expect("families" in outcome).toBe(true);
    if (!("families" in outcome)) return;
    expect(outcome.families).toHaveLength(1);
    expect(outcome.families[0].familyId).toBe("fam-1");
    expect(outcome.families[0].result).toMatchObject({
      imported: 0,
      skipped: 0,
      errors: [],
      tokenRotated: true,
    });

    // Rotacja refresh tokenu zapisana z jawnym filtrem po family_id.
    const tokenUpdate = updates.find(
      (desc) =>
        (desc.payload as { credentials?: { refresh_token?: string } })?.credentials
          ?.refresh_token === "rt-new"
    );
    expect(tokenUpdate).toBeDefined();
    expect(filterValue(tokenUpdate!, "eq", "family_id")).toBe("fam-1");

    // last_sync_at odświeżony również przy zerze nowych paragonów.
    const touch = updates.find(
      (desc) => typeof (desc.payload as { last_sync_at?: unknown })?.last_sync_at === "string"
    );
    expect(touch).toBeDefined();
    expect(filterValue(touch!, "eq", "family_id")).toBe("fam-1");
  });

  it("reports a family without members instead of failing the run", async () => {
    const client = makeFakeClient((desc) => {
      if (desc.table === "family_integrations" && desc.payload === "family_id") {
        return { data: [{ family_id: "fam-empty" }], error: null };
      }
      if (desc.table === "family_members") {
        return { data: [], error: null };
      }
      return { data: [], error: null };
    });
    const outcome = await syncAllLidlIntegrations({ supabase: client, fetchImpl });
    if (!("families" in outcome)) throw new Error("expected families");
    expect(outcome.families).toHaveLength(1);
    expect(outcome.families[0].result).toMatchObject({ status: 500 });
  });

  it("returns the listing error", async () => {
    const client = makeFakeClient(() => ({ data: null, error: { message: "boom" } }));
    const outcome = await syncAllLidlIntegrations({ supabase: client, fetchImpl });
    expect(outcome).toEqual({ error: "boom" });
  });
});

describe("recategorizeLidlReceipts", () => {
  const RECEIPT_HTML = `<pre><span class="purchase_list">
<span id="l1" class="article" data-art-description="Mleko">Mleko</span>
<span id="l2" class="article" data-art-description="Mleko">              1 * 10.00 10.00 A</span>
<span id="l3" class="article" data-art-description="Piwo">Piwo</span>
<span id="l4" class="article" data-art-description="Piwo">               1 * 5.00 5.00 A</span>
</span></pre>`;

  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("accounts.lidl.com")) {
      return new Response(JSON.stringify({ access_token: "at-1", refresh_token: "rt-new" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/tickets/ext-1")) {
      return new Response(
        JSON.stringify({
          id: "ext-1",
          date: "2026-12-01T10:00:00",
          totalAmount: 15,
          htmlPrintedReceipt: RECEIPT_HTML,
          store: { name: "Katowice" },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    throw new Error(`Nieoczekiwany URL w teście: ${url}`);
  };

  it("adds splits and the dominant envelope to existing transactions, skipping ones with splits", async () => {
    const writes: Desc[] = [];
    const client = makeFakeClient((desc) => {
      if (desc.table === "family_integrations" && desc.op === "select") {
        return {
          data: {
            credentials: { refresh_token: "rt-old", country: "PL", language: "pl" },
            account_id: "acc-1",
            last_sync_at: null,
          },
          error: null,
        };
      }
      if (desc.table === "imported_receipts" && desc.op === "select") {
        return {
          data: [
            { external_id: "ext-1", transaction_id: "tx-1" },
            { external_id: "ext-2", transaction_id: "tx-2" },
          ],
          error: null,
        };
      }
      if (desc.table === "transaction_category_splits" && desc.op === "select") {
        return { data: [{ transaction_id: "tx-2" }], error: null };
      }
      if (desc.table === "budget_categories") {
        return {
          data: [
            { id: "cat-food", name: "Żywność" },
            { id: "cat-alco", name: "Alkohol" },
          ],
          error: null,
        };
      }
      if (desc.op === "update" || desc.op === "insert" || desc.op === "delete") {
        writes.push(desc);
        return { data: null, error: null };
      }
      return { data: [], error: null };
    });

    const outcome = await recategorizeLidlReceipts({
      supabase: client,
      familyId: "fam-1",
      fetchImpl,
    });
    expect(outcome).toEqual({ updated: 1, skipped: 1, errors: [] });

    const categoryUpdate = writes.find(
      (desc) => desc.table === "transactions" && desc.op === "update"
    );
    expect(categoryUpdate?.payload).toEqual({ category_id: "cat-food" });
    expect(filterValue(categoryUpdate!, "eq", "id")).toBe("tx-1");

    const splitInsert = writes.find(
      (desc) => desc.table === "transaction_category_splits" && desc.op === "insert"
    );
    expect(splitInsert?.payload).toEqual([
      expect.objectContaining({ transaction_id: "tx-1", category_id: "cat-food", amount: 10 }),
      expect.objectContaining({ transaction_id: "tx-1", category_id: "cat-alco", amount: 5 }),
    ]);
  });
});
