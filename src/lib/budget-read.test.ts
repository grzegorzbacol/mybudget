import { afterEach, describe, expect, it, vi } from "vitest";
import { activityMapFromAggregates, assembleBudgetMonthData, normalizeBudgetId } from "./budget";
import {
  asBudgetCategories,
  attachRestMonthTotals,
  budgetMonthFromCore,
  coreFromSql,
  ensureFamilyCategories,
  fetchFamilyCategories,
  resetFamilyBudgetCache,
  restFallbackFromSqlMiss,
  type FamilyBudgetCore,
} from "./budget-read";
import { DEFAULT_CATEGORIES } from "./default-categories";
import { unwrapFamily } from "./api-helpers";
import type { Account, BudgetAllocation, BudgetCategory } from "./types";

const category: BudgetCategory = {
  id: "groceries",
  family_id: "fam-1",
  group_name: "Życie",
  name: "Zakupy",
  icon: "🛒",
  color: "#f59e0b",
  sort_order: 0,
  kind: "expense",
};

const account: Account = {
  id: "checking",
  family_id: "fam-1",
  name: "Konto",
  type: "checking",
  balance: 3000,
  currency: "PLN",
  owner_user_id: null,
  created_at: "",
  on_budget: true,
};

const allocation: BudgetAllocation = {
  id: "a1",
  family_id: "fam-1",
  category_id: "groceries",
  year: 2026,
  month: 9,
  allocated: 500,
  activity: 0,
  available: 0,
  rollover: true,
  moved: 0,
};

function core(overrides: Partial<FamilyBudgetCore> = {}): FamilyBudgetCore {
  return {
    categories: [category],
    allocations: [allocation],
    accounts: [account],
    scheduled: [],
    activityMap: activityMapFromAggregates([{ category_id: "groceries", year: 2026, month: 9, activity: -80 }]),
    income: [{ year: 2026, month: 9, amount: 8000 }],
    spending: [{ year: 2026, month: 9, amount: 2100 }],
    uncategorized: [{ year: 2026, month: 9, n: 1 }],
    source: "sql",
    ...overrides,
  };
}

