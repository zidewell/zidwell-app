import { describe, expect, it } from "vitest";
import {
  calculateZoneFee,
  requiresDelivery,
  resolveFulfillmentMethod,
  snapshotDeliveryZone,
  snapshotPickupLocation,
  sortDeliveryZones,
  sortPickupLocations,
  validateCustomerAddress,
  type DeliveryZone,
  type PickupLocation,
} from "@/lib/delivery-utils";

const pickup = (over: Partial<PickupLocation> = {}): PickupLocation => ({
  id: "p1",
  store_id: "s1",
  label: "Ikeja",
  address: "12 Allen Ave",
  notes: null,
  phone: null,
  is_default: false,
  is_active: true,
  ...over,
});

const zone = (over: Partial<DeliveryZone> = {}): DeliveryZone => ({
  id: "z1",
  store_id: "s1",
  label: "Lagos Mainland",
  address: "Lagos",
  city: "Lagos",
  state: "Lagos",
  fee: 1_500,
  free_threshold: 50_000,
  notes: null,
  is_default: false,
  is_active: true,
  ...over,
});

describe("requiresDelivery", () => {
  it("is true only for physical products", () => {
    expect(requiresDelivery("physical")).toBe(true);
    expect(requiresDelivery("PHYSICAL")).toBe(true);
    expect(requiresDelivery("digital")).toBe(false);
    expect(requiresDelivery("service")).toBe(false);
  });

  it("prefers productType over pageType", () => {
    expect(requiresDelivery("digital", "physical")).toBe(true);
    expect(requiresDelivery("physical", "digital")).toBe(false);
  });

  it("is false for missing or blank types", () => {
    expect(requiresDelivery()).toBe(false);
    expect(requiresDelivery(null)).toBe(false);
    expect(requiresDelivery("")).toBe(false);
  });
});

describe("resolveFulfillmentMethod", () => {
  it("is digital for anything that is not physical", () => {
    expect(
      resolveFulfillmentMethod({
        pageType: "digital",
        pickupEnabled: true,
        deliveryEnabled: true,
      }),
    ).toBe("digital");
  });

  it("honours an explicit choice when that option is enabled", () => {
    const base = { pageType: "physical", pickupEnabled: true, deliveryEnabled: true };

    expect(resolveFulfillmentMethod({ ...base, chosenMethod: "pickup" })).toBe("pickup");
    expect(resolveFulfillmentMethod({ ...base, chosenMethod: "delivery" })).toBe("delivery");
  });

  it("ignores an explicit choice that the seller has disabled", () => {
    expect(
      resolveFulfillmentMethod({
        pageType: "physical",
        pickupEnabled: false,
        deliveryEnabled: true,
        chosenMethod: "pickup",
      }),
    ).toBe("delivery");
  });

  it("defaults to pickup when both are enabled", () => {
    expect(
      resolveFulfillmentMethod({
        pageType: "physical",
        pickupEnabled: true,
        deliveryEnabled: true,
      }),
    ).toBe("pickup");
  });

  it("defaults to delivery when only delivery is enabled", () => {
    expect(
      resolveFulfillmentMethod({
        pageType: "physical",
        pickupEnabled: false,
        deliveryEnabled: true,
      }),
    ).toBe("delivery");
  });

  it("falls back to delivery when neither is enabled", () => {
    expect(
      resolveFulfillmentMethod({
        pageType: "physical",
        pickupEnabled: false,
        deliveryEnabled: false,
      }),
    ).toBe("delivery");
  });
});

describe("calculateZoneFee", () => {
  it("charges nothing when no zone is selected", () => {
    expect(calculateZoneFee(null, 10_000)).toBe(0);
    expect(calculateZoneFee(undefined, 10_000)).toBe(0);
  });

  it("charges the zone fee below the free-shipping threshold", () => {
    expect(calculateZoneFee(zone(), 49_999)).toBe(1_500);
  });

  it("is free at or above the threshold", () => {
    expect(calculateZoneFee(zone(), 50_000)).toBe(0);
    expect(calculateZoneFee(zone(), 80_000)).toBe(0);
  });

  it("charges the fee when no threshold is configured", () => {
    expect(calculateZoneFee(zone({ free_threshold: 0 }), 1_000_000)).toBe(1_500);
  });

  it("coerces a non-numeric fee to zero", () => {
    expect(calculateZoneFee({ fee: "abc" as any, free_threshold: 0 }, 1_000)).toBe(0);
  });
});

describe("validateCustomerAddress", () => {
  it("lists every field when the address is missing", () => {
    expect(validateCustomerAddress(null)).toEqual({
      valid: false,
      missing: ["full_name", "phone", "street_address", "city", "state"],
    });
  });

  it("reports only the blank fields", () => {
    const r = validateCustomerAddress({
      full_name: "Ada Obi",
      phone: "08031234567",
      street_address: "  ",
      city: "",
      state: "Lagos",
    });

    expect(r.valid).toBe(false);
    expect(r.missing).toEqual(["street_address", "city"]);
  });

  it("accepts a complete address", () => {
    const r = validateCustomerAddress({
      full_name: "Ada Obi",
      phone: "08031234567",
      street_address: "12 Allen Ave",
      city: "Ikeja",
      state: "Lagos",
    });

    expect(r).toEqual({ valid: true, missing: [] });
  });
});

describe("snapshots", () => {
  it("keeps only the customer-facing pickup fields", () => {
    const snap = snapshotPickupLocation(pickup({ is_default: true }));

    expect(snap).toEqual({
      id: "p1",
      label: "Ikeja",
      address: "12 Allen Ave",
      notes: null,
      phone: null,
    });
    expect(snap).not.toHaveProperty("store_id");
    expect(snap).not.toHaveProperty("is_default");
  });

  it("keeps only the customer-facing zone fields", () => {
    const snap = snapshotDeliveryZone(zone({ fee: "2500" as any }));

    expect(snap).toEqual({
      id: "z1",
      label: "Lagos Mainland",
      address: "Lagos",
      city: "Lagos",
      state: "Lagos",
      fee: 2_500,
      notes: null,
    });
    expect(snap).not.toHaveProperty("free_threshold");
  });
});

describe("sorting", () => {
  it("puts the default pickup location first, then sorts by label", () => {
    const sorted = sortPickupLocations([
      pickup({ id: "a", label: "Yaba" }),
      pickup({ id: "b", label: "Surulere" }),
      pickup({ id: "c", label: "Ikeja", is_default: true }),
    ]);

    expect(sorted.map((l) => l.id)).toEqual(["c", "b", "a"]);
  });

  it("puts the default delivery zone first, then sorts by label", () => {
    const sorted = sortDeliveryZones([
      zone({ id: "a", label: "Yaba" }),
      zone({ id: "b", label: "Abuja", is_default: true }),
      zone({ id: "c", label: "Lekki" }),
    ]);

    expect(sorted.map((z) => z.id)).toEqual(["b", "c", "a"]);
  });

  it("does not mutate the input array", () => {
    const input = [pickup({ id: "a", label: "Yaba" }), pickup({ id: "b", label: "Abuja" })];
    sortPickupLocations(input);

    expect(input.map((l) => l.id)).toEqual(["a", "b"]);
  });
});
