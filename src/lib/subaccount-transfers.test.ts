import { describe, expect, it } from "vitest";
import {
  detectSubaccountTransfer,
  isVatSubaccountName,
  needsSubaccountTarget,
  planSubaccountTransfer,
  selectVatRows,
} from "./subaccount-transfers";

describe("detectSubaccountTransfer", () => {
  it("rozpoznaje podzieloną płatność po komunikacie /VAT/…/IDC/ i tytule PRZELEW VAT", () => {
    expect(
      detectSubaccountTransfer({
        payee: "Firma Jan Kowalski ul. Przykładowa 1",
        memo: "/VAT/2530,00/IDC/1234563218/INV/1/11/2026 · PP/PRZELEW VAT WYCHODZĄCY TECHN.",
      })
    ).toBe("vat");
    expect(detectSubaccountTransfer({ payee: "PRZELEW VAT PRZYCHODZĄCY TECHN.", memo: "" })).toBe("vat");
  });

  it("rozpoznaje Cele mBanku w obie strony", () => {
    expect(detectSubaccountTransfer({ payee: "CEL · PRZELEW NA TWOJE CELE", memo: null })).toBe("savings_goal");
    expect(detectSubaccountTransfer({ payee: "CEL SKARBONKA · WYPŁATA Z CELU", memo: "" })).toBe("savings_goal");
  });

  it("zapłata od klienta / do dostawcy w split payment to nie przelew VAT, choć niesie /VAT/…/IDC/", () => {
    expect(
      detectSubaccountTransfer({
        payee: "KONTRAHENT SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
        memo: "/VAT/2530,00/IDC/1234563218/INV/1/11/2026 · PP/PRZELEW ZEWNĘTRZNY",
      })
    ).toBeNull();
  });

  it("nie łapie zwykłych zakupów ani faktur z VAT w nazwie", () => {
    expect(detectSubaccountTransfer({ payee: "Lidl Ruda Śląska", memo: "VAT 23%" })).toBeNull();
    expect(detectSubaccountTransfer({ payee: "Uber *trip", memo: "cel podróży" })).toBeNull();
    expect(detectSubaccountTransfer({ payee: "Celina Nowak", memo: "" })).toBeNull();
  });
});

describe("needsSubaccountTarget", () => {
  it("gaśnie, gdy wiersz jest już transferem", () => {
    expect(needsSubaccountTarget({ payee: "CEL · PRZELEW NA TWOJE CELE", transfer_id: "t1", transfer_account_id: "sav" })).toBeNull();
    expect(needsSubaccountTarget({ payee: "Transfer → Oszczędności", memo: "CEL · PRZELEW NA TWOJE CELE" })).toBeNull();
    expect(needsSubaccountTarget({ payee: "CEL · PRZELEW NA TWOJE CELE" })).toBe("savings_goal");
  });
});

describe("planSubaccountTransfer", () => {
  const base = {
    familyId: "fam",
    userId: "u1",
    subaccountId: "vat",
    subaccountName: "Subkonto VAT",
    accountName: "Firma mBank",
  };

  it("−X: istniejący wiersz zostaje na koncie, druga noga +X ląduje na subkoncie", () => {
    const plan = planSubaccountTransfer({
      ...base,
      tx: {
        id: "t1",
        account_id: "main",
        amount: -2530,
        date: "2026-12-09",
        payee: "Firma Jan Kowalski",
        memo: "/VAT/2530,00/IDC/1234563218/INV/1/11/2026",
        source: "import",
      },
    });
    expect(plan.existing).toMatchObject({
      transfer_account_id: "vat",
      category_id: null,
      payee: "Transfer → Subkonto VAT",
      memo: "Firma Jan Kowalski · /VAT/2530,00/IDC/1234563218/INV/1/11/2026",
    });
    expect(plan.counterpart).toMatchObject({
      account_id: "vat",
      transfer_account_id: "main",
      amount: 2530,
      payee: "Transfer ← Firma mBank",
      date: "2026-12-09",
      cleared: true,
    });
    expect(plan.counterpart.transfer_id).toBe(plan.existing.transfer_id);
    expect(plan.existing).not.toHaveProperty("account_id");
  });

  it("+X: powrót z subkonta daje nogę −X na subkoncie", () => {
    const plan = planSubaccountTransfer({
      ...base,
      tx: { id: "t2", account_id: "main", amount: 4000, date: "2026-12-06", payee: "PRZELEW VAT PRZYCHODZĄCY", memo: null, source: "import" },
    });
    expect(plan.existing.payee).toBe("Transfer ← Subkonto VAT");
    expect(plan.counterpart).toMatchObject({ amount: -4000, payee: "Transfer → Firma mBank" });
  });
});

describe("selectVatRows", () => {
  it("bierze tylko wiersze z wyciągów, które nie są jeszcze transferem", () => {
    const rows = [
      { id: "a", account_id: "m", amount: -2530, date: "2026-12-09", payee: "X", memo: "PP/PRZELEW VAT WYCHODZĄCY TECHN.", source: "import" },
      { id: "b", account_id: "m", amount: -2530, date: "2026-12-09", payee: "X", memo: "PP/PRZELEW VAT WYCHODZĄCY TECHN.", source: "manual" },
      { id: "c", account_id: "m", amount: -2530, date: "2026-12-09", payee: "Transfer → Subkonto VAT", memo: "/VAT/…", source: "import", transfer_id: "t" },
      { id: "d", account_id: "m", amount: -50, date: "2026-12-09", payee: "Lidl", memo: null, source: "import" },
    ];
    expect(selectVatRows(rows).map((row) => row.id)).toEqual(["a"]);
  });
});

describe("isVatSubaccountName", () => {
  it("akceptuje różne nazwy rachunku VAT, odrzuca inne", () => {
    expect(isVatSubaccountName("Subkonto VAT")).toBe(true);
    expect(isVatSubaccountName(" konto vat ")).toBe(true);
    expect(isVatSubaccountName("VAT")).toBe(true);
    expect(isVatSubaccountName("FIRMA VAT")).toBe(true);
    expect(isVatSubaccountName("Konto firmowe")).toBe(false);
    expect(isVatSubaccountName("Vatikan travel")).toBe(false);
  });
});