describe("budgetMonthFromCore", () => {
  afterEach(() => {
    resetFamilyBudgetCache();
  });

  it("assembles envelopes from SQL aggregates without raw ledger rows", () => {
    const data = budgetMonthFromCore(core(), 2026, 9);
    expect(data.incomeThisMonth).toBe(8000);
    expect(data.uncategorizedCount).toBe(1);
    expect(data.groups[0].categories[0].activity).toBe(-80);
    expect(data.groups[0].categories[0].assigned).toBe(500);
    expect(data.groups[0].categories[0].available).toBe(420);
    expect(data.readyToAssign).toBe(2580);
    expect(data.plannedIncome).toBe(0);
    expect(data.plannedExpense).toBe(0);
  });

  it("rewinds account balances and card debt to the end of the viewed month", () => {
    const card: Account = {
      ...account,
      id: "cc",
      name: "Karta",
      type: "credit",
      balance: -80,
    };
    const txs = [
      { account_id: "checking", category_id: null, amount: 1000, date: "2026-09-01" },
      { account_id: "cc", category_id: "groceries", amount: -50, date: "2026-09-04" },
      { account_id: "cc", category_id: "groceries", amount: -30, date: "2026-10-04" },
    ];
    const september = budgetMonthFromCore(
      core({
        accounts: [{ ...account, balance: 1000 }, card],
        allocations: [],
        activityMap: activityMapFromAggregates([
          { category_id: "groceries", year: 2026, month: 9, activity: -50 },
          { category_id: "groceries", year: 2026, month: 10, activity: -30 },
        ]),
        income: [{ year: 2026, month: 9, amount: 1000 }],
        spending: [],
        uncategorized: [],
        accountFlows: [
          { account_id: "checking", year: 2026, month: 9, amount: 1000 },
          { account_id: "cc", year: 2026, month: 9, amount: -50 },
          { account_id: "cc", year: 2026, month: 10, amount: -30 },
        ],
        liabilityByMonth: [
          { year: 2026, month: 9, amount: -50 },
          { year: 2026, month: 10, amount: -30 },
        ],
        trackingByMonth: [],
        trackingIncludesCardPayments: false,
        creditLines: txs,
        creditSeparateCashOutflows: false,
      }),
      2026,
      9
    );
    expect(september.onBudgetBalance).toBe(950);
    expect(september.groups[0].categories[0].activity).toBe(-50);
    expect(september.creditCards?.[0]?.debt).toBe(50);
    expect(september.readyToAssign).toBe(1000);

    const october = budgetMonthFromCore(
      core({
        accounts: [{ ...account, balance: 1000 }, card],
        allocations: [],
        activityMap: activityMapFromAggregates([
          { category_id: "groceries", year: 2026, month: 9, activity: -50 },
          { category_id: "groceries", year: 2026, month: 10, activity: -30 },
        ]),
        income: [{ year: 2026, month: 9, amount: 1000 }],
        spending: [],
        uncategorized: [],
        accountFlows: [
          { account_id: "checking", year: 2026, month: 9, amount: 1000 },
          { account_id: "cc", year: 2026, month: 9, amount: -50 },
          { account_id: "cc", year: 2026, month: 10, amount: -30 },
        ],
        liabilityByMonth: [
          { year: 2026, month: 9, amount: -50 },
          { year: 2026, month: 10, amount: -30 },
        ],
        trackingByMonth: [],
        creditLines: txs,
      }),
      2026,
      10
    );
    expect(october.onBudgetBalance).toBe(920);
    expect(october.groups[0].categories[0].activity).toBe(-30);
    expect(october.creditCards?.[0]?.debt).toBe(80);
    expect(october.readyToAssign).toBe(1000);
  });

  it("exposes planned income and expenses from scheduled rules for the month", () => {
    const data = budgetMonthFromCore(
      core({
        scheduled: [
          {
            id: "s-pay",
            family_id: "fam-1",
            account_id: "checking",
            transfer_account_id: null,
            category_id: null,
            amount: 8500,
            payee: "Wynagrodzenie",
            memo: "",
            next_date: "2026-09-10",
            frequency: "monthly",
            end_date: null,
            auto_enter: false,
            enabled: true,
            created_at: "",
          },
          {
            id: "s-rent",
            family_id: "fam-1",
            account_id: "checking",
            transfer_account_id: null,
            category_id: "groceries",
            amount: -2100,
            payee: "Czynsz",
            memo: "",
            next_date: "2026-09-05",
            frequency: "monthly",
            end_date: null,
            auto_enter: false,
            enabled: true,
            created_at: "",
          },
        ],
      }),
      2026,
      9
    );
    expect(data.plannedIncome).toBe(8500);
    expect(data.plannedExpense).toBe(2100);
    expect(data.groups[0].categories[0].upcoming).toBe(2100);
  });

  it("matches assembleBudgetMonthData leftover math", () => {
    const fromCore = budgetMonthFromCore(core(), 2026, 9);
    const assembled = assembleBudgetMonthData({
      year: 2026,
      month: 9,
      categories: [category],
      allocations: [allocation],
      accounts: [account],
      activityMap: activityMapFromAggregates([
        { category_id: "groceries", year: 2026, month: 9, activity: -80 },
      ]),
      incomeThisMonth: 8000,
      uncategorizedCount: 1,
    });
    expect(fromCore.groups).toEqual(assembled.groups);
  });

  it("still builds Żywność rows when SQL returns income kind on every category", () => {
    const data = budgetMonthFromCore(
      core({
        categories: [
          {
            id: "salary",
            family_id: "fam-1",
            group_name: "Przychody",
            name: "Wynagrodzenie",
            icon: "💰",
            color: "#22c55e",
            sort_order: 0,
            kind: "income",
          },
          {
            id: "food",
            family_id: "fam-1",
            group_name: "Żywność",
            name: "Zakupy spożywcze",
            icon: "🛒",
            color: "#f59e0b",
            sort_order: 10,
            kind: "income",
          },
        ],
        income: [{ year: 2026, month: 9, amount: 8808 }],
      }),
      2026,
      9
    );
    expect(data.incomeThisMonth).toBe(8808);
    expect(data.groups.map((g) => g.groupName)).toEqual(["Żywność"]);
    expect(data.groups[0].categories[0].category.id).toBe("food");
  });

  it("shows non-zero Aktywność for a categorized expense from the SQL snapshot", () => {
    const foodId = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
    const core = coreFromSql({
      categories: [
        {
          id: foodId.toUpperCase(),
          family_id: "FAM-1",
          group_name: "Żywność",
          name: "Zakupy spożywcze",
          icon: "🛒",
          color: "#f59e0b",
          sort_order: 10,
          kind: "expense",
        },
      ],
      allocations: [
        {
          id: "a1",
          family_id: "fam-1",
          category_id: foodId,
          year: 2026,
          month: 9,
          allocated: 900,
          activity: 0,
          available: 0,
          rollover: true,
          moved: 0,
        },
      ],
      accounts: [account],
      scheduled: [],
      activity: [{ category_id: foodId, year: 2026, month: 9, activity: -327.4 }],
      income: [{ year: 2026, month: 9, amount: 9800 }],
      spending: [{ year: 2026, month: 9, amount: 327.4 }],
      uncategorized: [],
      splitLines: [],
    });
    const data = budgetMonthFromCore(core, 2026, 9);
    expect(normalizeBudgetId(data.groups[0].categories[0].category.id)).toBe(foodId);
    expect(data.groups[0].categories[0].activity).toBe(-327.4);
    expect(data.groups[0].categories[0].assigned).toBe(900);
    expect(data.groups[0].categories[0].available).toBe(572.6);
  });

  it("puts a SQL expense-category inflow back into the envelope, not into income", () => {
    const refunded = coreFromSql({
      categories: [category],
      allocations: [{ ...allocation, allocated: 50 }],
      accounts: [{ ...account, balance: 970 }],
      scheduled: [],
      activity: [{ category_id: "groceries", year: 2026, month: 9, activity: -50 }],
      income: [{ year: 2026, month: 9, amount: 1020 }],
      spending: [{ year: 2026, month: 9, amount: 50 }],
      uncategorized: [],
      splitLines: [],
      categoryInflows: [{ category_id: "groceries", year: 2026, month: 9, amount: 20 }],
    });
    const data = budgetMonthFromCore(refunded, 2026, 9);
    expect(data.incomeThisMonth).toBe(1000);
    expect(data.groups[0].categories[0].activity).toBe(-30);
    expect(data.groups[0].categories[0].available).toBe(20);
    expect(refunded.spending).toEqual([{ year: 2026, month: 9, amount: 30 }]);

    const paycheck = coreFromSql({
      categories: [{ ...category, id: "salary", name: "Wynagrodzenie", group_name: "Przychody", kind: "income" }],
      allocations: [],
      accounts: [account],
      scheduled: [],
      activity: [],
      income: [{ year: 2026, month: 9, amount: 3253 }],
      spending: [],
      uncategorized: [],
      splitLines: [],
      categoryInflows: [{ category_id: "salary", year: 2026, month: 9, amount: 3253 }],
    });
    expect(budgetMonthFromCore(paycheck, 2026, 9).incomeThisMonth).toBe(3253);
  });

  it("rolls SQL split lines into each envelope instead of leaving parent-only activity", () => {
    const foodId = "11111111-1111-1111-1111-111111111111";
    const funId = "22222222-2222-2222-2222-222222222222";
    const core = coreFromSql({
      categories: [
        {
          id: foodId,
          family_id: "fam-1",
          group_name: "Żywność",
          name: "Zakupy spożywcze",
          icon: "🛒",
          color: "#f59e0b",
          sort_order: 10,
          kind: "expense",
        },
        {
          id: funId,
          family_id: "fam-1",
          group_name: "Żywność",
          name: "Restauracje",
          icon: "🍽️",
          color: "#d97706",
          sort_order: 11,
          kind: "expense",
        },
      ],
      allocations: [
        {
          id: "a1",
          family_id: "fam-1",
          category_id: foodId,
          year: 2026,
          month: 9,
          allocated: 200,
          activity: 0,
          available: 0,
          rollover: true,
          moved: 0,
        },
        {
          id: "a2",
          family_id: "fam-1",
          category_id: funId,
          year: 2026,
          month: 9,
          allocated: 50,
          activity: 0,
          available: 0,
          rollover: true,
          moved: 0,
        },
      ],
      accounts: [account],
      scheduled: [],
      activity: [{ category_id: foodId, year: 2026, month: 9, activity: -100 }],
      income: [],
      spending: [{ year: 2026, month: 9, amount: 100 }],
      uncategorized: [],
      splitLines: [
        {
          transaction_id: "biedronka",
          account_id: "checking",
          parent_category_id: foodId,
          year: 2026,
          month: 9,
          parent_amount: -100,
          split_category_id: foodId,
          split_activity: -70,
        },
        {
          transaction_id: "biedronka",
          account_id: "checking",
          parent_category_id: foodId,
          year: 2026,
          month: 9,
          parent_amount: -100,
          split_category_id: funId,
          split_activity: -30,
        },
      ],
    });
    const data = budgetMonthFromCore(core, 2026, 9);
    const food = data.groups[0].categories.find((row) => row.category.id === foodId)!;
    const fun = data.groups[0].categories.find((row) => row.category.id === funId)!;
    expect(food.activity).toBe(-70);
    expect(fun.activity).toBe(-30);
    expect(food.available).toBe(130);
    expect(fun.available).toBe(20);
  });

  it("drops SQL uncategorized parents that already have envelope splits", () => {
    const core = coreFromSql({
      categories: [category],
      allocations: [allocation],
      accounts: [account],
      scheduled: [],
      activity: [],
      income: [],
      spending: [{ year: 2026, month: 9, amount: 100 }],
      uncategorized: [{ year: 2026, month: 9, n: 1 }],
      splitLines: [
        {
          transaction_id: "receipt",
          account_id: "checking",
          parent_category_id: null,
          year: 2026,
          month: 9,
          parent_amount: -100,
          split_category_id: category.id,
          split_activity: -100,
        },
      ],
    });
    expect(budgetMonthFromCore(core, 2026, 9).uncategorizedCount).toBe(0);
  });

  it("hides the uncategorized banner when transfer markers are missing", () => {
    const core = coreFromSql({
      categories: [category],
      allocations: [allocation],
      accounts: [account],
      scheduled: [],
      activity: [],
      income: [],
      spending: [{ year: 2026, month: 9, amount: 200 }],
      uncategorized: [{ year: 2026, month: 9, n: 1 }],
      splitLines: [],
      transferMarkersMissing: true,
    });
    expect(budgetMonthFromCore(core, 2026, 9).uncategorizedCount).toBe(0);
  });
});

