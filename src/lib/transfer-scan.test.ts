import { describe, expect, it } from "vitest";
import { cardTopUpLast4, findTransferPairs, type TransferScanTx } from "./transfer-scan";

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
    expect(pairs.every((p) => p.kind === "amount")).toBe(true);
  });
});

describe("findTransferPairs — zasilenia kartą (Apple Pay Top-Up)", () => {
  const topUp = (amount: number, date: string) =>
    tx({ amount, account_id: "revolut", date, payee: `Apple Pay Top-Up by *7118` });
  const charge = (amount: number, date: string, payee = "REVOLUT**7118*") =>
    tx({ amount: -amount, account_id: "mbank", date, payee });

  it("paruje top-up z obciążeniem karty zaksięgowanym kilka dni później (szersze okno)", () => {
    const inflow = topUp(150, "2026-12-14");
    const late = charge(150, "2026-12-19"); // 5 dni — poza zwykłym oknem 3 dni
    const pairs = findTransferPairs([inflow, late]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ out: { id: late.id }, in: { id: inflow.id }, dayDiff: 5, kind: "card_topup" });
  });

  it("rozpoznaje operatora także z notatki, gdy odbiorca jest ogólny", () => {
    const inflow = topUp(300, "2026-12-07");
    const byMemo = tx({
      amount: -300,
      account_id: "mbank",
      date: "2026-12-09",
      payee: "Płatność kartą",
      memo: "REVOLUT**1234* DUBLIN IE",
    });
    const pairs = findTransferPairs([inflow, byMemo]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].kind).toBe("card_topup");
  });

  it("nie łączy top-upu kartą ze zwykłym zakupem ani przelewem o tej samej kwocie", () => {
    const inflow = topUp(100, "2026-12-05");
    const shopSameDay = charge(100, "2026-12-05", "BIEDRONKA 123 WARSZAWA");
    const shopLater = charge(100, "2026-12-08", "ZABKA Z1234");
    const bankTransfer = charge(100, "2026-12-05", "PRZELEW WŁASNY");
    expect(findTransferPairs([inflow, shopSameDay, shopLater, bankTransfer])).toHaveLength(0);
  });

  it("obciążenie karty poza szerszym oknem zostaje osobno", () => {
    const inflow = topUp(150, "2026-12-01");
    const tooLate = charge(150, "2026-12-09"); // 8 dni
    expect(findTransferPairs([inflow, tooLate])).toHaveLength(0);
    // Własne okno: parametr, nie magiczna liczba.
    expect(findTransferPairs([inflow, tooLate], { cardTopUpSlackDays: 10 })).toHaveLength(1);
    expect(findTransferPairs([inflow, charge(150, "2026-12-05")], { cardTopUpSlackDays: 2 })).toHaveLength(0);
  });

  it("szersze okno nigdy nie jest węższe niż zwykłe", () => {
    const inflow = topUp(150, "2026-12-01");
    const pairs = findTransferPairs([inflow, charge(150, "2026-12-04")], { slackDays: 3, cardTopUpSlackDays: 1 });
    expect(pairs).toHaveLength(1);
  });

  it("top-up ma pierwszeństwo przed zbieżnością samej kwoty przy tym samym obciążeniu", () => {
    const revolutCharge = charge(150, "2026-12-07");
    const inflow = topUp(150, "2026-12-05"); // 2 dni różnicy, ale nazwane po obu stronach
    const csvSameDay = tx({ amount: 150, account_id: "bonea", date: "2026-12-07", payee: "Import CSV" });
    const pairs = findTransferPairs([revolutCharge, csvSameDay, inflow]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ out: { id: revolutCharge.id }, in: { id: inflow.id }, kind: "card_topup" });
  });

  it("obciążenie u operatora bez top-upu paruje się zwyczajnie w oknie 3 dni (wpływ z nazwiskiem)", () => {
    const revolutCharge = charge(41.99, "2026-12-14");
    const byName = tx({ amount: 41.99, account_id: "revolut", date: "2026-12-14", payee: "GRZEGORZ JACEK BACOL" });
    const pairs = findTransferPairs([revolutCharge, byName]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].kind).toBe("amount");
    // …ale bez szerszego okna: to nie jest zasilenie kartą.
    expect(findTransferPairs([charge(41.99, "2026-12-19"), byName])).toHaveLength(0);
  });

  it("scenariusz użytkownika: top-upy z grudnia i wpływy z nazwiskiem", () => {
    const rows: TransferScanTx[] = [
      topUp(150, "2026-12-14"),
      topUp(300, "2026-12-07"),
      topUp(100, "2026-12-05"),
      charge(150, "2026-12-16"),
      charge(300, "2026-12-08"),
      charge(100, "2026-12-09"), // 4 dni — weekend
      tx({ amount: 41.99, account_id: "revolut", date: "2026-12-14", payee: "GRZEGORZ JACEK BACOL" }),
      tx({ amount: -41.99, account_id: "mbank", date: "2026-12-14", payee: "GRZEGORZ JACEK BACOL" }),
      // Szum: zakup kartą na tę samą kwotę co top-up.
      charge(300, "2026-12-07", "ALLEGRO"),
    ];
    const pairs = findTransferPairs(rows);
    expect(pairs).toHaveLength(4);
    expect(pairs.filter((p) => p.kind === "card_topup")).toHaveLength(3);
    expect(pairs.some((p) => p.out.payee === "ALLEGRO")).toBe(false);
  });
});

describe("cardTopUpLast4", () => {
  it("wyciąga końcówkę karty z opisu zasilenia, tylko dla wpływu top-up", () => {
    expect(cardTopUpLast4({ amount: 300, payee: "Apple Pay Top-Up by *7118", memo: null })).toBe("7118");
    expect(cardTopUpLast4({ amount: 50, payee: "Top-Up", memo: "**** 1234" })).toBe("1234");
    expect(cardTopUpLast4({ amount: 50, payee: "Top-Up", memo: null })).toBeNull();
    expect(cardTopUpLast4({ amount: -300, payee: "REVOLUT**7118*", memo: null })).toBeNull();
    expect(cardTopUpLast4({ amount: 300, payee: "ZABKA *7118", memo: null })).toBeNull();
  });
});
