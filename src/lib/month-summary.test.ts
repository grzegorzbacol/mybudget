import { describe, expect, it } from "vitest";
import { buildMonthSummary, formatEnvelopeCount } from "./month-summary";
import type { Account, BudgetCategory, LedgerTransaction } from "./types";

const accounts: Account[] = [
  { id: "a1", family_id: "f", name: "mBank", type: "checking", balance: 0, currency: "PLN", owner_user_id: null, created_at: "", on_budget: true },
  { id: "inv", family_id: "f", name: "IKE", type: "investment", balance: 0, currency: "PLN", owner_user_id: null, created_at: "", on_budget: false },
];
const categories: BudgetCategory[] = [
  { id: "pay", family_id: "f", group_name: "Przychody", name: "Wynagrodzenie", icon: "💰", color: "#0f0", sort_order: 1, kind: "income" },
  { id: "food", family_id: "f", group_name: "Jedzenie", name: "Zakupy", icon: "🛒", color: "#f00", sort_order: 2, kind: "expense" },
  { id: "rent", family_id: "f", group_name: "Mieszkanie", name: "Czynsz", icon: "🏠", color: "#00f", sort_order: 3, kind: "expense" },
  { id: "fun", family_id: "f", group_name: "Styl życia", name: "Rozrywka", icon: "🎬", color: "#ff0", sort_order: 4, kind: "expense" },
];

let seq = 0;
const tx = (over: Partial<LedgerTransaction>): LedgerTransaction => ({
  id: `t${++seq}`,
  account_id: "a1",
  category_id: null,
  amount: 0,
  date: "2026-03-10",
  payee: "X",
  ...over,
});

const transactions: LedgerTransaction[] = [
  // Marzec (bieżący)
  tx({ amount: 8000, category_id: "pay", date: "2026-03-01", payee: "Pracodawca" }),
  tx({ amount: 500, date: "2026-03-15", payee: "Zwrot podatku" }),
  tx({ amount: -2500, category_id: "rent", date: "2026-03-02", payee: "Spółdzielnia" }),
  tx({ amount: -800, category_id: "food", date: "2026-03-05", payee: "Lidl" }),
  tx({ amount: -400, category_id: "food", date: "2026-03-05", payee: "Biedronka" }),
  tx({ amount: -300, category_id: "fun", date: "2026-03-20", payee: "Kino" }),
  tx({ amount: -120, date: "2026-03-21", payee: "Nieznane" }),
  tx({ amount: -999, date: "2026-03-22", payee: "Transfer → IKE", transfer_account_id: "inv" }),
  tx({ amount: -50, account_id: "inv", date: "2026-03-23", payee: "Prowizja" }),
  // Luty (poprzedni)
  tx({ amount: 7000, category_id: "pay", date: "2026-02-01", payee: "Pracodawca" }),
  tx({ amount: -2500, category_id: "rent", date: "2026-02-02", payee: "Spółdzielnia" }),
  tx({ amount: -1000, category_id: "food", date: "2026-02-10", payee: "Lidl" }),
  tx({ amount: -100, category_id: "fun", date: "2026-02-12", payee: "Kino" }),
  // Styczeń (pomijany)
  tx({ amount: -5000, category_id: "food", date: "2026-01-10", payee: "Stare" }),
];

