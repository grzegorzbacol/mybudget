import { contributionToSpending, expandCategorySplits, isIncomeToReadyToAssign, isOnBudgetCashTx } from "@/lib/budget";
import { isCashAccount } from "@/lib/cash-split";
import { displayPayee } from "@/lib/display-payee";
import { addMonths, daysInMonth, money, parseYearMonthFromDate } from "@/lib/money";
import type { Account, BudgetCategory, LedgerTransaction } from "@/lib/types";

/** Zmiana względem poprzedniego miesiąca: kwota i procent (null, gdy nie było do czego porównać). */
export interface MonthChange {
  amount: number;
  percent: number | null;
}

export interface SummaryCategoryRow {
  id: string | null;
  name: string;
  icon: string | null;
  groupName: string;
  color: string | null;
  amount: number;
  count: number;
  /** Udział w wydatkach miesiąca, w procentach. */
  share: number;
  allocated: number;
  previousAmount: number;
  change: MonthChange;
}

export interface SummaryGroupRow {
  groupName: string;
  amount: number;
  share: number;
  previousAmount: number;
  change: MonthChange;
}

export interface SummaryNamedAmount {
  id: string | null;
  name: string;
  icon?: string | null;
  amount: number;
  count: number;
  share: number;
}

export interface SummaryTransaction {
  id: string | null;
  date: string;
  payee: string;
  amount: number;
  categoryId: string | null;
  categoryName: string;
  categoryIcon: string | null;
}

export interface SummaryOverspent {
  id: string;
  name: string;
  icon: string | null;
  allocated: number;
  spent: number;
  over: number;
}

export type HighlightTone = "positive" | "negative" | "warning" | "info";

export interface SummaryHighlight {
  id: string;
  tone: HighlightTone;
  text: string;
  /** Dokąd prowadzi kliknięcie (opcjonalnie). */
  href?: string;
}

export interface MonthTotals {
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
  /** (przychody − wydatki) / przychody w procentach; null bez przychodów. */
  savingsRate: number | null;
  incomeCount: number;
  expenseCount: number;
}

export interface MonthSummary {
  year: number;
  month: number;
  previous: { year: number; month: number };
  totals: MonthTotals;
  previousTotals: MonthTotals;
  change: { income: MonthChange; expense: MonthChange; net: MonthChange };
  plan: {
    allocated: number;
    /** wydatki ÷ plan w procentach; null bez planu. */
    realization: number | null;
    remaining: number;
  };
  categories: SummaryCategoryRow[];
  groups: SummaryGroupRow[];
  incomeSources: SummaryNamedAmount[];
  topPayees: SummaryNamedAmount[];
  largestExpenses: SummaryTransaction[];
  overspent: SummaryOverspent[];
  uncategorized: { count: number; amount: number };
  days: {
    inMonth: number;
    /** Ile dni miesiąca już minęło (0 = miesiąc w przyszłości). */
    elapsed: number;
    withSpending: number;
    /** Średnio na dzień, licząc dni, które minęły. */
    averagePerDay: number;
    /** Średnio na dzień z wydatkiem. */
    averagePerSpendingDay: number;
    /** Dzień z największą sumą wydatków. */
    peak: { day: number; amount: number } | null;
  };
  highlights: SummaryHighlight[];
}

export interface MonthSummaryInput {
  year: number;
  month: number;
  categories: BudgetCategory[];
  accounts: Account[];
  /** Transakcje z bieżącego i poprzedniego miesiąca (inne są pomijane). */
  transactions: LedgerTransaction[];
  splitLines?: Array<{ transaction_id: string; category_id: string; amount: number }>;
  allocations?: Array<{ year: number; month: number; category_id: string; allocated: number }>;
  /** Dzisiejsza data ISO (Europe/Warsaw); steruje liczbą dni, które minęły. */
  today?: string;
}

const UNCATEGORIZED = "Bez kategorii";
const OTHER_INCOME = "Inne przychody";
const TOP_PAYEES = 6;
const LARGEST_EXPENSES = 6;

