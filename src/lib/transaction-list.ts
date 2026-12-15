import {
  contributionToSpending,
  isIncomeCategoryName,
  isIncomeToReadyToAssign,
  isOnBudgetCashTx,
  isTransferTx,
} from "@/lib/budget";
import { getMonthLabel } from "@/lib/format";
import { isValidYearMonth, parseYearMonthFromDate } from "@/lib/money";
import { isBalanceAdjustmentTx, isOpeningBalanceTx } from "@/lib/opening-balance";
import { money } from "@/lib/money";
import type { Account, BudgetCategory, Transaction } from "@/lib/types";

export const ALL_ACCOUNTS_FILTER = "all";
export const ALL_MONTHS_PERIOD = "all";

export type LedgerTx = Pick<
  Transaction,
  | "id"
  | "account_id"
  | "amount"
  | "date"
  | "payee"
  | "memo"
  | "transfer_id"
  | "transfer_account_id"
  | "category_id"
  | "category_splits"
> & {
  account?: Pick<Account, "id" | "name" | "type"> | null;
  transfer_account?: Pick<Account, "id" | "name" | "type"> | null;
  category?: { icon?: string | null; name?: string | null } | null;
};

export type AmountTone = "in" | "out" | "neutral";

function accountName(
  tx: LedgerTx,
  accountId: string | null | undefined,
  accounts: Array<Pick<Account, "id" | "name">> = []
): string | null {
  if (!accountId) return null;
  if (tx.account?.id === accountId && tx.account.name) return tx.account.name;
  if (tx.transfer_account?.id === accountId && tx.transfer_account.name) {
    return tx.transfer_account.name;
  }
  return accounts.find((account) => account.id === accountId)?.name ?? null;
}

/**
 * Combined register: one row per transfer (outgoing). Account register: both
 * legs, so money leaves one account and arrives on the other.
 */
export function visibleLedgerTransactions<T extends LedgerTx>(
  transactions: T[],
  accountId?: string | null
): T[] {
  if (accountId) {
    return transactions.filter((tx) => tx.account_id === accountId);
  }

  const outgoingKeys = new Set(
    transactions
      .filter((tx) => isTransferTx(tx) && Number(tx.amount) < 0)
      .map((tx) => tx.transfer_id || tx.id)
  );

  return transactions.filter((tx) => {
    if (!isTransferTx(tx)) return true;
    if (Number(tx.amount) < 0) return true;
    return !outgoingKeys.has(tx.transfer_id || tx.id);
  });
}

export function transferSourceAccountId(tx: LedgerTx): string | null {
  if (!isTransferTx(tx)) return null;
  return Number(tx.amount) < 0 ? tx.account_id : tx.transfer_account_id ?? null;
}

export function transferTargetAccountId(tx: LedgerTx): string | null {
  if (!isTransferTx(tx)) return null;
  return Number(tx.amount) < 0 ? tx.transfer_account_id ?? null : tx.account_id;
}

/** "Konto A → Konto B" so both sides of a transfer are visible. */
export function transferDirectionLabel(
  tx: LedgerTx,
  accounts: Array<Pick<Account, "id" | "name">> = []
): string {
  if (!isTransferTx(tx)) return "";
  const fromName = accountName(tx, transferSourceAccountId(tx), accounts);
  const toName = accountName(tx, transferTargetAccountId(tx), accounts);
  if (fromName && toName) return `${fromName} → ${toName}`;
  if (Number(tx.amount) < 0 && toName) return `→ ${toName}`;
  if (Number(tx.amount) > 0 && fromName) return `← ${fromName}`;
  return "Transfer";
}

/** Negative opening debt is not a budget expense that needs a koperta. */
export function hasEnvelopeSplits(
  tx: Pick<LedgerTx, "category_splits"> | { category_splits?: LedgerTx["category_splits"] }
): boolean {
  return (tx.category_splits ?? []).some((line) => Boolean(line.category_id) && Number(line.amount) > 0);
}

/** Expense that still needs a koperta — matches the budget uncategorizedCount inbox. */
export function needsBudgetCategory(
  tx: Pick<LedgerTx, "amount" | "category_id" | "payee" | "memo" | "transfer_id" | "transfer_account_id"> & {
    category_splits?: LedgerTx["category_splits"];
  }
): boolean {
  if (Number(tx.amount) >= 0 || isTransferTx(tx) || isOpeningBalanceTx(tx) || isBalanceAdjustmentTx(tx) || tx.category_id) {
    return false;
  }
  return !hasEnvelopeSplits(tx);
}

export function uncategorizedQueueHref(year: number, month: number): string {
  return `/transactions?filter=uncategorized&year=${year}&month=${month}`;
}

export type ActivityBucketKind = "income" | "expense";

/** Where the Income / Expenses cards (month summary) lead: the month's list filtered to exactly the rows the card adds up. */
export function activityTransactionsHref(kind: ActivityBucketKind, year: number, month: number): string {
  return `/transactions?filter=${kind}&year=${year}&month=${month}`;
}

