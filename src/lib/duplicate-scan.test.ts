import { describe, expect, it } from "vitest";
import {
  buildCrossAccountMatcher,
  buildDuplicateMatcher,
  findImportDuplicatePairs,
  type DuplicateScanTx,
} from "./duplicate-scan";

function tx(partial: Partial<DuplicateScanTx> & { id: string }): DuplicateScanTx {
  return {
    account_id: "acc-1",
    date: "2026-12-05",
    amount: -87.43,
    payee: "LIDL SP. Z O.O. /RUDA SL.",
    source: "import",
    category_id: null,
    transfer_id: null,
    ...partial,
  };
}

describe("findImportDuplicatePairs", () => {
  it("pairs a Lidl receipt with a bank CSV row (same date+amount) and keeps the receipt", () => {
    const lidl = tx({ id: "tx-lidl", payee: "Lidl Ruda Śląska", category_id: "cat-1" });
    const bank = tx({ id: "tx-bank" });
    const pairs = findImportDuplicatePairs([bank, lidl], new Set(["tx-lidl"]));
    expect(pairs).toHaveLength(1);
    expect(pairs[0].keep.id).toBe("tx-lidl");
    expect(pairs[0].drop.id).toBe("tx-bank");
    expect(pairs[0].exactDate).toBe(true);
  });

  it("pairs rows one day apart (purchase date vs booking date), marked as inexact", () => {
    const lidl = tx({ id: "tx-lidl", date: "2026-12-05", payee: "Lidl Ruda Śląska" });
    const bank = tx({ id: "tx-bank", date: "2026-12-06" });
    const pairs = findImportDuplicatePairs([lidl, bank], new Set(["tx-lidl"]));
    expect(pairs).toHaveLength(1);
    expect(pairs[0].keep.id).toBe("tx-lidl");
    expect(pairs[0].exactDate).toBe(false);
  });

  it("does not pair rows more than a day apart, on other accounts or with other amounts", () => {
    const base = tx({ id: "a" });
    expect(findImportDuplicatePairs([base, tx({ id: "b", date: "2026-12-08" })], new Set())).toEqual([]);
    expect(findImportDuplicatePairs([base, tx({ id: "b", account_id: "acc-2" })], new Set())).toEqual([]);
    expect(findImportDuplicatePairs([base, tx({ id: "b", amount: -87.44 })], new Set())).toEqual([]);
  });

  it("does not pair two receipt-linked transactions (two real Lidl receipts)", () => {
    const a = tx({ id: "a", payee: "Lidl Ruda Śląska" });
    const b = tx({ id: "b", payee: "Lidl Ruda Śląska" });
    expect(findImportDuplicatePairs([a, b], new Set(["a", "b"]))).toEqual([]);
  });

  it("does not pair two manual entries, but pairs manual with import and keeps the manual one", () => {
    const manualA = tx({ id: "a", source: "manual", category_id: "cat-1" });
    const manualB = tx({ id: "b", source: "manual" });
    expect(findImportDuplicatePairs([manualA, manualB], new Set())).toEqual([]);

    const imported = tx({ id: "imp" });
    const pairs = findImportDuplicatePairs([imported, manualA], new Set());
    expect(pairs).toHaveLength(1);
    expect(pairs[0].keep.id).toBe("a");
    expect(pairs[0].drop.id).toBe("imp");
  });

  it("skips transfer legs and zero amounts", () => {
    const leg = tx({ id: "leg", transfer_id: "tr-1" });
    const imported = tx({ id: "imp" });
    expect(findImportDuplicatePairs([leg, imported], new Set())).toEqual([]);
    expect(
      findImportDuplicatePairs([tx({ id: "z1", amount: 0 }), tx({ id: "z2", amount: 0 })], new Set())
    ).toEqual([]);
  });

  it("pairs each copy at most once (three rows → one pair + one leftover)", () => {
    const lidl = tx({ id: "tx-lidl", payee: "Lidl Ruda Śląska" });
    const bank1 = tx({ id: "b1" });
    const bank2 = tx({ id: "b2" });
    const pairs = findImportDuplicatePairs([lidl, bank1, bank2], new Set(["tx-lidl"]));
    // lidl+b1 sparowane; b2 z kolei paruje się... nie — b1 i lidl zużyte, b2 zostaje bez pary
    // (dwa wiersze banku o tej samej kwocie mogą być dwoma zakupami).
    expect(pairs).toHaveLength(1);
    const ids = new Set([pairs[0].keep.id, pairs[0].drop.id]);
    expect(ids.has("tx-lidl")).toBe(true);
  });
});

