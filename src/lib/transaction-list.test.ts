import { describe, expect, it } from "vitest";
import {
  accountActivitySummary,
  groupTransactionsByMonth,
  matchesActivityBucket,
  matchesLedgerKind,
  readAccountFilter,
  activityTransactionsHref,
  categoryTransactionsHref,
  sortLedgerRows,
  matchesCategoryFilter,
  readLedgerPeriod,
  transactionAmountTone,
  transactionRegisterHint,
  transferDirectionLabel,
  uncategorizedQueueHref,
  visibleLedgerTransactions,
} from "./transaction-list";
import { money } from "./money";
import type { Account, BudgetCategory, Transaction } from "./types";

function tx(partial: Partial<Transaction> & Pick<Transaction, "id" | "account_id" | "amount">): Transaction {
  return {
    family_id: "fam",
    category_id: null,
    added_by: null,
    payee: "X",
    memo: "",
    date: "2026-09-10",
    cleared: true,
    source: "manual",
    receipt_url: null,
    created_at: "2026-09-10T10:00:00Z",
    ...partial,
  };
}

const checking = { id: "checking", name: "mBank", type: "checking" as const };
const cash = { id: "cash", name: "Gotówka", type: "cash" as const };

const out = tx({
  id: "out",
  account_id: "checking",
  transfer_account_id: "cash",
  transfer_id: "pair-1",
  amount: -200,
  payee: "Transfer → Gotówka",
  account: checking as Transaction["account"],
  transfer_account: cash as Transaction["transfer_account"],
});
const inn = tx({
  id: "in",
  account_id: "cash",
  transfer_account_id: "checking",
  transfer_id: "pair-1",
  amount: 200,
  payee: "Transfer ← mBank",
  date: "2026-08-03",
  account: cash as Transaction["account"],
  transfer_account: checking as Transaction["transfer_account"],
});
const grocery = tx({
  id: "g",
  account_id: "checking",
  amount: -32.4,
  payee: "Biedronka",
  category_id: "food",
});
const salary = tx({
  id: "s",
  account_id: "checking",
  amount: 8000,
  payee: "Wynagrodzenie",
  date: "2026-08-01",
});

describe("visibleLedgerTransactions", () => {
  it("shows a transfer once in the combined register (outgoing leg)", () => {
    const visible = visibleLedgerTransactions([out, inn, grocery]);
    expect(visible.map((row) => row.id)).toEqual(["out", "g"]);
  });

  it("keeps an unpaired incoming transfer so money is not hidden", () => {
    const visible = visibleLedgerTransactions([inn, grocery]);
    expect(visible.map((row) => row.id)).toEqual(["in", "g"]);
  });

  it("on a source account, the transfer decreases the balance", () => {
    const visible = visibleLedgerTransactions([out, inn, grocery], "checking");
    expect(visible.map((row) => row.id)).toEqual(["out", "g"]);
    expect(visible.find((row) => row.id === "out")?.amount).toBe(-200);
  });

  it("on a destination account, the same transfer increases the balance", () => {
    const visible = visibleLedgerTransactions([out, inn, grocery], "cash");
    expect(visible).toEqual([inn]);
    expect(visible[0]?.amount).toBe(200);
  });
});

describe("transferDirectionLabel", () => {
  it("labels both accounts from the outgoing leg", () => {
    expect(transferDirectionLabel(out)).toBe("mBank → Gotówka");
  });

  it("labels both accounts from the incoming leg", () => {
    expect(transferDirectionLabel(inn)).toBe("mBank → Gotówka");
  });

  it("resolves names from the accounts list when joins are missing", () => {
    expect(
      transferDirectionLabel(
        tx({
          id: "t",
          account_id: "checking",
          transfer_account_id: "cash",
          transfer_id: "pair-1",
          amount: -50,
        }),
        [checking, cash]
      )
    ).toBe("mBank → Gotówka");
  });
});

describe("transactionAmountTone", () => {
  it("mutes transfers in the combined register and colors them per account", () => {
    expect(transactionAmountTone(out, false)).toBe("neutral");
    expect(transactionAmountTone(out, true)).toBe("out");
    expect(transactionAmountTone(inn, true)).toBe("in");
    expect(transactionAmountTone(grocery, false)).toBe("out");
    expect(transactionAmountTone(salary, true)).toBe("in");
  });
});

describe("groupTransactionsByMonth", () => {
  it("keeps newest-first groups from the already sorted register", () => {
    const groups = groupTransactionsByMonth([grocery, salary]);
    expect(groups.map((group) => group.label)).toEqual(["wrzesień 2026", "sierpień 2026"]);
    expect(groups[0]?.items.map((row) => row.id)).toEqual(["g"]);
    expect(groups[1]?.items.map((row) => row.id)).toEqual(["s"]);
  });
});