describe("asBudgetCategories", () => {
  it("normalizes PostgREST rows without a ParserError cast", () => {
    expect(asBudgetCategories(null)).toEqual([]);
    expect(asBudgetCategories([{ id: "zyw", family_id: "f1", group_name: "Żywność", name: "Zakupy" }])).toHaveLength(1);
  });
});

describe("fetchFamilyCategories", () => {
  afterEach(() => {
    resetFamilyBudgetCache();
  });

  it("retries without kind when PostgREST schema cache lags", async () => {
    let calls = 0;
    const supabase = {
      from: () => {
        const query: {
          select: (columns: string) => typeof query;
          eq: () => typeof query;
          order: () => typeof query;
          then: (resolve: (value: unknown) => void, reject?: (reason: unknown) => void) => Promise<unknown>;
          _columns?: string;
        } = {
          select: (columns: string) => {
            query._columns = columns;
            return query;
          },
          eq: () => query,
          order: () => query,
          then: (resolve, reject) => {
            calls += 1;
            const result = query._columns?.includes("kind")
              ? { data: null, error: { message: "column budget_categories.kind does not exist" } }
              : {
                  data: [{ id: "zyw", family_id: "f1", group_name: "Żywność", name: "Zakupy" }],
                  error: null,
                };
            return Promise.resolve(result).then(resolve, reject);
          },
        };
        return query;
      },
    };

    const result = await fetchFamilyCategories(supabase as never, "f1");
    expect(result.data).toHaveLength(1);
    expect(result.data[0].name).toBe("Zakupy");
    expect(calls).toBeGreaterThanOrEqual(2);

    const again = await fetchFamilyCategories(supabase as never, "f1");
    expect(again.data).toHaveLength(1);
    expect(calls).toBe(4);
  });

  it("retries without payment_account_id on the live PostgREST schema-cache error", async () => {
    const supabase = {
      from: () => {
        const query: {
          select: (columns: string) => typeof query;
          eq: () => typeof query;
          order: () => typeof query;
          then: (resolve: (value: unknown) => void, reject?: (reason: unknown) => void) => Promise<unknown>;
          _columns?: string;
        } = {
          select: (columns: string) => {
            query._columns = columns;
            return query;
          },
          eq: () => query,
          order: () => query,
          then: (resolve, reject) => {
            const result = query._columns?.includes("payment_account_id")
              ? {
                  data: null,
                  error: {
                    code: "PGRST204",
                    details:
                      "Could not find the 'payment_account_id' column of 'budget_categories' in the schema cache",
                  },
                }
              : {
                  data: [
                    {
                      id: "pay-1",
                      family_id: "f1",
                      group_name: "Karty kredytowe",
                      name: "Płatność: Karta Kredytowa",
                    },
                  ],
                  error: null,
                };
            return Promise.resolve(result).then(resolve, reject);
          },
        };
        return query;
      },
    };

    const result = await fetchFamilyCategories(supabase as never, "f1");
    expect(result.error).toBeUndefined();
    expect(result.data).toHaveLength(1);
    expect(result.data[0].name).toBe("Płatność: Karta Kredytowa");
  });
});