describe("buildDuplicateMatcher", () => {
  const pool = [
    { id: "r-1", account_id: "acc-1", date: "2026-12-05", amount: -87.43 },
    { id: "r-2", account_id: "acc-1", date: "2026-12-07", amount: -87.43 },
    { id: "r-3", account_id: "acc-2", date: "2026-12-05", amount: -12.5 },
  ];

  it("dopasowuje po koncie, kwocie i dacie ±1 dzień", () => {
    const matcher = buildDuplicateMatcher(pool);
    // Data księgowania dzień po paragonie — nadal duplikat.
    expect(matcher.match("acc-1", -87.43, "2026-12-06")).toBe("r-1");
    expect(matcher.match("acc-2", -12.5, "2026-12-05")).toBe("r-3");
  });

  it("nie dopasowuje innego konta, kwoty ani odległej daty", () => {
    const matcher = buildDuplicateMatcher(pool);
    expect(matcher.match("acc-3", -87.43, "2026-12-05")).toBeNull();
    expect(matcher.match("acc-1", -87.44, "2026-12-05")).toBeNull();
    expect(matcher.match("acc-1", -87.43, "2026-12-09")).toBeNull();
  });

  it("każdy wiersz puli pochłania najwyżej jedną transakcję", () => {
    const matcher = buildDuplicateMatcher(pool);
    expect(matcher.match("acc-1", -87.43, "2026-12-05")).toBe("r-1");
    // Druga identyczna płatność trafia na drugi paragon, trzecia — na nic.
    expect(matcher.match("acc-1", -87.43, "2026-12-06")).toBe("r-2");
    expect(matcher.match("acc-1", -87.43, "2026-12-06")).toBeNull();
  });

  it("kwoty porównuje po zaokrągleniu do grosza", () => {
    const matcher = buildDuplicateMatcher([{ id: "r", account_id: "a", date: "2026-12-05", amount: -0.1 - 0.2 }]);
    expect(matcher.match("a", -0.3, "2026-12-05")).toBe("r");
  });
});

describe("buildCrossAccountMatcher", () => {
  const pool = [
    { id: "r-same", account_id: "acc-1", date: "2026-12-05", amount: -87.43 },
    { id: "r-other", account_id: "acc-2", date: "2026-12-05", amount: -87.43 },
    { id: "r-cheap", account_id: "acc-2", date: "2026-12-05", amount: -12.5 },
  ];

  it("preferuje wpis na tym samym koncie przed wpisem na innym", () => {
    const matcher = buildCrossAccountMatcher(pool);
    expect(matcher.match("acc-1", -87.43, "2026-12-05")).toEqual({ id: "r-same", account_id: "acc-1" });
  });

  it("dopasowuje wpis na innym koncie, gdy na wskazanym nie ma (płatność inną kartą)", () => {
    const matcher = buildCrossAccountMatcher(pool);
    expect(matcher.match("acc-3", -12.5, "2026-12-06")).toEqual({ id: "r-cheap", account_id: "acc-2" });
  });

  it("nie dopasowuje innej kwoty ani daty poza zakładką", () => {
    const matcher = buildCrossAccountMatcher(pool);
    expect(matcher.match("acc-1", -87.44, "2026-12-05")).toBeNull();
    expect(matcher.match("acc-1", -87.43, "2026-12-08")).toBeNull();
  });

  it("każdy wiersz puli pochłania najwyżej jedną transakcję", () => {
    const matcher = buildCrossAccountMatcher(pool);
    expect(matcher.match("acc-1", -87.43, "2026-12-05")?.id).toBe("r-same");
    expect(matcher.match("acc-1", -87.43, "2026-12-05")?.id).toBe("r-other");
    expect(matcher.match("acc-1", -87.43, "2026-12-05")).toBeNull();
  });
});
