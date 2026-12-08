import { describe, expect, it } from "vitest";
import { findTransferPairs, type TransferScanTx } from "./transfer-scan";

let seq = 0;
function tx(partial: Partial<TransferScanTx> & { amount: number; account_id: string }): TransferScanTx {
  seq += 1;
  return {
    id: `t${seq}`,
    date: "2026-12-05",
    payee: "Import CSV",
    ...partial,
  } as TransferScanTx;
}

describe("findTransferPairs", () => {
  it("paruje przeciwstawne kwoty na różnych kontach", () => {
    const out = tx({ amount: -100, account_id: "mbank" });
    const inflow = tx({ amount: 100, account_id: "revolut" });
    const pairs = findTransferPairs([out, inflow]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].out.id).toBe(out.id);
    expect(pairs[0].in.id).toBe(inflow.id);
    expect(pairs[0].dayDiff).toBe(0);
  });

  it("respektuje okno dat i nie paruje na tym samym koncie", () => {
    const farOut = tx({ amount: -50, account_id: "a", date: "2026-12-01" });
    const lateIn = tx({ amount: 50, account_id: "b", date: "2026-12-08" });
    expect(findTransferPairs([farOut, lateIn])).toHaveLength(0);

    const sameAccOut = tx({ amount: -50, account_id: "a" });
    const sameAccIn = tx({ amount: 50, account_id: "a" });
    expect(findTransferPairs([sameAccOut, sameAccIn])).toHaveLength(0);
  });

  it("pomija korekty salda, istniejące transfery i różne kwoty", () => {
    const rows = [
      tx({ amount: -200, account_id: "a", payee: "Korekta salda" }),
      tx({ amount: 200, account_id: "b" }),
      tx({ amount: -300, account_id: "a", transfer_id: "istnieje" }),
      tx({ amount: 300, account_id: "b", transfer_account_id: "a" }),
      tx({ amount: -400, account_id: "a" }),
      tx({ amount: 400.01, account_id: "b" }),
    ];
    expect(findTransferPairs(rows)).toHaveLength(0);
  });

  it("zachłannie 1:1 — bliższa data wygrywa, każda noga raz", () => {
    const outNear = tx({ amount: -100, account_id: "mbank", date: "2026-12-05" });
    const outFar = tx({ amount: -100, account_id: "mbank", date: "2026-12-03" });
    const inflow = tx({ amount: 100, account_id: "revolut", date: "2026-12-05" });
    const pairs = findTransferPairs([outNear, outFar, inflow]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].out.id).toBe(outNear.id);
  });

  it("scenariusz użytkownika: zasilenia Revoluta z mBanku", () => {
    const rows: TransferScanTx[] = [];
    for (const [day, amount] of [
      ["2026-12-02", 100],
      ["2026-12-03", 300],
      ["2026-12-05", 32.89],
    ] as const) {
      rows.push(tx({ amount: -amount, account_id: "mbank", date: day, payee: "PRZELEW WŁASNY" }));
      rows.push(tx({ amount, account_id: "revolut", date: day, payee: "Import CSV" }));
    }
    // Wynagrodzenie bez pary zostaje przychodem.
    rows.push(tx({ amount: 3075, account_id: "bonea", date: "2026-12-01", payee: "Wynagrodzenie" }));
    const pairs = findTransferPairs(rows);
    expect(pairs).toHaveLength(3);
    expect(pairs.every((p) => p.out.account_id === "mbank" && p.in.account_id === "revolut")).toBe(true);
  });
});
