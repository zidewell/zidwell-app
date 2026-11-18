import { describe, expect, it } from "vitest";
import {
  calculateCIT,
  calculatePIT,
  calculateVAT,
  calculateWHT,
  formatNaira,
} from "@/app/utils/tax-calculation";

describe("calculateCIT (companies income tax)", () => {
  it("taxes profit at 25%", () => {
    expect(calculateCIT(1_000_000, 400_000, "large")).toBe(150_000);
  });

  it("exempts small companies", () => {
    expect(calculateCIT(10_000_000, 1_000_000, "small")).toBe(0);
  });

  it("returns zero when the company made a loss", () => {
    expect(calculateCIT(500_000, 900_000, "large")).toBe(0);
  });

  it("returns zero when revenue exactly equals expenses", () => {
    expect(calculateCIT(500_000, 500_000, "large")).toBe(0);
  });
});

describe("calculateVAT", () => {
  it("applies 7.5% output VAT and subtracts input VAT", () => {
    const r = calculateVAT(1_000_000, 50_000);

    expect(r.outputVAT).toBe(75_000);
    expect(r.vatPayable).toBe(25_000);
  });

  it("can produce a negative amount payable (a credit)", () => {
    const r = calculateVAT(100_000, 20_000);

    expect(r.outputVAT).toBe(7_500);
    expect(r.vatPayable).toBe(-12_500);
  });
});

describe("calculateWHT (withholding tax)", () => {
  it.each([
    ["consultancy", 0.1],
    ["rent", 0.1],
    ["dividend", 0.1],
    ["contract", 0.05],
  ])("uses the %s rate", (type, rate) => {
    const r = calculateWHT(1_000_000, type);

    expect(r.wht).toBeCloseTo(1_000_000 * rate, 6);
    expect(r.netAmount).toBeCloseTo(1_000_000 * (1 - rate), 6);
  });

  it("defaults to 5% for unknown transaction types", () => {
    const r = calculateWHT(1_000_000, "mystery");

    expect(r.wht).toBe(50_000);
    expect(r.netAmount).toBe(950_000);
  });
});

describe("calculatePIT (personal income tax, progressive bands)", () => {
  it("returns zero below the ₦800,000 threshold", () => {
    expect(calculatePIT(500_000)).toBe(0);
    expect(calculatePIT(800_000)).toBe(0);
  });

  it("taxes only the excess in the 15% band", () => {
    expect(calculatePIT(1_000_000)).toBeCloseTo(30_000, 6);
  });

  it("stacks the 18% and 15% bands", () => {
    // 18% on (3.5M − 3M) = 90,000 + 15% on (3M − 800k) = 330,000
    expect(calculatePIT(3_500_000)).toBeCloseTo(420_000, 6);
  });

  it("stacks the 21%, 18% and 15% bands", () => {
    // 21% on 0 + 18% on 9M = 1,620,000 + 15% on 2.2M = 330,000
    expect(calculatePIT(12_000_000)).toBeCloseTo(1_950_000, 6);
  });

  it("applies every band for high earners", () => {
    // 25% on 10M + 23% on 25M + 21% on 13M + 18% on 9M + 15% on 2.2M
    const expected =
      10_000_000 * 0.25 +
      25_000_000 * 0.23 +
      13_000_000 * 0.21 +
      9_000_000 * 0.18 +
      2_200_000 * 0.15;

    expect(calculatePIT(60_000_000)).toBeCloseTo(expected, 6);
  });

  it("is monotonic — more income never means less tax", () => {
    let previous = 0;
    for (const income of [0, 500_000, 800_000, 1_000_000, 3_000_000, 12_000_000, 50_000_000, 200_000_000]) {
      const tax = calculatePIT(income);
      expect(tax).toBeGreaterThanOrEqual(previous);
      previous = tax;
    }
  });
});

describe("tax formatNaira", () => {
  it("formats without forced decimals", () => {
    expect(formatNaira(1_000)).toBe("₦1,000");
    expect(formatNaira(1_234.5)).toBe("₦1,234.5");
  });
});