function change(current: number, previous: number): MonthChange {
  const amount = money(current - previous);
  const percent = Math.abs(previous) > 0.004 ? money((amount / Math.abs(previous)) * 100) : null;
  return { amount, percent };
}

function share(value: number, total: number): number {
  if (total <= 0.004) return 0;
  return money((value / total) * 100);
}

function isInMonth(date: string | null | undefined, year: number, month: number): boolean {
  const ym = parseYearMonthFromDate(date);
  return ym?.year === year && ym?.month === month;
}

function dayOf(date: string | null | undefined): number {
  const day = Number(String(date ?? "").slice(8, 10));
  return Number.isInteger(day) && day > 0 ? day : 0;
}

/** Mianownik: 1 koperta, 2 koperty, 5 kopert. */
export function formatEnvelopeCount(n: number): string {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (n === 1) return "1 koperta";
  if (last >= 2 && last <= 4 && (abs < 12 || abs > 14)) return `${n} koperty`;
  return `${n} kopert`;
}

function formatPln(value: number): string {
  return `${value.toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł`;
}

function formatPct(value: number): string {
  return `${Math.round(value).toLocaleString("pl-PL")}%`;
}

function transactionsWord(n: number): string {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (n === 1) return "1 transakcja";
  if (last >= 2 && last <= 4 && (abs < 12 || abs > 14)) return `${n} transakcje`;
  return `${n} transakcji`;
}

interface MonthBucket {
  totals: MonthTotals;
  byCategory: Map<string, SummaryCategoryRow>;
  byGroup: Map<string, { amount: number }>;
  incomeSources: Map<string, SummaryNamedAmount>;
  payees: Map<string, SummaryNamedAmount>;
  daily: Map<number, number>;
  uncategorized: { count: number; amount: number };
}

function emptyTotals(): MonthTotals {
  return { income: 0, incomeCash: 0, incomeBank: 0, expense: 0, expenseCash: 0, expenseBank: 0, net: 0, savingsRate: null, incomeCount: 0, expenseCount: 0 };
}

function bucketMonth(
  ledger: LedgerTransaction[],
  year: number,
  month: number,
  categories: BudgetCategory[],
  accounts: Account[],
  categoryById: Map<string, BudgetCategory>
): MonthBucket {
  const bucket: MonthBucket = {
    totals: emptyTotals(),
    byCategory: new Map(),
    byGroup: new Map(),
    incomeSources: new Map(),
    payees: new Map(),
    daily: new Map(),
    uncategorized: { count: 0, amount: 0 },
  };

  const cashAccountIds = new Set(accounts.filter(isCashAccount).map((account) => account.id));

  for (const tx of ledger) {
    if (!isInMonth(tx.date, year, month)) continue;

    if (isIncomeToReadyToAssign(tx, accounts, categories)) {
      const amount = money(Number(tx.amount));
      bucket.totals.income = money(bucket.totals.income + amount);
      bucket.totals.incomeCount += 1;
      const target = cashAccountIds.has(tx.account_id ?? "") ? "incomeCash" : "incomeBank";
      bucket.totals[target] = money(bucket.totals[target] + amount);
      const category = tx.category_id ? categoryById.get(tx.category_id) : undefined;
      const key = category?.id ?? "__other__";
      const row = bucket.incomeSources.get(key) ?? {
        id: category?.id ?? null,
        name: category?.name ?? OTHER_INCOME,
        icon: category?.icon ?? null,
        amount: 0,
        count: 0,
        share: 0,
      };
      row.amount = money(row.amount + amount);
      row.count += 1;
      bucket.incomeSources.set(key, row);
      continue;
    }

    if (!isOnBudgetCashTx(tx, accounts)) continue;
    const spent = contributionToSpending(tx, accounts, categories);
    if (spent === 0) continue;

    bucket.totals.expense = money(bucket.totals.expense + spent);
    bucket.totals.expenseCount += 1;
    const method = cashAccountIds.has(tx.account_id ?? "") ? "expenseCash" : "expenseBank";
    bucket.totals[method] = money(bucket.totals[method] + spent);

    const category = tx.category_id ? categoryById.get(tx.category_id) : undefined;
    const key = category?.id ?? "__uncategorized__";
    const row = bucket.byCategory.get(key) ?? {
      id: category?.id ?? null,
      name: category?.name ?? UNCATEGORIZED,
      icon: category?.icon ?? null,
      groupName: category?.group_name?.trim() || UNCATEGORIZED,
      color: category?.color ?? null,
      amount: 0,
      count: 0,
      share: 0,
      allocated: 0,
      previousAmount: 0,
      change: { amount: 0, percent: null },
    };
    row.amount = money(row.amount + spent);
    row.count += 1;
    bucket.byCategory.set(key, row);

    const group = bucket.byGroup.get(row.groupName) ?? { amount: 0 };
    group.amount = money(group.amount + spent);
    bucket.byGroup.set(row.groupName, group);

    if (!category) {
      bucket.uncategorized.count += 1;
      bucket.uncategorized.amount = money(bucket.uncategorized.amount + spent);
    }

    if (spent > 0) {
      const payee = displayPayee(String(tx.payee ?? ""), tx.memo).trim() || "—";
      const payeeKey = payee.toLowerCase();
      const payeeRow = bucket.payees.get(payeeKey) ?? { id: null, name: payee, amount: 0, count: 0, share: 0 };
      payeeRow.amount = money(payeeRow.amount + spent);
      payeeRow.count += 1;
      bucket.payees.set(payeeKey, payeeRow);

      const day = dayOf(tx.date);
      if (day > 0) bucket.daily.set(day, money((bucket.daily.get(day) ?? 0) + spent));
    }
  }

  bucket.totals.net = money(bucket.totals.income - bucket.totals.expense);
  bucket.totals.savingsRate =
    bucket.totals.income > 0.004 ? money((bucket.totals.net / bucket.totals.income) * 100) : null;
  return bucket;
}