describe("ensureFamilyCategories", () => {
  it("seeds default envelopes when the family has none", async () => {
    const inserted: unknown[] = [];
    const supabase = {
      from: () => {
        const query = {
          insert: (rows: unknown[]) => {
            inserted.push(...rows);
            return query;
          },
          select: () => query,
          then: (resolve: (value: unknown) => void, reject?: (reason: unknown) => void) =>
            Promise.resolve({
              data: DEFAULT_CATEGORIES.map((c, i) => ({ id: `c${i}`, family_id: "f1", ...c })),
              error: null,
            }).then(resolve, reject),
        };
        return query;
      },
    };

    const categories = await ensureFamilyCategories(supabase as never, "f1", []);
    expect(categories.length).toBe(DEFAULT_CATEGORIES.length);
    expect(inserted).toHaveLength(DEFAULT_CATEGORIES.length);
  });

  it("does not insert when an income category already exists", async () => {
    const insert = vi.fn();
    const supabase = { from: () => ({ insert }) };
    const existing = [
      { id: "zyw", family_id: "f1", group_name: "Żywność", name: "Zakupy" },
      { id: "wyn", family_id: "f1", group_name: "Przychody", name: "Wynagrodzenie", kind: "income" },
    ] as BudgetCategory[];
    await expect(ensureFamilyCategories(supabase as never, "f1", existing)).resolves.toEqual(existing);
    expect(insert).not.toHaveBeenCalled();
  });

  it("seeds only income defaults when the family has envelopes but no income category", async () => {
    const inserted: Array<Record<string, unknown>> = [];
    const supabase = {
      from: () => {
        const query = {
          insert: (rows: Array<Record<string, unknown>>) => {
            inserted.push(...rows);
            return query;
          },
          select: () => query,
          then: (resolve: (value: unknown) => void, reject?: (reason: unknown) => void) =>
            Promise.resolve({
              data: inserted.map((c, i) => ({ id: `i${i}`, ...c })),
              error: null,
            }).then(resolve, reject),
        };
        return query;
      },
    };
    const existing = [{ id: "zyw", family_id: "f1", group_name: "Żywność", name: "Zakupy" }] as BudgetCategory[];

    const categories = await ensureFamilyCategories(supabase as never, "f1", existing);
    expect(inserted.every((c) => c.kind === "income")).toBe(true);
    expect(inserted.map((c) => c.name)).toContain("Wynagrodzenie");
    expect(categories.map((c) => c.name)).toEqual(expect.arrayContaining(["Zakupy", "Wynagrodzenie"]));
  });
});

