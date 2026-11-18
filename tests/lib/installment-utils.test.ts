import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyPaymentToEntity,
  computeChargeAmount,
  computeEntityStatus,
  computeInstallmentAmount,
  computeNextDueDate,
  computeNextInstallmentPayment,
  computeProgressPercent,
  determineEntityIds,
  extractEntitiesForPage,
  type PaymentEntity,
  type PaymentRecord,
} from "@/lib/installment-utils";

const baseEntity = (over: Partial<PaymentEntity> = {}): PaymentEntity => ({
  id: "e1",
  name: "Test entity",
  totalAmount: 1_000,
  paidAmount: 0,
  remainingBalance: 1_000,
  installmentCount: 3,
  installmentsPaid: 0,
  isFullyPaid: false,
  isPartiallyPaid: false,
  payments: [],
  lastPaidAt: null,
  ...over,
});

const payment = (amount: number, over: Partial<PaymentRecord> = {}): PaymentRecord => ({
  id: `p-${amount}`,
  amount,
  date: "2026-02-01T00:00:00.000Z",
  installmentNumber: 1,
  customerName: "Ada Obi",
  customerEmail: "ada@example.com",
  ...over,
});

describe("computeEntityStatus", () => {
  it("reports a partial payment", () => {
    const s = computeEntityStatus(1_000, 400);

    expect(s.isFullyPaid).toBe(false);
    expect(s.isPartiallyPaid).toBe(true);
    expect(s.remainingBalance).toBe(600);
    expect(s.percentage).toBe(40);
  });

  it("reports a fully paid entity", () => {
    const s = computeEntityStatus(1_000, 1_000);

    expect(s.isFullyPaid).toBe(true);
    expect(s.isPartiallyPaid).toBe(false);
    expect(s.remainingBalance).toBe(0);
    expect(s.percentage).toBe(100);
  });

  it("clamps overpayment to zero balance and 100%", () => {
    const s = computeEntityStatus(1_000, 1_500);

    expect(s.isFullyPaid).toBe(true);
    expect(s.remainingBalance).toBe(0);
    expect(s.percentage).toBe(100);
  });

  it("treats an unpaid entity as neither partial nor complete", () => {
    const s = computeEntityStatus(1_000, 0);

    expect(s.isFullyPaid).toBe(false);
    expect(s.isPartiallyPaid).toBe(false);
    expect(s.percentage).toBe(0);
  });

  it("avoids division by zero when the total is zero", () => {
    const s = computeEntityStatus(0, 0);

    expect(s.percentage).toBe(0);
    expect(s.remainingBalance).toBe(0);
    expect(s.isFullyPaid).toBe(false);
  });
});

describe("computeInstallmentAmount", () => {
  it("splits the total into equal parts, rounded to kobo", () => {
    expect(computeInstallmentAmount(1_000, 3)).toBe(333.33);
    expect(computeInstallmentAmount(100, 3)).toBe(33.33);
  });

  it("returns the full total when there is one installment", () => {
    expect(computeInstallmentAmount(1_000, 1)).toBe(1_000);
  });

  it("returns the full total for a non-positive installment count", () => {
    expect(computeInstallmentAmount(1_000, 0)).toBe(1_000);
    expect(computeInstallmentAmount(1_000, -2)).toBe(1_000);
  });
});

describe("computeNextInstallmentPayment", () => {
  it("returns one installment for a fresh entity", () => {
    expect(computeNextInstallmentPayment(baseEntity())).toBe(333.33);
  });

  it("never asks for more than the remaining balance", () => {
    const entity = baseEntity({ paidAmount: 900, remainingBalance: 100 });

    expect(computeNextInstallmentPayment(entity)).toBe(100);
  });

  it("returns zero when the entity is fully paid", () => {
    const entity = baseEntity({
      paidAmount: 1_000,
      remainingBalance: 0,
      isFullyPaid: true,
    });

    expect(computeNextInstallmentPayment(entity)).toBe(0);
  });
});