function buildHighlights(summary: Omit<MonthSummary, "highlights">): SummaryHighlight[] {
  const out: SummaryHighlight[] = [];
  const { totals, previousTotals, change: delta, categories, overspent, uncategorized, largestExpenses, plan } = summary;
  const hasData = totals.income > 0.004 || totals.expense > 0.004;
  if (!hasData) return out;

  if (totals.income > 0.004) {
    if (totals.net >= -0.004) {
      out.push({
        id: "net",
        tone: "positive",
        text: `Miesiąc na plusie: zostało ${formatPln(totals.net)}${totals.savingsRate != null ? `, czyli ${formatPct(totals.savingsRate)} przychodów` : ""}.`,
      });
    } else {
      out.push({
        id: "net",
        tone: "negative",
        text: `Wydatki przekroczyły przychody o ${formatPln(Math.abs(totals.net))}.`,
      });
    }
  } else if (totals.expense > 0.004) {
    out.push({ id: "net", tone: "info", text: `W tym miesiącu nie zaksięgowano przychodów; wydatki to ${formatPln(totals.expense)}.` });
  }

  if (previousTotals.expense > 0.004 && Math.abs(delta.expense.amount) > 0.004) {
    const up = delta.expense.amount > 0;
    out.push({
      id: "expense-change",
      tone: up ? "warning" : "positive",
      text: `Wydatki ${up ? "wyższe" : "niższe"} o ${formatPln(Math.abs(delta.expense.amount))}${
        delta.expense.percent != null ? ` (${formatPct(Math.abs(delta.expense.percent))})` : ""
      } niż w poprzednim miesiącu.`,
    });
  }

  const top = categories[0];
  if (top && top.amount > 0.004) {
    out.push({
      id: "top-category",
      tone: "info",
      text: `Najwięcej poszło na „${top.name}”: ${formatPln(top.amount)}, czyli ${formatPct(top.share)} wydatków.`,
    });
  }

  const riser = [...categories]
    .filter((row) => row.previousAmount > 0.004 && row.change.amount > 0.004)
    .sort((a, b) => b.change.amount - a.change.amount)[0];
  if (riser && riser.change.amount >= Math.max(50, totals.expense * 0.05)) {
    out.push({
      id: "riser",
      tone: "warning",
      text: `„${riser.name}” urosło najbardziej: +${formatPln(riser.change.amount)} względem poprzedniego miesiąca.`,
    });
  }

  if (plan.allocated > 0.004 && overspent.length > 0) {
    const over = money(overspent.reduce((sum, row) => sum + row.over, 0));
    out.push({
      id: "overspent",
      tone: "negative",
      text: `${formatEnvelopeCount(overspent.length)} ponad plan, łącznie o ${formatPln(over)}.`,
      href: "/budget",
    });
  } else if (plan.allocated > 0.004 && plan.realization != null) {
    out.push({
      id: "plan",
      tone: plan.realization > 100 ? "warning" : "positive",
      text: `Realizacja planu kopert: ${formatPct(plan.realization)} (${formatPln(totals.expense)} z ${formatPln(plan.allocated)}).`,
      href: "/budget",
    });
  }

  if (uncategorized.count > 0) {
    out.push({
      id: "uncategorized",
      tone: "warning",
      text: `${transactionsWord(uncategorized.count)} bez kategorii na ${formatPln(uncategorized.amount)}. Przypisz je, żeby podział był pełny.`,
      href: `/transactions?filter=uncategorized&year=${summary.year}&month=${summary.month}`,
    });
  }

  const largest = largestExpenses[0];
  if (largest && largest.amount >= Math.max(100, totals.expense * 0.1)) {
    out.push({
      id: "largest",
      tone: "info",
      text: `Największy pojedynczy wydatek: ${largest.payee}, ${formatPln(largest.amount)} (${formatPct(share(largest.amount, totals.expense))} miesiąca).`,
    });
  }

  return out.slice(0, 6);
}

