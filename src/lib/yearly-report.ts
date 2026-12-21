import {
  contributionToSpending,
  expandCategorySplits,
  isIncomeToReadyToAssign,
  isOnBudgetCashTx,
} from "@/lib/budget";
import { isCashAccount } from "@/lib/cash-split";
import { money, parseYearMonthFromDate } from "@/lib/money";
import type { Account, BudgetCategory, LedgerTransaction } from "@/lib/types";

export interface YearlyMonthRow {
  month: number;
  income: number;
  expense: number;
  net: number;
  /** Suma przydziałów do kopert w tym miesiącu (plan). */
  allocated: number;
  /** Liczba zaksięgowanych transakcji (bez transferów). */
  count: number;
}

export interface YearlyNamedAmount {
  id: string | null;
  name: string;
  icon?: string | null;
  amount: number;
  count: number;
}

export interface YearlyGroupAmount {
  groupName: string;
  amount: number;
  categories: YearlyNamedAmount[];
}

export interface YearlyReport {
  year: number;
  months: YearlyMonthRow[];
  totals: {
    income: number;
    /** Przychody na konta gotówkowe; razem z incomeBank dają income. */
    incomeCash: number;
    incomeBank: number;
    expense: number;
    /** Wydatki z kont gotówkowych; razem z expenseBank dają expense. */
    expenseCash: number;
    /** Wydatki z pozostałych kont: karta, BLIK, przelew. */
    expenseBank: number;
    net: number;
    allocated: number;
    /** (przychody − wydatki) / przychody, w procentach; 0 gdy brak przychodów. */
    savingsRate: number;
    /** Średnie miesięczne wydatki liczone tylko z miesięcy, w których coś było. */
    avgMonthlyExpense: number;
    activeMonths: number;
  };
  incomeByCategory: YearlyNamedAmount[];
  expenseByGroup: YearlyGroupAmount[];
  expenseByCategory: YearlyNamedAmount[];
  /** Wydatki per kategoria w każdym miesiącu: klucz = miesiąc (1–12). */
  expenseByMonthCategory: Record<number, YearlyNamedAmount[]>;
  topPayees: YearlyNamedAmount[];
  /** Dni miesiąca z zaksięgowanym wydatkiem: klucz = miesiąc, wartość = lista dni. */
  spendingDaysByMonth: Record<number, number[]>;
}

export interface YearlyReportInput {
  year: number;
  categories: BudgetCategory[];
  accounts: Account[];
  transactions: LedgerTransaction[];
  splitLines?: Array<{ transaction_id: string; category_id: string; amount: number }>;
  allocations?: Array<{ month: number; allocated: number }>;
}

const UNCATEGORIZED = "Bez kategorii";
const OTHER_INCOME = "Inne przychody";

function bump(map: Map<string, YearlyNamedAmount>, key: string, seed: Omit<YearlyNamedAmount, "amount" | "count">, amount: number) {
  const row = map.get(key) ?? { ...seed, amount: 0, count: 0 };
  row.amount = money(row.amount + amount);
  row.count += 1;
  map.set(key, row);
}

function sortedList(map: Map<string, YearlyNamedAmount>): YearlyNamedAmount[] {
  return Array.from(map.values())
    .filter((row) => Math.abs(row.amount) > 0.004)
    .sort((a, b) => b.amount - a.amount);
}

