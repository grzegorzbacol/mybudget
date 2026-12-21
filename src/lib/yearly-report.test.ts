import { describe, expect, it } from "vitest";
import { buildYearlyReport } from "./yearly-report";
import type { Account, BudgetCategory, LedgerTransaction } from "./types";

const accounts: Account[] = [
  { id: "a1", family_id: "f", name: "mBank", type: "checking", balance: 0, currency: "PLN", owner_user_id: null, created_at: "", on_budget: true },
  { id: "inv", family_id: "f", name: "IKE", type: "investment", balance: 0, currency: "PLN", owner_user_id: null, created_at: "", on_budget: false },
];
const categories: BudgetCategory[] = [
  { id: "pay", family_id: "f", group_name: "Przychody", name: "Wynagrodzenie", icon: "💰", color: "#0f0", sort_order: 1, kind: "income" },
  { id: "food", family_id: "f", group_name: "Jedzenie", name: "Zakupy", icon: "🛒", color: "#f00", sort_order: 2, kind: "expense" },
  { id: "rent", family_id: "f", group_name: "Mieszkanie", name: "Czynsz", icon: "🏠", color: "#00f", sort_order: 3, kind: "expense" },
];

const tx = (over: Partial<LedgerTransaction>): LedgerTransaction => ({
  id: Math.random().toString(36).slice(2),
  account_id: "a1",
  category_id: null,
  amount: 0,
  date: "2026-01-10",
  payee: "X",
  ...over,
});

describe("buildYearlyReport", () => {
  it("sums income and expenses per month and in total, skipping transfers and tracking accounts", () => {
    const report = buildYearlyReport({
      year: 2026,
      categories,
      accounts,
      transactions: [
        tx({ amount: 7000, category_id: "pay", date: "2026-01-05", payee: "Pracodawca" }),
        tx({ amount: -1200, category_id: "food", date: "2026-01-12", payee: "Lidl" }),
        tx({ amount: -2500, category_id: "rent", date: "2026-01-02", payee: "Spółdzielnia" }),
        tx({ amount: -300, category_id: "food", date: "2026-02-03", payee: "Lidl" }),
        tx({ amount: -999, date: "2026-02-04", payee: "Transfer → IKE", transfer_account_id: "inv" }),
        tx({ amount: -50, account_id: "inv", date: "2026-02-05", payee: "Prowizja" }),
        tx({ amount: -10, date: "2025-12-31", payee: "Stary rok" }),
      ],
      allocations: [{ month: 1, allocated: 4000 }],
    });
    expect(report.months[0]).toMatchObject({ month: 1, income: 7000, expense: 3700, net: 3300, allocated: 4000, count: 3 });
    expect(report.months[1]).toMatchObject({ month: 2, income: 0, expense: 300, net: -300 });
    expect(report.totals.income).toBe(7000);
    expect(report.totals.expense).toBe(4000);
    expect(report.totals).toMatchObject({ expenseBank: 4000, expenseCash: 0, incomeBank: 7000, incomeCash: 0 });
    expect(report.totals.net).toBe(3000);
    expect(report.totals.activeMonths).toBe(2);
    expect(report.totals.avgMonthlyExpense).toBe(2000);
    expect(report.totals.savingsRate).toBeCloseTo(42.86, 1);
  });

  it("groups expenses by group and category, income by category, and lists top payees", () => {
    const report = buildYearlyReport({
      year: 2026,
      categories,
      accounts,
      transactions: [
        tx({ amount: 7000, category_id: "pay", payee: "Pracodawca" }),
        tx({ amount: 150, payee: "Zwrot", date: "2026-03-01" }),
        tx({ amount: -1200, category_id: "food", payee: "Lidl" }),
        tx({ amount: -400, category_id: "food", payee: "Biedronka", date: "2026-03-09" }),
        tx({ amount: -2500, category_id: "rent", payee: "Spółdzielnia" }),
        tx({ amount: -80, payee: "Nieznane", date: "2026-03-20" }),
      ],
    });
    expect(report.incomeByCategory.map((row) => [row.name, row.amount])).toEqual([
      ["Wynagrodzenie", 7000],
      ["Inne przychody", 150],
    ]);
    expect(report.expenseByGroup.map((group) => [group.groupName, group.amount])).toEqual([
      ["Mieszkanie", 2500],
      ["Jedzenie", 1600],
      ["Bez kategorii", 80],
    ]);
    expect(report.expenseByCategory[1]).toMatchObject({ name: "Zakupy", amount: 1600, count: 2 });
    expect(report.topPayees[0]).toMatchObject({ name: "Spółdzielnia", amount: 2500 });
    expect(report.expenseByMonthCategory[3].map((row) => row.name)).toEqual(["Zakupy", "Bez kategorii"]);
    expect(report.spendingDaysByMonth[3]).toEqual([9, 20]);
  });

  it("applies category splits before grouping", () => {
    const report = buildYearlyReport({
      year: 2026,
      categories,
      accounts,
      transactions: [tx({ id: "t1", amount: -100, category_id: "food", payee: "Lidl" })],
      splitLines: [
        { transaction_id: "t1", category_id: "food", amount: 60 },
        { transaction_id: "t1", category_id: "rent", amount: 40 },
      ],
    });
    expect(report.expenseByCategory.map((row) => [row.name, row.amount])).toEqual([
      ["Zakupy", 60],
      ["Czynsz", 40],
    ]);
  });

  it("splits yearly expenses into cash and bank accounts", () => {
    const report = buildYearlyReport({
      year: 2026,
      categories,
      accounts: [...accounts, { ...accounts[0], id: "cash", name: "Gotówka", type: "cash" }],
      transactions: [
        tx({ amount: -100, category_id: "food", date: "2026-01-12" }),
        tx({ amount: -40.5, account_id: "cash", category_id: "food", date: "2026-02-01" }),
      ],
    });
    expect(report.totals).toMatchObject({ expense: 140.5, expenseBank: 100, expenseCash: 40.5 });
  });
});