describe("applyPaymentToEntity", () => {
  it("adds the payment, updates balances and appends the record", () => {
    const updated = applyPaymentToEntity(baseEntity(), payment(400));

    expect(updated.paidAmount).toBe(400);
    expect(updated.remainingBalance).toBe(600);
    expect(updated.isPartiallyPaid).toBe(true);
    expect(updated.isFullyPaid).toBe(false);
    expect(updated.installmentsPaid).toBe(1);
    expect(updated.payments).toHaveLength(1);
    expect(updated.lastPaidAt).toBe("2026-02-01T00:00:00.000Z");
  });

  it("marks the entity fully paid once the balance is covered", () => {
    const updated = applyPaymentToEntity(
      baseEntity({ paidAmount: 900, remainingBalance: 100 }),
      payment(100),
    );

    expect(updated.isFullyPaid).toBe(true);
    expect(updated.isPartiallyPaid).toBe(false);
    expect(updated.remainingBalance).toBe(0);
  });

  it("does not mutate the original entity", () => {
    const original = baseEntity();
    applyPaymentToEntity(original, payment(400));

    expect(original.paidAmount).toBe(0);
    expect(original.payments).toHaveLength(0);
  });

  it("rounds floating-point noise to two decimals", () => {
    const entity = baseEntity({ paidAmount: 0.1, remainingBalance: 999.9 });
    const updated = applyPaymentToEntity(entity, payment(0.2));

    expect(updated.paidAmount).toBe(0.3);
  });
});

describe("computeProgressPercent", () => {
  it("reports a rounded-down percentage with two decimals", () => {
    expect(computeProgressPercent({ totalAmount: 1_000, paidAmount: 333.33 })).toBe(33.33);
  });

  it("caps at 100%", () => {
    expect(computeProgressPercent({ totalAmount: 1_000, paidAmount: 1_200 })).toBe(100);
  });

  it("returns zero for a zero total", () => {
    expect(computeProgressPercent({ totalAmount: 0, paidAmount: 0 })).toBe(0);
  });
});

describe("extractEntitiesForPage — school", () => {
  it("builds one entity per student from the fee breakdown and paid map", () => {
    const entities = extractEntitiesForPage(
      "school",
      {
        students: [{ name: "Ada Obi" }, { name: "Bola Ade" }],
        feeBreakdown: [{ amount: 500 }, { amount: 500 }],
      },
      1_000,
      1,
      null,
      { "Ada Obi": 400 },
    );

    expect(entities).toHaveLength(2);
    expect(entities[0]).toMatchObject({
      id: "Ada Obi",
      name: "Ada Obi",
      totalAmount: 1_000,
      paidAmount: 400,
      remainingBalance: 600,
      isPartiallyPaid: true,
      isFullyPaid: false,
    });
    expect(entities[1]).toMatchObject({
      paidAmount: 0,
      remainingBalance: 1_000,
      isPartiallyPaid: false,
    });
  });

  it("falls back to metadata total when there is no fee breakdown", () => {
    const entities = extractEntitiesForPage(
      "school",
      { students: [{ name: "Ada Obi" }], totalAmount: 2_500 },
      0,
    );

    expect(entities[0].totalAmount).toBe(2_500);
  });
});

describe("extractEntitiesForPage — physical", () => {
  it("uses the page price when there are no variants and no account", () => {
    const entities = extractEntitiesForPage("physical", { title: "Shoe" }, 7_500, 2);

    expect(entities).toHaveLength(1);
    expect(entities[0]).toMatchObject({
      id: "default",
      name: "Shoe",
      totalAmount: 7_500,
      remainingBalance: 7_500,
      paidAmount: 0,
    });
  });

  it("creates one entity per variant, priced from the variant", () => {
    const entities = extractEntitiesForPage(
      "physical",
      {
        variants: [
          { sku: "RED-M", name: "Red / M", price: 8_000 },
          { sku: "BLUE-L", name: "Blue / L", price: 9_000 },
        ],
      },
      5_000,
    );

    expect(entities.map((e) => e.id)).toEqual(["RED-M", "BLUE-L"]);
    expect(entities[1].totalAmount).toBe(9_000);
    expect(entities[1].metadata).toMatchObject({ sku: "BLUE-L" });
  });

  it("prefers the installment account as the source of truth", () => {
    const entities = extractEntitiesForPage(
      "physical",
      { title: "Shoe" },
      5_000,
      3,
      {
        total_amount: 30_000,
        total_paid: 10_000,
        remaining_amount: 20_000,
        installments_paid: 1,
        installment_count: 3,
      },
    );

    expect(entities[0]).toMatchObject({
      totalAmount: 30_000,
      paidAmount: 10_000,
      remainingBalance: 20_000,
      installmentsPaid: 1,
      installmentCount: 3,
      isPartiallyPaid: true,
      isFullyPaid: false,
    });
  });

  it("marks an account with no balance left as fully paid", () => {
    const entities = extractEntitiesForPage("physical", {}, 5_000, 1, {
      total_amount: 10_000,
      total_paid: 10_000,
      remaining_amount: 0,
      installments_paid: 2,
    });

    expect(entities[0].isFullyPaid).toBe(true);
    expect(entities[0].isPartiallyPaid).toBe(false);
  });
});