/** Czysta funkcja: cały rok z rejestru. Te same reguły co raport miesięczny i koperty. */
export function buildYearlyReport(input: YearlyReportInput): YearlyReport {
  const { year, categories, accounts } = input;
  const categoryById = new Map(categories.map((category) => [category.id, category]));
  const rows = input.transactions.filter((tx) => {
    const ym = parseYearMonthFromDate(tx.date);
    return ym?.year === year;
  });
  const ledger = expandCategorySplits(rows, input.splitLines ?? []);

  const months: YearlyMonthRow[] = Array.from({ length: 12 }, (_, index) => ({
    month: index + 1,
    income: 0,
    expense: 0,
    net: 0,
    allocated: 0,
    count: 0,
  }));
  for (const allocation of input.allocations ?? []) {
    const row = months[allocation.month - 1];
    if (row) row.allocated = money(row.allocated + (Number(allocation.allocated) || 0));
  }

  const incomeMap = new Map<string, YearlyNamedAmount>();
  const expenseMap = new Map<string, YearlyNamedAmount>();
  const payeeMap = new Map<string, YearlyNamedAmount>();
  const monthCategory = new Map<number, Map<string, YearlyNamedAmount>>();
  const spendingDays = new Map<number, Set<number>>();

  const cashAccountIds = new Set(accounts.filter(isCashAccount).map((account) => account.id));
  let expenseCash = 0;
  let incomeCash = 0;

  for (const tx of ledger) {
    const ym = parseYearMonthFromDate(tx.date);
    if (!ym) continue;
    const row = months[ym.month - 1];
    if (!row) continue;

    if (isIncomeToReadyToAssign(tx, accounts, categories)) {
      const amount = money(Number(tx.amount));
      row.income = money(row.income + amount);
      if (cashAccountIds.has(tx.account_id ?? "")) incomeCash = money(incomeCash + amount);
      row.count += 1;
      const category = tx.category_id ? categoryById.get(tx.category_id) : undefined;
      const key = category?.id ?? "__other__";
      bump(incomeMap, key, { id: category?.id ?? null, name: category?.name ?? OTHER_INCOME, icon: category?.icon ?? null }, amount);
      continue;
    }

    if (!isOnBudgetCashTx(tx, accounts)) continue;
    const spent = contributionToSpending(tx, accounts, categories);
    if (spent === 0) continue;
    row.expense = money(row.expense + spent);
    if (cashAccountIds.has(tx.account_id ?? "")) expenseCash = money(expenseCash + spent);
    row.count += 1;
    const category = tx.category_id ? categoryById.get(tx.category_id) : undefined;
    const key = category?.id ?? "__uncategorized__";
    const seed = { id: category?.id ?? null, name: category?.name ?? UNCATEGORIZED, icon: category?.icon ?? null };
    bump(expenseMap, key, seed, spent);
    let perMonth = monthCategory.get(ym.month);
    if (!perMonth) {
      perMonth = new Map();
      monthCategory.set(ym.month, perMonth);
    }
    bump(perMonth, key, seed, spent);
    if (spent > 0) {
      const payee = String(tx.payee ?? "").trim() || "—";
      bump(payeeMap, payee.toLowerCase(), { id: null, name: payee }, spent);
      const day = Number(tx.date?.slice(8, 10));
      if (Number.isInteger(day) && day > 0) {
        const set = spendingDays.get(ym.month) ?? new Set<number>();
        set.add(day);
        spendingDays.set(ym.month, set);
      }
    }
  }

  for (const row of months) row.net = money(row.income - row.expense);

  const income = money(months.reduce((sum, row) => sum + row.income, 0));
  const expense = money(months.reduce((sum, row) => sum + row.expense, 0));
  const allocated = money(months.reduce((sum, row) => sum + row.allocated, 0));
  const activeMonths = months.filter((row) => row.income > 0.004 || row.expense > 0.004).length;

  const groups = new Map<string, YearlyGroupAmount>();
  for (const row of sortedList(expenseMap)) {
    const category = row.id ? categoryById.get(row.id) : undefined;
    const groupName = category?.group_name?.trim() || UNCATEGORIZED;
    const group = groups.get(groupName) ?? { groupName, amount: 0, categories: [] };
    group.amount = money(group.amount + row.amount);
    group.categories.push(row);
    groups.set(groupName, group);
  }

  const expenseByMonthCategory: Record<number, YearlyNamedAmount[]> = {};
  monthCategory.forEach((map, month) => {
    expenseByMonthCategory[month] = sortedList(map);
  });
  const spendingDaysByMonth: Record<number, number[]> = {};
  spendingDays.forEach((set, month) => {
    spendingDaysByMonth[month] = Array.from(set).sort((a, b) => a - b);
  });

  return {
    year,
    months,
    totals: {
      income,
      incomeCash,
      incomeBank: money(income - incomeCash),
      expense,
      expenseCash,
      expenseBank: money(expense - expenseCash),
      net: money(income - expense),
      allocated,
      savingsRate: income > 0 ? money(((income - expense) / income) * 100) : 0,
      avgMonthlyExpense: activeMonths ? money(expense / activeMonths) : 0,
      activeMonths,
    },
    incomeByCategory: sortedList(incomeMap),
    expenseByGroup: Array.from(groups.values()).sort((a, b) => b.amount - a.amount),
    expenseByCategory: sortedList(expenseMap),
    expenseByMonthCategory,
    topPayees: sortedList(payeeMap).slice(0, 8),
    spendingDaysByMonth,
  };
}