describe("restFallbackFromSqlMiss", () => {
  it("uses REST for cashflow only when SQL cannot reach the host", () => {
    expect(restFallbackFromSqlMiss(false)).toBe(false);
    expect(restFallbackFromSqlMiss("unreachable")).toBe(false);
    expect(restFallbackFromSqlMiss("unreachable", { kind: "dns", message: "getaddrinfo EAI_AGAIN db" })).toBe(true);
    expect(restFallbackFromSqlMiss(true)).toBe(true);
    expect(restFallbackFromSqlMiss(undefined)).toBe(true);
  });
});

describe("loadFamilyBudgetCore cashflow path", () => {
  afterEach(() => {
    resetFamilyBudgetCache();
    vi.resetModules();
    vi.doUnmock("./budget-sql");
  });

  it("does not download REST ledger rows when SQL misses", async () => {
    vi.resetModules();
    vi.doMock("./budget-sql", async () => {
      const actual = await vi.importActual<typeof import("./budget-sql")>("./budget-sql");
      return {
        ...actual,
        tryQueryFamilyBudgetSql: vi.fn().mockResolvedValue({ payload: null }),
        queryFamilyBudgetSql: vi.fn().mockResolvedValue(null),
        queryLedgerRangeSql: vi.fn(),
      };
    });
    const { loadFamilyBudgetCore, resetFamilyBudgetCache: reset } = await import("./budget-read");
    reset();
    const from = vi.fn();
    const core = await loadFamilyBudgetCore({ from } as never, "fam-1", { allowRest: false });
    expect(from).not.toHaveBeenCalled();
    expect(core.categories).toEqual([]);
    expect(core.source).toBe("sql");
    expect(core.schemaLag).toMatch(/snapshot/i);
  });

  it("does not download REST ledger rows when cashflow SQL misses without DNS", async () => {
    vi.resetModules();
    vi.doMock("./budget-sql", async () => {
      const actual = await vi.importActual<typeof import("./budget-sql")>("./budget-sql");
      return {
        ...actual,
        tryQueryFamilyBudgetSql: vi.fn().mockResolvedValue({ payload: null }),
        queryFamilyBudgetSql: vi.fn().mockResolvedValue(null),
        queryLedgerRangeSql: vi.fn(),
      };
    });
    const { loadFamilyBudgetCore, resetFamilyBudgetCache: reset } = await import("./budget-read");
    reset();
    const from = vi.fn();
    const core = await loadFamilyBudgetCore({ from } as never, "fam-1", { allowRest: "unreachable" });
    expect(from).not.toHaveBeenCalled();
    expect(core.source).toBe("sql");
    expect(core.categories).toEqual([]);
  });

  it("falls back to PostgREST when SQL DNS cannot resolve the DB host", async () => {
    vi.resetModules();
    vi.doMock("./budget-sql", async () => {
      const actual = await vi.importActual<typeof import("./budget-sql")>("./budget-sql");
      return {
        ...actual,
        tryQueryFamilyBudgetSql: vi.fn().mockResolvedValue({
          payload: null,
          unreachable: {
            kind: "dns",
            message: "getaddrinfo EAI_AGAIN supabase-db-c4w4kw0k4cogk8cgsckokg8c",
          },
        }),
        queryFamilyBudgetSql: vi.fn().mockResolvedValue(null),
        queryLedgerRangeSql: vi.fn(),
      };
    });
    const { loadFamilyBudgetCore, resetFamilyBudgetCache: reset } = await import("./budget-read");
    reset();

    const thenable = (result: { data: unknown; error: unknown }) => {
      const query: {
        select: () => typeof query;
        eq: () => typeof query;
        order: () => typeof query;
        limit: () => typeof query;
        then: (resolve: (value: unknown) => void, reject?: (reason: unknown) => void) => Promise<unknown>;
      } = {
        select: () => query,
        eq: () => query,
        order: () => query,
        limit: () => query,
        then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
      };
      return query;
    };

    const from = vi.fn((table: string) => {
      if (table === "budget_categories") {
        return thenable({
          data: [
            { id: "zyw", family_id: "fam-1", group_name: "Żywność", name: "Zakupy", icon: "🛒", color: "#f59e0b", sort_order: 0 },
            { id: "wyn", family_id: "fam-1", group_name: "Przychody", name: "Wynagrodzenie", icon: "💰", color: "#16a34a", sort_order: 1, kind: "income" },
          ],
          error: null,
        });
      }
      if (table === "accounts") {
        return thenable({
          data: [{ id: "checking", family_id: "fam-1", name: "Konto", type: "checking", balance: 100, currency: "PLN", on_budget: true }],
          error: null,
        });
      }
      return thenable({ data: [], error: null });
    });

    const core = await loadFamilyBudgetCore({ from } as never, "fam-1", { allowRest: "unreachable" });
    expect(from).toHaveBeenCalled();
    expect(core.source).toBe("rest");
    expect(core.categories).toHaveLength(2);
    expect(core.categories[0].name).toBe("Zakupy");
    expect(core.schemaLag).toMatch(/PostgREST/i);
  });

  it("does not wait for a REST inflight when allowRest is false", async () => {
    vi.resetModules();
    vi.doMock("./budget-sql", async () => {
      const actual = await vi.importActual<typeof import("./budget-sql")>("./budget-sql");
      return {
        ...actual,
        tryQueryFamilyBudgetSql: vi.fn().mockResolvedValue({ payload: null }),
        queryFamilyBudgetSql: vi.fn().mockResolvedValue(null),
        queryLedgerRangeSql: vi.fn(),
      };
    });
    const { loadFamilyBudgetCore, resetFamilyBudgetCache: reset } = await import("./budget-read");
    reset();
    const hang = {
      select: () => hang,
      eq: () => hang,
      order: () => hang,
      limit: () => hang,
      then: () => new Promise(() => undefined),
    };
    const supabase = { from: () => hang };
    const rest = loadFamilyBudgetCore(supabase as never, "fam-1");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const started = Date.now();
    const fast = await loadFamilyBudgetCore(supabase as never, "fam-1", { allowRest: false });
    expect(Date.now() - started).toBeLessThan(200);
    expect(fast.categories).toEqual([]);
    rest.then(() => undefined, () => undefined);
  });

  it("does not store a budget core that resolves after the cache was cleared", async () => {
    vi.resetModules();
    let releaseFirst: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let calls = 0;
    const snapshot = (id: string, name: string) => ({
      categories: [
        {
          id,
          family_id: "fam-1",
          group_name: "Życie",
          name,
          icon: "🛒",
          color: "#f59e0b",
          sort_order: 0,
          kind: "expense",
        },
        {
          id: `${id}-income`,
          family_id: "fam-1",
          group_name: "Przychody",
          name: "Wynagrodzenie",
          icon: "💰",
          color: "#16a34a",
          sort_order: 1,
          kind: "income",
        },
      ],
      allocations: [],
      accounts: [],
      scheduled: [],
      activity: [],
      income: [],
      spending: [],
      uncategorized: [],
      splitLines: [],
      categoryInflows: [],
    });
    vi.doMock("./budget-sql", async () => {
      const actual = await vi.importActual<typeof import("./budget-sql")>("./budget-sql");
      return {
        ...actual,
        tryQueryFamilyBudgetSql: vi.fn(async () => {
          calls += 1;
          if (calls === 1) {
            await gate;
            return { payload: snapshot("stale", "Stare") };
          }
          return { payload: snapshot("fresh", "Nowe") };
        }),
        queryFamilyBudgetSql: vi.fn(),
        queryLedgerRangeSql: vi.fn(),
      };
    });
    const {
      loadFamilyBudgetCore,
      invalidateFamilyBudgetCache,
      resetFamilyBudgetCache: reset,
    } = await import("./budget-read");
    reset();
    const first = loadFamilyBudgetCore({} as never, "fam-cache", { allowRest: false });
    await new Promise((resolve) => setTimeout(resolve, 15));
    invalidateFamilyBudgetCache("fam-cache");
    releaseFirst();
    const stale = await first;
    expect(stale.categories[0]?.id).toBe("stale");
    const fresh = await loadFamilyBudgetCore({} as never, "fam-cache", { allowRest: false });
    expect(fresh.categories[0]?.id).toBe("fresh");
    const cached = await loadFamilyBudgetCore({} as never, "fam-cache", { allowRest: false });
    expect(cached.categories[0]?.id).toBe("fresh");
    expect(calls).toBe(2);
  });
});