describe("accountActivitySummary", () => {
  const accounts = [
    { id: "checking", name: "mBank", type: "checking", on_budget: true },
    { id: "cash", name: "Gotówka", type: "cash", on_budget: true },
    { id: "card", name: "Karta", type: "credit", on_budget: true },
    { id: "ike", name: "IKE", type: "investment", on_budget: false },
  ] as unknown as Account[];
  const categories = [
    { id: "food", kind: "expense", group_name: "Dom", name: "Jedzenie" },
    { id: "pay", kind: "income", group_name: "Przychody", name: "Wynagrodzenie" },
  ] as unknown as BudgetCategory[];

  it("splits income, spend and both transfer legs", () => {
    const summary = accountActivitySummary([out, grocery, salary], { accounts, categories });
    expect(summary.income).toBe(8000);
    expect(summary.expense).toBe(-32.4);
    expect(summary.transferOut).toBe(-200);
    expect(summary.transferIn).toBe(0);
    expect(summary.net).toBe(8000 - 32.4 - 200);
  });

  it("ignores balance corrections and tracking accounts, like Przepływy", () => {
    const correctionUp = tx({ id: "k1", account_id: "cash", amount: 1500, payee: "Korekta salda" });
    const correctionDown = tx({ id: "k2", account_id: "checking", amount: -321.5, payee: "Korekta salda" });
    const offBudget = tx({ id: "ike1", account_id: "ike", amount: 2000, payee: "Wpłata IKE" });
    const offBudgetFee = tx({ id: "ike2", account_id: "ike", amount: -19, payee: "Opłata" });
    const summary = accountActivitySummary(
      [correctionUp, correctionDown, offBudget, offBudgetFee, grocery, salary],
      { accounts, categories }
    );
    expect(summary.income).toBe(8000);
    expect(summary.expense).toBe(-32.4);
    expect(summary.net).toBe(money(8000 - 32.4));
  });

  it("treats card refunds and envelope refunds as less spending, not income", () => {
    const cardBuy = tx({ id: "c1", account_id: "card", amount: -300, payee: "Allegro", category_id: "food" });
    const cardRefund = tx({ id: "c2", account_id: "card", amount: 100, payee: "Allegro zwrot" });
    const envelopeRefund = tx({ id: "r1", account_id: "checking", amount: 40, payee: "Zwrot", category_id: "food" });
    const summary = accountActivitySummary([cardBuy, cardRefund, envelopeRefund, salary], { accounts, categories });
    expect(summary.income).toBe(8000);
    expect(summary.expense).toBe(-160);
    expect(summary.net).toBe(7840);
  });

  it("single account register: raw money in/out, corrections still skipped", () => {
    const correction = tx({ id: "k1", account_id: "card", amount: 50, payee: "Korekta salda" });
    const cardRefund = tx({ id: "c2", account_id: "card", amount: 100, payee: "Allegro zwrot" });
    const cardBuy = tx({ id: "c1", account_id: "card", amount: -300, payee: "Allegro" });
    const summary = accountActivitySummary([correction, cardRefund, cardBuy], {
      accounts,
      categories,
      accountScoped: true,
    });
    expect(summary.income).toBe(100);
    expect(summary.expense).toBe(-300);
    expect(summary.net).toBe(-200);
  });

  it("card filter lists exactly the rows the card sums", () => {
    const correction = tx({ id: "k1", account_id: "cash", amount: 1500, payee: "Korekta salda" });
    const offBudgetFee = tx({ id: "ike2", account_id: "ike", amount: -19, payee: "Opłata" });
    const cardBuy = tx({ id: "c1", account_id: "card", amount: -300, payee: "Allegro", category_id: "food" });
    const cardRefund = tx({ id: "c2", account_id: "card", amount: 100, payee: "Allegro zwrot" });
    const envelopeRefund = tx({ id: "r1", account_id: "checking", amount: 40, payee: "Zwrot", category_id: "food" });
    const rows = [out, inn, grocery, salary, correction, offBudgetFee, cardBuy, cardRefund, envelopeRefund];
    const opts = { accounts, categories };

    const incomeRows = rows.filter((row) => matchesActivityBucket(row, "income", opts));
    const expenseRows = rows.filter((row) => matchesActivityBucket(row, "expense", opts));
    expect(incomeRows.map((row) => row.id)).toEqual(["s"]);
    expect(expenseRows.map((row) => row.id).sort()).toEqual(["c1", "c2", "g", "r1"]);

    const summary = accountActivitySummary(rows, opts);
    expect(accountActivitySummary(incomeRows, opts).income).toBe(summary.income);
    expect(accountActivitySummary(expenseRows, opts).expense).toBe(summary.expense);
  });

  it("card filter on a single account: sign decides, corrections stay out", () => {
    const correction = tx({ id: "k1", account_id: "card", amount: 50, payee: "Korekta salda" });
    const cardRefund = tx({ id: "c2", account_id: "card", amount: 100, payee: "Allegro zwrot" });
    const cardBuy = tx({ id: "c1", account_id: "card", amount: -300, payee: "Allegro" });
    const opts = { accounts, categories, accountScoped: true };
    expect(matchesActivityBucket(cardRefund, "income", opts)).toBe(true);
    expect(matchesActivityBucket(cardBuy, "expense", opts)).toBe(true);
    expect(matchesActivityBucket(correction, "income", opts)).toBe(false);
    expect(matchesActivityBucket(out, "expense", opts)).toBe(false);
  });
});

