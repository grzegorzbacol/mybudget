import { describe, expect, it } from "vitest";
import { splitCashAndBank } from "./cash-split";
import type { Account } from "./types";

const account = (id: string, type: Account["type"], balance: number, on_budget = true) =>
  ({ id, name: id, type, balance, on_budget }) as Account;

describe("splitCashAndBank", () => {
  it("separates cash, bank accounts, debts and tracked accounts", () => {
    const split = splitCashAndBank([
      account("portfel", "cash", 200.1),
      account("mbank", "checking", 1000.2),
      account("oszcz", "savings", 500),
      account("karta", "credit", -300),
      account("ike", "investment", 9000, false),
    ]);
    expect(split.cashTotal).toBe(200.1);
    expect(split.bankTotal).toBe(1500.2);
    expect(split.total).toBe(1700.3);
    expect(split.debtTotal).toBe(-300);
    expect(split.tracked.map((a) => a.id)).toEqual(["ike"]);
  });

  it("counts an account named Gotówka as cash even when its type is checking", () => {
    const split = splitCashAndBank([account("Gotówka", "checking", 80), account("mBank", "checking", 20)]);
    expect(split.cashTotal).toBe(80);
    expect(split.bankTotal).toBe(20);
  });
});