/** Czysta funkcja: podsumowanie miesiąca z rejestru, z porównaniem do poprzedniego miesiąca. */
export function buildMonthSummary(input: MonthSummaryInput): MonthSummary {
  const { year, month, categories, accounts } = input;
  const previous = addMonths(year, month, -1);
  const categoryById = new Map(categories.map((category) => [category.id, category]));

  const rows = input.transactions.filter(
    (tx) => isInMonth(tx.date, year, month) || isInMonth(tx.date, previous.year, previous.month)
  );
  const ledger = expandCategorySplits(rows, input.splitLines ?? []);

  const current = bucketMonth(ledger, year, month, categories, accounts, categoryById);
  const prior = bucketMonth(ledger, previous.year, previous.month, categories, accounts, categoryById);

  const allocationByCategory = new Map<string, number>();
  let allocated = 0;
  for (const allocation of input.allocations ?? []) {
    if (allocation.year !== year || allocation.month !== month) continue;
    const value = money(Number(allocation.allocated) || 0);
    allocated = money(allocated + value);
    allocationByCategory.set(allocation.category_id, money((allocationByCategory.get(allocation.category_id) ?? 0) + value));
  }

  // Kategorie: wydatki bieżące, a do porównania również te, które były tylko w poprzednim miesiącu.
  const categoryRows = new Map<string, SummaryCategoryRow>();
  current.byCategory.forEach((row, key) => categoryRows.set(key, { ...row }));
  prior.byCategory.forEach((row, key) => {
    if (!categoryRows.has(key)) {
      categoryRows.set(key, { ...row, amount: 0, count: 0 });
    }
  });
  const categoriesOut: SummaryCategoryRow[] = Array.from(categoryRows.entries())
    .map(([key, row]) => {
      const previousAmount = prior.byCategory.get(key)?.amount ?? 0;
      return {
        ...row,
        share: share(row.amount, current.totals.expense),
        allocated: row.id ? allocationByCategory.get(row.id) ?? 0 : 0,
        previousAmount,
        change: change(row.amount, previousAmount),
      };
    })
    .filter((row) => Math.abs(row.amount) > 0.004 || row.previousAmount > 0.004)
    .sort((a, b) => b.amount - a.amount || b.previousAmount - a.previousAmount);

  const groupNames = new Set<string>();
  current.byGroup.forEach((_, name) => groupNames.add(name));
  prior.byGroup.forEach((_, name) => groupNames.add(name));
  const groups: SummaryGroupRow[] = Array.from(groupNames)
    .map((groupName) => {
      const amount = current.byGroup.get(groupName)?.amount ?? 0;
      const previousAmount = prior.byGroup.get(groupName)?.amount ?? 0;
      return { groupName, amount, share: share(amount, current.totals.expense), previousAmount, change: change(amount, previousAmount) };
    })
    .filter((row) => Math.abs(row.amount) > 0.004 || row.previousAmount > 0.004)
    .sort((a, b) => b.amount - a.amount || b.previousAmount - a.previousAmount);

  const incomeSources = Array.from(current.incomeSources.values())
    .map((row) => ({ ...row, share: share(row.amount, current.totals.income) }))
    .filter((row) => Math.abs(row.amount) > 0.004)
    .sort((a, b) => b.amount - a.amount);

  const topPayees = Array.from(current.payees.values())
    .map((row) => ({ ...row, share: share(row.amount, current.totals.expense) }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, TOP_PAYEES);

  // Największe pojedyncze wydatki liczymy z surowych wierszy (bez rozbicia na podziały).
  const largestExpenses: SummaryTransaction[] = rows
    .filter((tx) => isInMonth(tx.date, year, month) && isOnBudgetCashTx(tx, accounts))
    .map((tx) => {
      const amount = contributionToSpending(tx, accounts, categories);
      const category = tx.category_id ? categoryById.get(tx.category_id) : undefined;
      return {
        id: tx.id ?? null,
        date: String(tx.date).slice(0, 10),
        payee: displayPayee(String(tx.payee ?? ""), tx.memo).trim() || "—",
        amount,
        categoryId: category?.id ?? null,
        categoryName: category?.name ?? UNCATEGORIZED,
        categoryIcon: category?.icon ?? null,
      };
    })
    .filter((row) => row.amount > 0.004)
    .sort((a, b) => b.amount - a.amount)
    .slice(0, LARGEST_EXPENSES);

  const overspent: SummaryOverspent[] = categoriesOut
    .filter((row) => row.id && row.allocated > 0.004 && row.amount > row.allocated + 0.004)
    .map((row) => ({
      id: row.id as string,
      name: row.name,
      icon: row.icon,
      allocated: row.allocated,
      spent: row.amount,
      over: money(row.amount - row.allocated),
    }))
    .sort((a, b) => b.over - a.over);

  const inMonth = daysInMonth(year, month);
  const todayYm = parseYearMonthFromDate(input.today);
  let elapsed = inMonth;
  if (todayYm) {
    const todayIndex = todayYm.year * 12 + todayYm.month;
    const thisIndex = year * 12 + month;
    if (todayIndex === thisIndex) elapsed = Math.min(inMonth, Math.max(1, dayOf(input.today)));
    else if (todayIndex < thisIndex) elapsed = 0;
  }
  let peak: { day: number; amount: number } | null = null;
  current.daily.forEach((amount, day) => {
    if (!peak || amount > peak.amount) peak = { day, amount };
  });
  const withSpending = current.daily.size;

  const base: Omit<MonthSummary, "highlights"> = {
    year,
    month,
    previous,
    totals: current.totals,
    previousTotals: prior.totals,
    change: {
      income: change(current.totals.income, prior.totals.income),
      expense: change(current.totals.expense, prior.totals.expense),
      net: change(current.totals.net, prior.totals.net),
    },
    plan: {
      allocated,
      realization: allocated > 0.004 ? money((current.totals.expense / allocated) * 100) : null,
      remaining: money(allocated - current.totals.expense),
    },
    categories: categoriesOut,
    groups,
    incomeSources,
    topPayees,
    largestExpenses,
    overspent,
    uncategorized: current.uncategorized,
    days: {
      inMonth,
      elapsed,
      withSpending,
      averagePerDay: elapsed > 0 ? money(current.totals.expense / elapsed) : 0,
      averagePerSpendingDay: withSpending > 0 ? money(current.totals.expense / withSpending) : 0,
      peak,
    },
  };

  return { ...base, highlights: buildHighlights(base) };
}
