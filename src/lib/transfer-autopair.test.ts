import { describe, expect, it } from "vitest";
import { planTransferAutoPairs, transferLegMemo, transferLegPayee, type AutoPairTx } from "./transfer-autopair";

const names = new Map([
  ["bonea", "BONEA"],
  ["mbank", "mBank eKonto"],
  ["cash", "Gotówka"],
]);
const imported = new Set(["bonea", "mbank"]);

function row(partial: Partial<AutoPairTx> & Pick<AutoPairTx, "id" | "account_id" | "amount">): AutoPairTx {
  return { date: "2026-12-10", payee: "X", source: "import", category_id: null, ...partial };
}

describe("planTransferAutoPairs", () => {
  it("paruje nogę oznaczoną po IBAN-ie z wierszem na koncie docelowym", () => {
    const out = row({
      id: "o",
      account_id: "bonea",
      amount: -9000,
      payee: "Transfer → mBank eKonto",
      transfer_id: "t-1",
      transfer_account_id: "mbank",
    });
    const inn = row({ id: "i", account_id: "mbank", amount: 9000, payee: "BONEA GRZEGORZ B", date: "2026-12-11" });
    const other = row({ id: "x", account_id: "mbank", amount: 9000, payee: "Ktoś inny", date: "2026-12-20" });
    const plan = planTransferAutoPairs([out, inn, other], { accountNames: names, importedAccountIds: imported });
    expect(plan.pairs).toHaveLength(1);
    const [legOut, legIn] = plan.pairs[0]!;
    expect(legOut.id).toBe("o");
    expect(legIn.id).toBe("i");
    expect(legIn.row).toMatchObject({
      transfer_id: "t-1",
      transfer_account_id: "bonea",
      category_id: null,
      payee: "Transfer ← BONEA",
      memo: "BONEA GRZEGORZ B",
    });
    expect(legOut.row).toMatchObject({ transfer_id: "t-1", transfer_account_id: "mbank" });
  });

  it("łączy dwie połówki z obu feedów bankowych w jeden transfer_id", () => {
    const out = row({ id: "o", account_id: "bonea", amount: -500, transfer_id: "t-a", transfer_account_id: "mbank" });
    const inn = row({ id: "i", account_id: "mbank", amount: 500, transfer_id: "t-b", transfer_account_id: "bonea" });
    const plan = planTransferAutoPairs([out, inn], { accountNames: names, importedAccountIds: imported });
    expect(plan.pairs).toHaveLength(1);
    expect(plan.pairs[0]![0].row.transfer_id).toBe("t-a");
    expect(plan.pairs[0]![1].row.transfer_id).toBe("t-a");
  });

  it("bez IBAN-u paruje tylko importy między kontami bankowymi w oknie 3 dni", () => {
    const out = row({ id: "o", account_id: "bonea", amount: -9000, payee: "GRZEGORZ BĄCOL" });
    const inn = row({ id: "i", account_id: "mbank", amount: 9000, payee: "BONEA GRZEGORZ B" });
    const cashOut = row({ id: "c1", account_id: "cash", amount: -120, source: "manual" });
    const cashIn = row({ id: "c2", account_id: "mbank", amount: 120, payee: "Wpłata" });
    const late = row({ id: "l", account_id: "mbank", amount: 250, date: "2026-12-20" });
    const lateOut = row({ id: "lo", account_id: "bonea", amount: -250, date: "2026-12-10" });
    const plan = planTransferAutoPairs([out, inn, cashOut, cashIn, late, lateOut], {
      accountNames: names,
      importedAccountIds: imported,
    });
    expect(plan.pairs.map(([a, b]) => [a.id, b.id])).toEqual([["o", "i"]]);
    expect(plan.pairs[0]![0].row).toMatchObject({ payee: "Transfer → mBank eKonto", memo: "GRZEGORZ BĄCOL" });
    expect(plan.pairs[0]![0].revert).toMatchObject({ payee: "GRZEGORZ BĄCOL", transfer_id: null });
  });

  it("pomija gotowe transfery, korekty salda i saldo początkowe", () => {
    const done1 = row({ id: "d1", account_id: "bonea", amount: -100, transfer_id: "t", transfer_account_id: "mbank" });
    const done2 = row({ id: "d2", account_id: "mbank", amount: 100, transfer_id: "t", transfer_account_id: "bonea" });
    const corr = row({ id: "k", account_id: "bonea", amount: -300, payee: "Korekta salda" });
    const open = row({ id: "s", account_id: "mbank", amount: 300, payee: "Saldo początkowe" });
    const plan = planTransferAutoPairs([done1, done2, corr, open], { accountNames: names, importedAccountIds: imported });
    expect(plan.pairs).toHaveLength(0);
  });
});

describe("etykiety nogi transferu", () => {
  it("payee wg kierunku, kontrahent z banku zostaje w notatce", () => {
    expect(transferLegPayee(-1, "mBank")).toBe("Transfer → mBank");
    expect(transferLegPayee(1, undefined)).toBe("Transfer ← konto");
    expect(transferLegMemo({ payee: "GRZEGORZ BĄCOL", memo: null })).toBe("GRZEGORZ BĄCOL");
    expect(transferLegMemo({ payee: "GRZEGORZ BĄCOL", memo: "Przelew własny" })).toBe("GRZEGORZ BĄCOL · Przelew własny");
    expect(transferLegMemo({ payee: "Transfer → X", memo: "" })).toBeNull();
  });
});
