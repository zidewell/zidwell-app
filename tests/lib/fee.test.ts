import { describe, expect, it } from "vitest";
import {
  calculateFees,
  checkTransferLimits,
  formatNaira,
  TIER_CONFIG,
} from "@/lib/fee";

describe("calculateFees — bank transfer", () => {
  it("charges the flat inflow fee for tier 3", () => {
    const r = calculateFees(10_000, "transfer", "bank_transfer", "tier_3", "inflow");

    expect(r.appFee).toBe(50);
    expect(r.totalFee).toBe(50);
    expect(r.totalDebit).toBe(10_050);
    expect(r.feeLabel).toContain("Inflow fee — Tier 3");
    expect(r.usedCustomRate).toBe(false);
  });

  it("caps the Nomba fee at ₦100 for large transfers", () => {
    const r = calculateFees(5_000_000, "transfer", "bank_transfer", "tier_1", "outflow");

    // 0.5% of 5,000,000 = 25,000, capped at 100
    expect(r.nombaFee).toBe(100);
    expect(r.appFee).toBe(5_000); // 0.1% of 5,000,000
    expect(r.totalDebit).toBe(5_005_000);
  });

  it("floors the Nomba fee at ₦20 for tiny transfers", () => {
    const r = calculateFees(100, "transfer", "bank_transfer", "tier_3", "inflow");

    // 0.5% of 100 = 0.5, floored to 20
    expect(r.nombaFee).toBe(20);
  });

  it("uses a flat ₦50 outflow fee on tier 3", () => {
    const r = calculateFees(20_000, "transfer", "bank_transfer", "tier_3", "outflow");

    expect(r.appFee).toBe(50);
    expect(r.totalDebit).toBe(20_050);
    expect(r.feeLabel).toContain("₦50 flat");
  });

  it("uses a percentage with a floor for tier 2 outflow", () => {
    const small = calculateFees(10_000, "transfer", "bank_transfer", "tier_2", "outflow");
    // 0.2% of 10,000 = 20 → floored to the ₦50 minimum
    expect(small.appFee).toBe(50);

    const large = calculateFees(1_000_000, "transfer", "bank_transfer", "tier_2", "outflow");
    // 0.2% of 1,000,000 = 2,000
    expect(large.appFee).toBe(2_000);
    expect(large.totalDebit).toBe(1_002_000);
  });

  it("uses a ₦100 floor for tier 1 outflow", () => {
    const r = calculateFees(50_000, "transfer", "bank_transfer", "tier_1", "outflow");

    // 0.1% of 50,000 = 50 → floored to 100
    expect(r.appFee).toBe(100);
  });
});

describe("calculateFees — per-user overrides", () => {
  it("replaces the tier outflow rate with a custom percentage", () => {
    const r = calculateFees(100_000, "transfer", "bank_transfer", "tier_3", "outflow", {
      custom_outflow_percent: 0.015,
      custom_outflow_min: 200,
    });

    expect(r.appFee).toBe(1_500);
    expect(r.usedCustomRate).toBe(true);
    expect(r.feeLabel).toContain("custom 1.50%");
    expect(r.feeLabel).toContain("min ₦200");
  });

  it("applies the custom minimum when the percentage is lower", () => {
    const r = calculateFees(5_000, "transfer", "bank_transfer", "tier_3", "outflow", {
      custom_outflow_percent: 0.015,
      custom_outflow_min: 200,
    });

    // 1.5% of 5,000 = 75 → raised to the ₦200 minimum
    expect(r.appFee).toBe(200);
    expect(r.usedCustomRate).toBe(true);
  });

  it("falls back to the tier minimum when only the percentage is set", () => {
    const r = calculateFees(10_000, "transfer", "bank_transfer", "tier_3", "outflow", {
      custom_outflow_percent: 0.02,
    });

    // 2% of 10,000 = 200, tier 3 floor is ₦50
    expect(r.appFee).toBe(200);
    expect(r.feeLabel).toContain("min ₦50");
  });

  it("ignores a non-numeric custom rate", () => {
    const r = calculateFees(20_000, "transfer", "bank_transfer", "tier_3", "outflow", {
      custom_outflow_percent: Number.NaN,
      custom_outflow_min: 999,
    });

    // NaN percent is ignored → tier 3 flat ₦50 wins
    expect(r.appFee).toBe(50);
    expect(r.usedCustomRate).toBe(false);
  });

  it("ignores a null custom minimum", () => {
    const r = calculateFees(10_000, "transfer", "bank_transfer", "tier_3", "outflow", {
      custom_outflow_percent: 0.02,
      custom_outflow_min: null,
    });

    expect(r.appFee).toBe(200);
    expect(r.feeLabel).toContain("min ₦50");
  });

  it("never applies custom overrides to inflow fees", () => {
    const r = calculateFees(100_000, "transfer", "bank_transfer", "tier_3", "inflow", {
      custom_outflow_percent: 0.05,
      custom_outflow_min: 5_000,
    });

    expect(r.appFee).toBe(50);
    expect(r.usedCustomRate).toBe(false);
  });
});

