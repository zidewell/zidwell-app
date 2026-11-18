import { describe, expect, it } from "vitest";
import { fulfillmentFromPayment, renderFulfillmentBlock } from "@/lib/delivery-email-block";

describe("renderFulfillmentBlock", () => {
  it("renders nothing for missing, unknown or digital fulfillment", () => {
    expect(renderFulfillmentBlock(null)).toBe("");
    expect(renderFulfillmentBlock(undefined)).toBe("");
    expect(renderFulfillmentBlock({ method: null })).toBe("");
    expect(renderFulfillmentBlock({ method: "digital" })).toBe("");
  });

  describe("pickup", () => {
    it("renders the pickup location", () => {
      const html = renderFulfillmentBlock({
        method: "pickup",
        snapshot: { label: "Ikeja Hub", address: "12 Allen Ave", notes: "Ring the bell", phone: "0803" },
      });

      expect(html).toContain("Pickup details");
      expect(html).toContain("Ikeja Hub");
      expect(html).toContain("12 Allen Ave");
      expect(html).toContain("Ring the bell");
      expect(html).toContain("0803");
    });

    it("renders nothing when the snapshot is empty", () => {
      expect(renderFulfillmentBlock({ method: "pickup", snapshot: {} })).toBe("");
      expect(renderFulfillmentBlock({ method: "pickup" })).toBe("");
    });

    it("omits optional lines that are absent", () => {
      const html = renderFulfillmentBlock({
        method: "pickup",
        snapshot: { label: "Ikeja Hub" },
      });

      expect(html).toContain("Ikeja Hub");
      expect(html).not.toContain("📞");
    });
  });

  describe("delivery", () => {
    const customer = {
      full_name: "Ada Obi",
      phone: "08031234567",
      street_address: "5 Marina Rd",
      city: "Lagos",
      state: "Lagos",
    };

    it("renders the new zone + customer shape", () => {
      const html = renderFulfillmentBlock({
        method: "delivery",
        snapshot: { zone: { label: "Lagos Mainland", fee: 1500 }, customer },
        fee: 1500,
      });

      expect(html).toContain("Delivery details");
      expect(html).toContain("Lagos Mainland");
      expect(html).toContain("Ada Obi");
      expect(html).toContain("5 Marina Rd, Lagos, Lagos");
      expect(html).toContain("₦1,500");
    });

    it("renders a legacy flat address snapshot", () => {
      const html = renderFulfillmentBlock({ method: "delivery", snapshot: customer });

      expect(html).toContain("Ada Obi");
      expect(html).toContain("5 Marina Rd");
      expect(html).not.toContain("Zone:");
    });

    it("falls back to the zone fee when no fee is passed", () => {
      const html = renderFulfillmentBlock({
        method: "delivery",
        snapshot: { zone: { label: "Zone A", fee: 750 }, customer },
      });

      expect(html).toContain("₦750");
    });

    it("omits the fee line when free", () => {
      const html = renderFulfillmentBlock({ method: "delivery", snapshot: customer, fee: 0 });

      expect(html).not.toContain("Delivery fee");
    });

    it("renders nothing without a customer address", () => {
      expect(renderFulfillmentBlock({ method: "delivery", snapshot: {} })).toBe("");
      expect(renderFulfillmentBlock({ method: "delivery", snapshot: null })).toBe("");
    });

    it("includes notes when present", () => {
      const html = renderFulfillmentBlock({
        method: "delivery",
        snapshot: { ...customer, notes: "Call on arrival" },
      });

      expect(html).toContain("Notes: Call on arrival");
    });
  });
});

describe("fulfillmentFromPayment", () => {
  it("maps payment columns to the email input", () => {
    expect(
      fulfillmentFromPayment({
        fulfillment_method: "delivery",
        delivery_address_snapshot: { full_name: "Ada" },
        delivery_fee: 1500,
      }),
    ).toEqual({
      method: "delivery",
      snapshot: { full_name: "Ada" },
      fee: 1500,
    });
  });

  it("defaults missing fields", () => {
    expect(fulfillmentFromPayment(null)).toEqual({ method: null, snapshot: null, fee: 0 });
  });
});