export const CATEGORY_QUERY_PARAM = "category";

/** Where a category row (dashboard, reports) leads: its month's transactions, or the uncategorized queue. */
export function categoryTransactionsHref(categoryId: string | null | undefined, year: number, month: number): string {
  if (!categoryId) return uncategorizedQueueHref(year, month);
  return `/transactions?${CATEGORY_QUERY_PARAM}=${encodeURIComponent(categoryId)}&year=${year}&month=${month}`;
}

/** Main category or any split line — the same rows the yearly report adds up for that category. */
export function matchesCategoryFilter(
  tx: Pick<LedgerTx, "category_id"> & { category_splits?: LedgerTx["category_splits"] },
  categoryId: string | null | undefined
): boolean {
  if (!categoryId) return true;
  if (tx.category_id === categoryId) return true;
  return (tx.category_splits ?? []).some((line) => line.category_id === categoryId && Number(line.amount) > 0);
}

export function readLedgerPeriod(
  searchParams: { get(name: string): string | null },
  fallbackYear: number,
  fallbackMonth: number
): { year: number; month: number; allMonths: boolean } {
  if (searchParams.get("months") === ALL_MONTHS_PERIOD || searchParams.get("period") === ALL_MONTHS_PERIOD) {
    return { year: fallbackYear, month: fallbackMonth, allMonths: true };
  }
  const year = Number(searchParams.get("year"));
  const month = Number(searchParams.get("month"));
  if (isValidYearMonth(year, month)) return { year, month, allMonths: false };
  return { year: fallbackYear, month: fallbackMonth, allMonths: false };
}

export function matchesLedgerKind(
  tx: Pick<
    LedgerTx,
    "amount" | "category_id" | "payee" | "memo" | "transfer_id" | "transfer_account_id" | "category_splits"
  >,
  kind: string
): boolean {
  if (kind === "expense") return Number(tx.amount) < 0 && !isTransferTx(tx) && !isOpeningBalanceTx(tx);
  if (kind === "income") return Number(tx.amount) > 0 && !isTransferTx(tx);
  if (kind === "transfer") return isTransferTx(tx);
  if (kind === "uncategorized") return needsBudgetCategory(tx);
  return true;
}

/** Subtitle after the date: budget destination, not a fake "Bez kategorii". */
export function transactionRegisterHint(
  tx: Pick<LedgerTx, "amount" | "payee" | "memo" | "transfer_id" | "transfer_account_id" | "category"> & {
    category_splits?: Array<{ category_id?: string | null; amount?: number | string | null }> | null;
  }
): string {
  if (isTransferTx(tx)) return "Transfer";
  if (isOpeningBalanceTx(tx)) return "Saldo konta";
  if (isBalanceAdjustmentTx(tx)) return Number(tx.amount) > 0 ? "Do rozdzielenia" : "Dług karty";
  if (Number(tx.amount) > 0) {
    const name = tx.category?.name?.trim();
    if (name && !isIncomeCategoryName(name)) return `${tx.category?.icon ?? ""} ${name}`.trim();
    return "Do rozdzielenia";
  }
  const splitCount = (tx.category_splits ?? []).filter((line) => line.category_id && Number(line.amount) > 0).length;
  if (splitCount > 1) return `Podział (${splitCount})`;
  if (tx.category?.name) return `${tx.category.icon ?? ""} ${tx.category.name}`.trim();
  return "Bez kategorii";
}

export function transactionAmountTone(
  tx: Pick<LedgerTx, "amount" | "transfer_id" | "transfer_account_id">,
  accountScoped: boolean
): AmountTone {
  if (isTransferTx(tx) && !accountScoped) return "neutral";
  return Number(tx.amount) < 0 ? "out" : "in";
}

export function transactionAmountClass(
  tx: Pick<LedgerTx, "amount" | "transfer_id" | "transfer_account_id">,
  accountScoped: boolean
): string {
  const tone = transactionAmountTone(tx, accountScoped);
  if (tone === "out") return "text-destructive";
  if (tone === "in") return "text-success";
  return "text-muted-foreground";
}

export type MonthGroup<T extends LedgerTx = LedgerTx> = {
  key: string;
  year: number;
  month: number;
  label: string;
  items: T[];
};

export type LedgerSort = "date" | "amount-desc" | "amount-asc";

export const LEDGER_SORT_OPTIONS: Array<{ value: LedgerSort; label: string }> = [
  { value: "date", label: "Najnowsze" },
  { value: "amount-desc", label: "Kwota: od największej" },
  { value: "amount-asc", label: "Kwota: od najmniejszej" },
];

/**
 * Kolejność wierszy listy. "date" zostawia porządek z API (najnowsze na górze);
 * sortowanie po kwocie porównuje wartość bezwzględną (wydatek −294 zł jest „większy” niż −15 zł),
 * a przy równych kwotach nowsze idą pierwsze. Nie modyfikuje wejścia.
 */