describe("calculateFees — checkout and virtual account", () => {
  it("charges 1.4% + ₦1,800 on checkout", () => {
    const r = calculateFees(100_000, "deposit", "checkout");

    expect(r.nombaFee).toBe(3_200);
    expect(r.appFee).toBe(3_200);
    expect(r.totalDebit).toBe(103_200);
    expect(r.feeLabel).toBe("Checkout fee (1.4% + ₦1,800)");
  });

  it("rounds checkout fees to two decimals", () => {
    const r = calculateFees(3_333, "deposit", "checkout");

    // 3,333 × 1.4% = 46.662 → + 1,800 = 1,846.662
    expect(r.totalFee).toBe(1_846.66);
    expect(r.totalDebit).toBe(5_179.66);
  });

  it("charges the ₦1,800 base even for a zero amount", () => {
    const r = calculateFees(0, "deposit", "checkout");

    expect(r.totalFee).toBe(1_800);
  });

  it("clamps the virtual-account fee between ₦10 and ₦100", () => {
    expect(calculateFees(1_000, "deposit", "virtual_account").appFee).toBe(10);
    expect(calculateFees(50_000, "deposit", "virtual_account").appFee).toBe(100);
    expect(calculateFees(10_000, "deposit", "virtual_account").appFee).toBe(50);
  });

  it("charges no app fee for p2p payments", () => {
    const r = calculateFees(25_000, "transfer", "p2p");

    expect(r.nombaFee).toBe(0);
    expect(r.appFee).toBe(0);
    expect(r.totalFee).toBe(0);
    expect(r.totalDebit).toBe(25_000);
    expect(r.feeLabel).toBe("");
  });

  it("treats a non-numeric amount as zero", () => {
    const r = calculateFees(Number.NaN, "deposit", "checkout");

    expect(r.totalFee).toBe(1_800);
    expect(r.totalDebit).toBe(1_800);
  });

  it("echoes the tier and direction back to the caller", () => {
    const r = calculateFees(1_000, "transfer", "bank_transfer", "tier_2", "inflow");

    expect(r.tier).toBe("tier_2");
    expect(r.direction).toBe("inflow");
  });
});

describe("checkTransferLimits", () => {
  it("allows an amount below both limits", () => {
    const r = checkTransferLimits(50_000, "tier_3", 100_000);

    expect(r.allowed).toBe(true);
    expect(r.reason).toBeUndefined();
    expect(r.dailyRemaining).toBe(400_000);
  });

  it("allows an amount that lands exactly on the daily limit", () => {
    const r = checkTransferLimits(100_000, "tier_3", 400_000);

    expect(r.allowed).toBe(true);
    expect(r.dailyRemaining).toBe(100_000);
  });

  it("rejects an amount above the per-transfer limit", () => {
    const r = checkTransferLimits(150_000, "tier_3");

    expect(r.allowed).toBe(false);
    expect(r.reason).toContain("per-transfer limit");
    expect(r.reason).toContain("₦100,000.00");
    expect(r.perTransferLimit).toBe(100_000);
  });

  it("rejects an amount that would breach the daily limit", () => {
    // 100,000 is within the per-transfer limit but 100,000 + 450,000 > 500,000
    const r = checkTransferLimits(100_000, "tier_3", 450_000);

    expect(r.allowed).toBe(false);
    expect(r.reason).toContain("daily limit");
    expect(r.dailyUsed).toBe(450_000);
    expect(r.dailyRemaining).toBe(50_000);
  });

  it("never reports a negative daily remainder", () => {
    const r = checkTransferLimits(1_000, "tier_3", 900_000);

    expect(r.allowed).toBe(false);
    expect(r.dailyRemaining).toBe(0);
  });

  it("applies the correct limits per tier", () => {
    expect(checkTransferLimits(5_000_000, "tier_2").allowed).toBe(true);
    expect(checkTransferLimits(5_000_001, "tier_2").allowed).toBe(false);
    expect(checkTransferLimits(10_000_000, "tier_1").allowed).toBe(true);
    expect(checkTransferLimits(10_000_001, "tier_1").allowed).toBe(false);
  });

  it("falls back to tier 3 limits for an unknown tier", () => {
    // @ts-expect-error — deliberately passing a tier that does not exist
    const r = checkTransferLimits(150_000, "tier_99");

    expect(r.allowed).toBe(false);
    expect(r.perTransferLimit).toBe(TIER_CONFIG.tier_3.perTransferLimit);
  });
});

describe("formatNaira", () => {
  it("formats naira with two decimals and a thousands separator", () => {
    expect(formatNaira(1_000)).toBe("₦1,000.00");
  });

  it("formats zero", () => {
    expect(formatNaira(0)).toBe("₦0.00");
  });
});
