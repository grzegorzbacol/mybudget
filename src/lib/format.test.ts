import { describe, expect, it } from "vitest";
import {
  formatDate,
  formatDateShort,
  formatGoalsBehind,
  formatTransactionCount,
  formatTransactionDeleteCount,
  parsePolishNumber,
} from "./format";

describe("formatTransactionDeleteCount", () => {
  it("uses Polish plural forms", () => {
    expect(formatTransactionDeleteCount(1)).toBe("1 transakcję");
    expect(formatTransactionDeleteCount(2)).toBe("2 transakcje");
    expect(formatTransactionDeleteCount(4)).toBe("4 transakcje");
    expect(formatTransactionDeleteCount(5)).toBe("5 transakcji");
    expect(formatTransactionDeleteCount(12)).toBe("12 transakcji");
    expect(formatTransactionDeleteCount(22)).toBe("22 transakcje");
  });
});

describe("parsePolishNumber", () => {
  it("accepts comma decimals and spaced thousands", () => {
    expect(parsePolishNumber("200")).toBe(200);
    expect(parsePolishNumber("200,50")).toBe(200.5);
    expect(parsePolishNumber("1 200")).toBe(1200);
    expect(parsePolishNumber("")).toBe(0);
  });

  it("handles dot and comma thousands separators", () => {
    expect(parsePolishNumber("1.000,50")).toBe(1000.5);
    expect(parsePolishNumber("1.500")).toBe(1500);
    expect(parsePolishNumber("1,234.56")).toBe(1234.56);
    expect(parsePolishNumber("1.234.567,89")).toBe(1234567.89);
    expect(parsePolishNumber("4.99")).toBe(4.99);
  });
});

describe("formatGoalsBehind", () => {
  it("uses Polish plural forms", () => {
    expect(formatGoalsBehind(1)).toBe("1 cel zalega");
    expect(formatGoalsBehind(2)).toBe("2 cele zalegają");
    expect(formatGoalsBehind(5)).toBe("5 celów zalega");
    expect(formatGoalsBehind(12)).toBe("12 celów zalega");
    expect(formatGoalsBehind(22)).toBe("22 cele zalegają");
  });
});

describe("formatTransactionCount", () => {
  it("uses Polish plural forms", () => {
    expect(formatTransactionCount(1)).toBe("1 transakcja");
    expect(formatTransactionCount(3)).toBe("3 transakcje");
    expect(formatTransactionCount(5)).toBe("5 transakcji");
    expect(formatTransactionCount(13)).toBe("13 transakcji");
  });
});

describe("formatDate", () => {
  it("formats ISO dates in Polish", () => {
    expect(formatDate("2026-12-06")).toMatch(/6 gru\w* 2026/);
    expect(formatDate("nie-data")).toBe("nie-data");
  });
  it("formatDateShort drops the current year", () => {
    const now = new Date("2026-06-01T12:00:00");
    expect(formatDateShort("2026-12-06", now)).not.toContain("2026");
    expect(formatDateShort("2025-12-06", now)).toContain("2025");
  });
});