export function sortLedgerRows<T extends Pick<LedgerTx, "amount" | "date">>(rows: T[], sort: LedgerSort): T[] {
  if (sort === "date") return rows;
  const direction = sort === "amount-desc" ? -1 : 1;
  return [...rows].sort((a, b) => {
    const diff = Math.abs(Number(a.amount)) - Math.abs(Number(b.amount));
    if (Math.abs(diff) > 0.004) return diff * direction;
    return String(b.date).localeCompare(String(a.date));
  });
}

export function groupTransactionsByMonth<T extends LedgerTx>(transactions: T[]): MonthGroup<T>[] {
  const groups: MonthGroup<T>[] = [];
  const index = new Map<string, number>();
  for (const tx of transactions) {
    const ym = parseYearMonthFromDate(tx.date) ?? { year: 0, month: 0 };
    const key = `${ym.year}-${ym.month}`;
    let i = index.get(key);
    if (i == null) {
      i = groups.length;
      index.set(key, i);
      groups.push({
        key,
        year: ym.year,
        month: ym.month,
        label: ym.year > 0 ? getMonthLabel(ym.year, ym.month) : "Bez daty",
        items: [],
      });
    }
    groups[i]!.items.push(tx);
  }
  return groups;
}

export type ActivitySummaryOptions = {
  accounts?: Account[];
  categories?: Array<Pick<BudgetCategory, "id" | "kind" | "group_name" | "name"> & { payment_account_id?: string | null }>;
  /** Single-account register: raw money in/out on that account, transfers reported separately. */
  accountScoped?: boolean;
};

export type ActivitySummary = {
  income: number;
  /** Negative number: spending reported as a cash outflow. */
  expense: number;
  transferIn: number;
  transferOut: number;
  net: number;
};

/**
 * Combined register: the same rules as Przepływy / raport roczny.
 * Income = inflows that feed Ready to Assign (on-budget cash accounts, no card
 * refunds, no "Korekta salda", no opening balances, refunds on an expense
 * envelope reduce spending instead). Spending = contributionToSpending, so card
 * purchases count, card payments / transfers / corrections do not.
 *
 * Single-account register: every non-transfer row on that account is money in or
 * out, except opening balances and balance corrections, which only move the balance.
 */
export type ActivityBucket = "income" | "expense" | "transferIn" | "transferOut";

/**
 * Which summary card a ledger row feeds, and by how much (signed, in zł).
 * Null = the row only moves a balance (opening balance, "Korekta salda",
 * tracking account) and belongs to no card.
 */
export function activityContribution<T extends LedgerTx>(
  tx: T,
  options: ActivitySummaryOptions = {}
): { bucket: ActivityBucket; amount: number } | null {
  const accounts = options.accounts ?? [];
  const categories = options.categories ?? [];
  const amount = Number(tx.amount);
  if (!Number.isFinite(amount)) return null;
  if (isTransferTx(tx)) {
    return amount >= 0 ? { bucket: "transferIn", amount } : { bucket: "transferOut", amount };
  }
  if (isOpeningBalanceTx(tx) || isBalanceAdjustmentTx(tx)) return null;

  if (options.accountScoped) {
    return amount >= 0 ? { bucket: "income", amount } : { bucket: "expense", amount };
  }

  if (isIncomeToReadyToAssign(tx, accounts, categories)) return { bucket: "income", amount };
  if (!isOnBudgetCashTx(tx, accounts)) return null;
  const spent = contributionToSpending(tx, accounts, categories);
  if (spent === 0) return null;
  return { bucket: "expense", amount: money(-spent) };
}

/** Rows behind the Przychody / Wydatki card: exactly the ones summed into it. */
export function matchesActivityBucket<T extends LedgerTx>(
  tx: T,
  bucket: "income" | "expense",
  options: ActivitySummaryOptions = {}
): boolean {
  return activityContribution(tx, options)?.bucket === bucket;
}

export function accountActivitySummary<T extends LedgerTx>(
  transactions: T[],
  options: ActivitySummaryOptions = {}
): ActivitySummary {
  let income = 0;
  let expense = 0;
  let transferIn = 0;
  let transferOut = 0;
  for (const tx of transactions) {
    const hit = activityContribution(tx, options);
    if (!hit) continue;
    if (hit.bucket === "income") income = money(income + hit.amount);
    else if (hit.bucket === "expense") expense = money(expense + hit.amount);
    else if (hit.bucket === "transferIn") transferIn = money(transferIn + hit.amount);
    else transferOut = money(transferOut + hit.amount);
  }
  return {
    income,
    expense,
    transferIn,
    transferOut,
    net: money(income + expense + transferIn + transferOut),
  };
}

export function readAccountFilter(value: string | null | undefined): string | undefined {
  const id = value?.trim() ?? "";
  if (!id || id === ALL_ACCOUNTS_FILTER) return undefined;
  return id;
}
