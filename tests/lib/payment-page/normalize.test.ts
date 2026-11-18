import { describe, expect, it } from "vitest";
import { normalizeVariants } from "@/lib/payment-page/normalize";

describe("normalizeVariants", () => {
  it("treats zero, negative and missing stock as unlimited (null)", () => {
    const out = normalizeVariants([
      { sku: "A", stock: 0 },
      { sku: "B", stock: -3 },
      { sku: "C" },
      { sku: "D", stock: "" },
    ]);

    expect(out.map((v: any) => v.stock)).toEqual([null, null, null, null]);
  });

  it("preserves a positive stock as a number", () => {
    const out = normalizeVariants([
      { sku: "A", stock: 5 },
      { sku: "B", stock: "12" },
    ]);

    expect(out.map((v: any) => v.stock)).toEqual([5, 12]);
  });

  it("coerces a numeric price and zeroes a non-numeric one", () => {
    const out = normalizeVariants([
      { sku: "A", price: "1500" },
      { sku: "B", price: "abc" },
      { sku: "C" },
    ]);

    expect(out.map((v: any) => v.price)).toEqual([1500, 0, 0]);
  });

  it("keeps every other field intact", () => {
    const [out] = normalizeVariants([
      { sku: "A", name: "Red / M", image: "x.png", stock: 2, price: 500 },
    ]);

    expect(out).toMatchObject({ sku: "A", name: "Red / M", image: "x.png" });
  });

  it("does not mutate the input", () => {
    const input = [{ sku: "A", stock: 0, price: "10" }];
    normalizeVariants(input);

    expect(input[0].stock).toBe(0);
    expect(input[0].price).toBe("10");
  });

  it("passes non-array input straight through", () => {
    expect(normalizeVariants(null as any)).toBeNull();
    expect(normalizeVariants(undefined as any)).toBeUndefined();
  });
});