describe("unwrapFamily", () => {
  it("reads family id from a PostgREST embed array", () => {
    expect(unwrapFamily([{ id: "fam-1", name: "Dom" }])?.id).toBe("fam-1");
    expect(unwrapFamily({ id: "fam-1", name: "Dom" })?.id).toBe("fam-1");
    expect(unwrapFamily(null)).toBeNull();
    expect(unwrapFamily({})).toBeNull();
  });
});

describe("attachRestMonthTotals", () => {
  it("does not count credit-card opening debt as spending or uncategorized", () => {
    const empty = core({
      income: [],
      spending: [],
      uncategorized: [],
      activityMap: activityMapFromAggregates([]),
    });
    const next = attachRestMonthTotals(empty, [
      {
        account_id: "checking",
        category_id: null,
        amount: -3133.02,
        date: "2026-09-15",
        payee: "Saldo początkowe",
        memo: "Opening balance",
      },
      {
        account_id: "checking",
        category_id: null,
        amount: -40,
        date: "2026-09-16",
        payee: "Żabka",
      },
      {
        account_id: "checking",
        category_id: null,
        amount: 1000,
        date: "2026-09-01",
        payee: "Saldo początkowe",
        memo: "Opening balance",
      },
    ]);
    expect(next.uncategorized).toEqual([{ year: 2026, month: 9, n: 1 }]);
    expect(next.spending).toEqual([{ year: 2026, month: 9, amount: 40 }]);
    expect(next.income).toEqual([{ year: 2026, month: 9, amount: 1000 }]);
  });

  it("does not count a balance adjustment as income or spending", () => {
    const empty = core({
      income: [],
      spending: [],
      uncategorized: [],
      activityMap: activityMapFromAggregates([]),
    });
    const next = attachRestMonthTotals(empty, [
      {
        account_id: "checking",
        category_id: null,
        amount: 6258.09,
        date: "2026-12-05",
        payee: "Korekta salda",
      },
      {
        account_id: "checking",
        category_id: null,
        amount: -120,
        date: "2026-12-06",
        payee: "Korekta salda",
      },
      {
        account_id: "checking",
        category_id: null,
        amount: 5000,
        date: "2026-12-01",
        payee: "Pracodawca",
      },
    ]);
    expect(next.income).toEqual([{ year: 2026, month: 12, amount: 5000 }]);
    expect(next.spending).toEqual([]);
  });

  it("does not count a padded opening-balance payee as uncategorized", () => {
    const empty = core({
      income: [],
      spending: [],
      uncategorized: [],
      activityMap: activityMapFromAggregates([]),
    });
    const next = attachRestMonthTotals(empty, [
      {
        account_id: "checking",
        category_id: null,
        amount: -250,
        date: "2026-09-15",
        payee: "  Saldo początkowe  ",
        memo: "",
      },
    ]);
    expect(next.uncategorized).toEqual([]);
    expect(next.spending).toEqual([]);
  });

  it("does not count markerless transfer-like rows as uncategorized", () => {
    const empty = core({
      income: [],
      spending: [],
      uncategorized: [],
      activityMap: activityMapFromAggregates([]),
      transferMarkersMissing: true,
    });
    const next = attachRestMonthTotals(empty, [
      {
        account_id: "checking",
        category_id: null,
        amount: -200,
        date: "2026-09-02",
        payee: "Transfer → Gotówka",
      },
      {
        account_id: "cash",
        category_id: null,
        amount: 200,
        date: "2026-09-02",
        payee: "Transfer ← Konto",
      },
    ]);
    expect(next.uncategorized).toEqual([]);
    expect(next.income).toEqual([]);
    expect(next.spending).toEqual([]);
  });
});
