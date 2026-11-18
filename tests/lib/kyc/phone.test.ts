import { describe, expect, it } from "vitest";
import { normalizePhone } from "@/lib/kyc/phone";

describe("normalizePhone", () => {
  it("normalizes the local Nigerian format", () => {
    expect(normalizePhone("08031234567")).toBe("+2348031234567");
    expect(normalizePhone("0803 123 4567")).toBe("+2348031234567");
    expect(normalizePhone("0803-123-4567")).toBe("+2348031234567");
  });

  it("normalizes a 10-digit number without the leading zero", () => {
    expect(normalizePhone("8031234567")).toBe("+2348031234567");
  });

  it("accepts an international +234 number", () => {
    expect(normalizePhone("+2348031234567")).toBe("+2348031234567");
    expect(normalizePhone("+234 803 123 4567")).toBe("+2348031234567");
  });

  it("accepts a 234-prefixed number without a plus", () => {
    expect(normalizePhone("2348031234567")).toBe("+2348031234567");
  });

  it("repairs the common '+234 0803…' double-zero typo", () => {
    expect(normalizePhone("+23408031234567")).toBe("+2348031234567");
  });

  it("keeps other international numbers", () => {
    expect(normalizePhone("+1 415 555 2671")).toBe("+14155552671");
    expect(normalizePhone("+44 20 7946 0958")).toBe("+442079460958");
  });

  it("rejects implausible input", () => {
    expect(normalizePhone("")).toBeNull();
    expect(normalizePhone("abc")).toBeNull();
    expect(normalizePhone("123")).toBeNull();
    expect(normalizePhone("0803")).toBeNull();
    expect(normalizePhone(null as unknown as string)).toBeNull();
    expect(normalizePhone(undefined as unknown as string)).toBeNull();
  });

  it("rejects an international number that is too long", () => {
    expect(normalizePhone("+1234567890123456")).toBeNull();
  });
});
