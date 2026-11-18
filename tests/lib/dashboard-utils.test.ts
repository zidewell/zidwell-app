import { describe, expect, it } from "vitest";
import {
  calculateGrowth,
  formatCurrency,
  formatCurrencyShort,
  formatDateSafely,
  formatNumber,
  getSafeData,
} from "@/lib/dashboard-utils";

describe("formatCurrency", () => {
  it("formats zero without decimals", () => {
    expect(formatCurrency(0)).toBe("₦0");
  });

  it("formats whole naira with separators", () => {
    expect(formatCurrency(1_500)).toBe("₦1,500");
  });

  it("keeps up to two decimals", () => {
    expect(formatCurrency(1_234.5)).toBe("₦1,234.5");
  });

  it("accepts numeric strings and junk", () => {
    expect(formatCurrency("2500")).toBe("₦2,500");
    expect(formatCurrency("abc" as any)).toBe("₦0");
  });
});

describe("formatCurrencyShort", () => {
  it("returns plain naira below 1,000", () => {
    expect(formatCurrencyShort(0)).toBe("₦0");
    expect(formatCurrencyShort(999)).toBe("₦999");
  });

  it("uses K for thousands", () => {
    expect(formatCurrencyShort(1_500)).toBe("₦1.5K");
    expect(formatCurrencyShort(999_999)).toBe("₦1000.0K");
  });

  it("uses M for millions", () => {
    expect(formatCurrencyShort(1_000_000)).toBe("₦1.0M");
    expect(formatCurrencyShort(2_500_000)).toBe("₦2.5M");
  });

  it("uses B for billions", () => {
    expect(formatCurrencyShort(2_500_000_000)).toBe("₦2.5B");
  });
});

describe("formatNumber", () => {
  it("adds thousands separators", () => {
    expect(formatNumber(1_234_567)).toBe("1,234,567");
    expect(formatNumber(0)).toBe("0");
  });
});

describe("formatDateSafely", () => {
  it("returns the raw string during server rendering", () => {
    expect(formatDateSafely("2026-06-01T12:00:00.000Z", false)).toBe("2026-06-01T12:00:00.000Z");
  });

  it("formats on the client", () => {
    const out = formatDateSafely("2026-06-01T12:00:00.000Z", true);

    expect(out).toContain("2026");
    expect(out).not.toBe("2026-06-01T12:00:00.000Z");
  });

  it("survives an invalid date", () => {
    expect(formatDateSafely("not-a-date", true)).toBe("Invalid Date");
  });
});

describe("calculateGrowth", () => {
  it("returns 0 when both values are zero", () => {
    expect(calculateGrowth(0, 0)).toBe(0);
  });

  it("treats growth from zero as 100%", () => {
    expect(calculateGrowth(5, 0)).toBe(100);
  });

  it("computes positive and negative growth", () => {
    expect(calculateGrowth(150, 100)).toBe(50);
    expect(calculateGrowth(50, 100)).toBe(-50);
  });

  it("handles a drop to zero", () => {
    expect(calculateGrowth(0, 100)).toBe(-100);
  });
});

describe("getSafeData", () => {
  const data = { a: { b: { c: 42 } }, list: [1, 2] };

  it("reads a nested path", () => {
    expect(getSafeData(data, "a.b.c")).toBe(42);
    expect(getSafeData(data, "a.b")).toEqual({ c: 42 });
  });

  it("returns the default for a missing branch", () => {
    expect(getSafeData(data, "a.x.c")).toEqual([]);
    expect(getSafeData(data, "list.length.deeper", "fallback")).toBe("fallback");
  });

  it("returns the default for null/undefined data", () => {
    expect(getSafeData(undefined, "a.b")).toEqual([]);
    expect(getSafeData(null, "a.b", 0)).toBe(0);
  });
});