describe("readAccountFilter", () => {
  it("treats all / empty as no account filter", () => {
    expect(readAccountFilter("all")).toBeUndefined();
    expect(readAccountFilter("")).toBeUndefined();
    expect(readAccountFilter("checking")).toBe("checking");
  });
});

describe("opening balances in the register", () => {
  const opening = tx({
    id: "open",
    account_id: "card",
    amount: -3133.02,
    payee: "Saldo początkowe",
    memo: "Opening balance",
  });
  const groceryUncat = tx({
    id: "g2",
    account_id: "checking",
    amount: -12,
    payee: "Żabka",
  });

  it("is not an expense to classify and does not say Bez kategorii", () => {
    expect(matchesLedgerKind(opening, "uncategorized")).toBe(false);
    expect(matchesLedgerKind(opening, "expense")).toBe(false);
    expect(matchesLedgerKind(opening, "all")).toBe(true);
    expect(matchesLedgerKind(groceryUncat, "uncategorized")).toBe(true);
    expect(transactionRegisterHint(opening)).toBe("Saldo konta");
    expect(transactionRegisterHint(groceryUncat)).toBe("Bez kategorii");
    expect(transactionRegisterHint(salary)).toBe("Do rozdzielenia");
    const cardAdjustment = tx({ id: "adj", account_id: "cc", amount: -12512.98, payee: "Korekta salda" });
    const cashAdjustment = tx({ id: "adj-cash", account_id: "checking", amount: 446.61, payee: "Korekta salda" });
    expect(matchesLedgerKind(cardAdjustment, "uncategorized")).toBe(false);
    expect(transactionRegisterHint(cardAdjustment)).toBe("Dług karty");
    expect(transactionRegisterHint(cashAdjustment)).toBe("Do rozdzielenia");
  });

  it("does not treat a split receipt as Bez kategorii", () => {
    const split = tx({
      id: "split",
      account_id: "checking",
      amount: -100,
      payee: "Biedronka",
      category_splits: [
        { category_id: "food", amount: 70 },
        { category_id: "fun", amount: 30 },
      ],
    });
    expect(matchesLedgerKind(split, "uncategorized")).toBe(false);
    expect(transactionRegisterHint(split)).toBe("Podział (2)");
  });

  it("opens the uncategorized queue on the budget month", () => {
    expect(uncategorizedQueueHref(2026, 8)).toBe("/transactions?filter=uncategorized&year=2026&month=8");
    const params = new URLSearchParams("filter=uncategorized&year=2026&month=8");
    expect(readLedgerPeriod(params, 2026, 9)).toEqual({ year: 2026, month: 8, allMonths: false });
  });

  it("links a dashboard category row to its month's transactions", () => {
    expect(categoryTransactionsHref("cat-1", 2026, 12)).toBe("/transactions?category=cat-1&year=2026&month=12");
    expect(categoryTransactionsHref(null, 2026, 12)).toBe(uncategorizedQueueHref(2026, 12));
    expect(activityTransactionsHref("income", 2026, 12)).toBe("/transactions?filter=income&year=2026&month=12");
    expect(activityTransactionsHref("expense", 2026, 1)).toBe("/transactions?filter=expense&year=2026&month=1");
  });

  it("matches a category by main envelope or by split line", () => {
    const main = tx({ id: "a", account_id: "checking", amount: -10, category_id: "cat-1" });
    const split = tx({
      id: "b",
      account_id: "checking",
      amount: -30,
      category_id: null,
      category_splits: [
        { category_id: "cat-1", amount: 10 },
        { category_id: "cat-2", amount: 20 },
      ],
    });
    const other = tx({ id: "c", account_id: "checking", amount: -5, category_id: "cat-2" });
    expect(matchesCategoryFilter(main, "cat-1")).toBe(true);
    expect(matchesCategoryFilter(split, "cat-1")).toBe(true);
    expect(matchesCategoryFilter(other, "cat-1")).toBe(false);
    expect(matchesCategoryFilter(other, null)).toBe(true);
  });

  it("does not count opening debt as account spending", () => {
    const summary = accountActivitySummary([opening, grocery]);
    expect(summary.expense).toBe(-32.4);
    expect(summary.net).toBe(-32.4);
  });
});

describe("sortLedgerRows", () => {
  const rows = [
    { id: "a", amount: -15, date: "2026-12-14" },
    { id: "b", amount: -294.36, date: "2026-12-14" },
    { id: "c", amount: 2500, date: "2026-12-10" },
    { id: "d", amount: -15, date: "2026-12-15" },
  ];

  it("keeps API order for date", () => {
    expect(sortLedgerRows(rows, "date")).toBe(rows);
  });

  it("orders by absolute amount, newest first on ties, without mutating input", () => {
    const desc = sortLedgerRows(rows, "amount-desc").map((r) => r.id);
    const asc = sortLedgerRows(rows, "amount-asc").map((r) => r.id);
    expect(desc).toEqual(["c", "b", "d", "a"]);
    expect(asc).toEqual(["d", "a", "b", "c"]);
    expect(rows.map((r) => r.id)).toEqual(["a", "b", "c", "d"]);
  });
});