describe("extractEntitiesForPage — other page types", () => {
  it("uses metadata total for digital pages with no account", () => {
    const entities = extractEntitiesForPage("digital", { title: "Ebook", totalAmount: 2_000 }, 0);

    expect(entities[0]).toMatchObject({
      id: "default",
      name: "Ebook",
      totalAmount: 2_000,
      remainingBalance: 2_000,
    });
  });

  it("falls back to the page price when metadata has no total", () => {
    const entities = extractEntitiesForPage("donation", {}, 1_500);

    expect(entities[0].totalAmount).toBe(1_500);
  });

  it("honours the installment count passed by the caller", () => {
    // The component passes its configured count; metadata has none.
    const entities = extractEntitiesForPage("digital", { title: "Ebook" }, 3_000, 3);

    expect(entities[0].installmentCount).toBe(3);
    expect(computeNextInstallmentPayment(entities[0])).toBe(1_000);
  });

  it("defaults to one installment when nothing is supplied", () => {
    const entities = extractEntitiesForPage("digital", {}, 3_000);

    expect(entities[0].installmentCount).toBe(1);
  });

  it("accepts a numeric string from JSON metadata", () => {
    const entities = extractEntitiesForPage("digital", { installmentCount: "4" }, 4_000);

    expect(entities[0].installmentCount).toBe(4);
  });

  it("ignores a non-numeric metadata count instead of producing NaN", () => {
    const entities = extractEntitiesForPage("digital", { installmentCount: null }, 3_000, 2);

    expect(entities[0].installmentCount).toBe(2);
    expect(Number.isNaN(entities[0].installmentCount)).toBe(false);
  });
});

describe("computeChargeAmount", () => {
  const entities = [
    baseEntity({ id: "a", totalAmount: 1_000, paidAmount: 400, remainingBalance: 600 }),
    baseEntity({
      id: "b",
      totalAmount: 500,
      paidAmount: 500,
      remainingBalance: 0,
      isFullyPaid: true,
    }),
    baseEntity({ id: "c", totalAmount: 1_000, paidAmount: 0, remainingBalance: 1_000 }),
  ];

  it("charges the remaining balance in full mode", () => {
    const r = computeChargeAmount(entities, ["a", "b", "c"], "full");

    expect(r.total).toBe(1_600);
    expect(r.breakdown.map((b) => b.entity.id)).toEqual(["a", "c"]);
  });

  it("charges only the next installment in installment mode", () => {
    const r = computeChargeAmount(entities, ["a", "c"], "installment");

    // a owes 600, next installment is 333.33; c owes 333.33
    expect(r.total).toBe(666.66);
    expect(r.breakdown[0].amount).toBe(333.33);
  });

  it("ignores unselected and fully paid entities", () => {
    const r = computeChargeAmount(entities, ["b"], "full");

    expect(r.total).toBe(0);
    expect(r.breakdown).toHaveLength(0);
  });

  it("returns zero for an empty selection", () => {
    expect(computeChargeAmount(entities, [], "full").total).toBe(0);
  });
});

describe("determineEntityIds", () => {
  it("uses the matched student names for school pages", () => {
    expect(determineEntityIds("school", {}, ["Ada Obi", "Bola Ade"])).toEqual([
      "Ada Obi",
      "Bola Ade",
    ]);
  });

  it("uses the selected variant SKU for physical products", () => {
    expect(
      determineEntityIds("physical", { metadata: { selectedVariantSku: "RED-M" } }),
    ).toEqual(["RED-M"]);
  });

  it("falls back to the default entity id", () => {
    expect(determineEntityIds("physical", {})).toEqual(["default"]);
    expect(determineEntityIds("digital", { metadata: {} })).toEqual(["default"]);
  });
});

describe("computeNextDueDate", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("adds 7 days for weekly plans", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

    expect(computeNextDueDate("weekly", 1)).toBe("2026-01-08T00:00:00.000Z");
  });

  it("adds 14 days for bi-weekly plans", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

    expect(computeNextDueDate("bi-weekly", 2)).toBe("2026-01-29T00:00:00.000Z");
  });

  it("adds 30 days per installment for monthly plans", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

    expect(computeNextDueDate("monthly", 1)).toBe("2026-01-31T00:00:00.000Z");
  });

  it("treats a zero index as the first installment", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

    expect(computeNextDueDate("weekly", 0)).toBe("2026-01-08T00:00:00.000Z");
  });
});