describe("buildMonthSummary", () => {
  const summary = buildMonthSummary({
    year: 2026,
    month: 3,
    categories,
    accounts,
    transactions,
    allocations: [
      { year: 2026, month: 3, category_id: "food", allocated: 1000 },
      { year: 2026, month: 3, category_id: "rent", allocated: 2500 },
      { year: 2026, month: 3, category_id: "fun", allocated: 500 },
      { year: 2026, month: 2, category_id: "food", allocated: 9999 },
    ],
    today: "2026-03-20",
  });

  it("sums income and expenses for the month, skipping transfers, tracking accounts and other months", () => {
    expect(summary.totals).toMatchObject({ income: 8500, expense: 4120, net: 4380, incomeCount: 2, expenseCount: 5 });
    expect(summary.totals.savingsRate).toBeCloseTo(51.53, 1);
    expect(summary.previous).toEqual({ year: 2026, month: 2 });
    expect(summary.previousTotals).toMatchObject({ income: 7000, expense: 3600, net: 3400 });
  });

  it("splits income into cash and bank accounts", () => {
    const split = buildMonthSummary({
      year: 2026,
      month: 3,
      categories,
      accounts: [...accounts, { ...accounts[0], id: "cash", name: "Gotówka", type: "cash" }],
      transactions: [...transactions, tx({ amount: 200, account_id: "cash", category_id: "pay" })],
      today: "2026-03-20",
    });
    expect(split.totals).toMatchObject({ income: 8700, incomeBank: 8500, incomeCash: 200 });
  });

  it("splits expenses into cash and bank accounts", () => {
    const split = buildMonthSummary({
      year: 2026,
      month: 3,
      categories,
      accounts: [...accounts, { ...accounts[0], id: "cash", name: "Gotówka", type: "cash" }],
      transactions: [...transactions, tx({ amount: -75.5, account_id: "cash", category_id: "food" })],
      today: "2026-03-20",
    });
    expect(split.totals).toMatchObject({ expense: 4195.5, expenseBank: 4120, expenseCash: 75.5 });
  });

  it("compares with the previous month", () => {
    expect(summary.change.income).toEqual({ amount: 1500, percent: 21.43 });
    expect(summary.change.expense).toEqual({ amount: 520, percent: 14.44 });
    expect(summary.change.net).toEqual({ amount: 980, percent: 28.82 });
  });

  it("ranks categories with share, plan and change; keeps categories that only had spending last month", () => {
    expect(summary.categories.map((row) => [row.name, row.amount, row.previousAmount])).toEqual([
      ["Czynsz", 2500, 2500],
      ["Zakupy", 1200, 1000],
      ["Rozrywka", 300, 100],
      ["Bez kategorii", 120, 0],
    ]);
    const food = summary.categories.find((row) => row.id === "food")!;
    expect(food.share).toBeCloseTo(29.13, 1);
    expect(food.allocated).toBe(1000);
    expect(food.change).toEqual({ amount: 200, percent: 20 });
    expect(food.count).toBe(2);
    const uncategorized = summary.categories.find((row) => row.id === null)!;
    expect(uncategorized.change.percent).toBeNull();
  });

  it("groups expenses and lists income sources with share", () => {
    expect(summary.groups.map((row) => [row.groupName, row.amount])).toEqual([
      ["Mieszkanie", 2500],
      ["Jedzenie", 1200],
      ["Styl życia", 300],
      ["Bez kategorii", 120],
    ]);
    expect(summary.incomeSources.map((row) => [row.name, row.amount])).toEqual([
      ["Wynagrodzenie", 8000],
      ["Inne przychody", 500],
    ]);
    expect(summary.incomeSources[0].share).toBeCloseTo(94.12, 1);
  });

  it("lists top payees and largest single expenses", () => {
    expect(summary.topPayees[0]).toMatchObject({ name: "Spółdzielnia", amount: 2500, count: 1 });
    expect(summary.largestExpenses.map((row) => [row.payee, row.amount, row.categoryName])).toEqual([
      ["Spółdzielnia", 2500, "Czynsz"],
      ["Lidl", 800, "Zakupy"],
      ["Biedronka", 400, "Zakupy"],
      ["Kino", 300, "Rozrywka"],
      ["Nieznane", 120, "Bez kategorii"],
    ]);
  });

  it("reports plan realization and overspent envelopes for the current month only", () => {
    expect(summary.plan).toEqual({ allocated: 4000, realization: 103, remaining: -120 });
    expect(summary.overspent).toEqual([
      { id: "food", name: "Zakupy", icon: "🛒", allocated: 1000, spent: 1200, over: 200 },
    ]);
  });

  it("counts uncategorized expenses and day statistics up to today", () => {
    expect(summary.uncategorized).toEqual({ count: 1, amount: 120 });
    expect(summary.days.inMonth).toBe(31);
    expect(summary.days.elapsed).toBe(20);
    expect(summary.days.withSpending).toBe(4);
    expect(summary.days.averagePerDay).toBe(206);
    expect(summary.days.averagePerSpendingDay).toBe(1030);
    expect(summary.days.peak).toEqual({ day: 2, amount: 2500 });
  });

  it("writes highlights in Polish with links where useful", () => {
    const ids = summary.highlights.map((row) => row.id);
    expect(ids).toContain("net");
    expect(ids).toContain("expense-change");
    expect(ids).toContain("top-category");
    expect(ids).toContain("overspent");
    expect(ids).toContain("uncategorized");
    expect(summary.highlights.find((row) => row.id === "net")?.tone).toBe("positive");
    expect(summary.highlights.find((row) => row.id === "uncategorized")?.href).toBe(
      "/transactions?filter=uncategorized&year=2026&month=3"
    );
    expect(summary.highlights.find((row) => row.id === "top-category")?.text).toContain("Czynsz");
  });

  it("treats a past month as fully elapsed and a future month as not started", () => {
    const past = buildMonthSummary({ year: 2026, month: 2, categories, accounts, transactions, today: "2026-03-20" });
    expect(past.days.elapsed).toBe(28);
    expect(past.totals.expense).toBe(3600);
    const future = buildMonthSummary({ year: 2026, month: 4, categories, accounts, transactions, today: "2026-03-20" });
    expect(future.days.elapsed).toBe(0);
    expect(future.totals.expense).toBe(0);
    expect(future.highlights).toEqual([]);
    expect(future.categories.map((row) => row.name)).toEqual(["Czynsz", "Zakupy", "Rozrywka", "Bez kategorii"]);
  });

  it("expands category splits into their envelopes", () => {
    const split = buildMonthSummary({
      year: 2026,
      month: 5,
      categories,
      accounts,
      transactions: [tx({ id: "s1", amount: -300, category_id: "food", date: "2026-05-03", payee: "Carrefour" })],
      splitLines: [
        { transaction_id: "s1", category_id: "food", amount: 200 },
        { transaction_id: "s1", category_id: "fun", amount: 100 },
      ],
    });
    expect(split.categories.map((row) => [row.name, row.amount])).toEqual([
      ["Zakupy", 200],
      ["Rozrywka", 100],
    ]);
    expect(split.largestExpenses).toHaveLength(1);
    expect(split.largestExpenses[0].amount).toBe(300);
  });

  it("flags a month that ends in the red", () => {
    const red = buildMonthSummary({
      year: 2026,
      month: 6,
      categories,
      accounts,
      transactions: [
        tx({ amount: 1000, category_id: "pay", date: "2026-06-01" }),
        tx({ amount: -1500, category_id: "rent", date: "2026-06-02" }),
      ],
    });
    expect(red.totals.net).toBe(-500);
    expect(red.highlights[0]).toMatchObject({ id: "net", tone: "negative" });
    expect(red.highlights[0].text).toContain("500,00");
  });
});

describe("formatEnvelopeCount", () => {
  it("declines in Polish", () => {
    expect(formatEnvelopeCount(1)).toBe("1 koperta");
    expect(formatEnvelopeCount(3)).toBe("3 koperty");
    expect(formatEnvelopeCount(5)).toBe("5 kopert");
    expect(formatEnvelopeCount(12)).toBe("12 kopert");
    expect(formatEnvelopeCount(22)).toBe("22 koperty");
  });
});
