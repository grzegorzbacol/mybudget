import { isLiabilityAccountType, isOnBudget } from "./budget";
import { foldText } from "./category-search";
import { money } from "./money";
import type { Account } from "./types";

export type CashSplit = {
  cash: Account[];
  bank: Account[];
  debts: Account[];
  tracked: Account[];
  cashTotal: number;
  bankTotal: number;
  /** Gotówka + konta w budżecie (bez kart i kont śledzonych). */
  total: number;
  debtTotal: number;
};

const sum = (rows: Account[]) => money(rows.reduce((acc, row) => acc + (Number(row.balance) || 0), 0));

/** Gotówka to typ „cash” albo konto tak nazwane (bywa założone jako bankowe). */
export const isCashAccount = (account: Pick<Account, "name" | "type">) => account.type === "cash" || foldText(account.name ?? "").startsWith("gotowka");

/** Gdzie leżą pieniądze: gotówka, konta w budżecie, karty/długi i konta śledzone osobno. */
export function splitCashAndBank(accounts: Account[]): CashSplit {
  const cash: Account[] = [];
  const bank: Account[] = [];
  const debts: Account[] = [];
  const tracked: Account[] = [];
  for (const account of accounts) {
    if (isLiabilityAccountType(account.type)) debts.push(account);
    else if (!isOnBudget(account)) tracked.push(account);
    else if (isCashAccount(account)) cash.push(account);
    else bank.push(account);
  }
  const cashTotal = sum(cash);
  const bankTotal = sum(bank);
  return {
    cash,
    bank,
    debts,
    tracked,
    cashTotal,
    bankTotal,
    total: money(cashTotal + bankTotal),
    // Dług bywa zapisany jako dodatni — zawsze pokazujemy go ze znakiem minus.
    debtTotal: money(-debts.reduce((acc, row) => acc + Math.abs(Number(row.balance) || 0), 0)),
  };
}
