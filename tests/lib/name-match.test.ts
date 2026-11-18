import { describe, expect, it } from "vitest";
import { buildIdVerifiedName, compareNames } from "@/lib/name-match";

describe("compareNames", () => {
  it("matches identical names", () => {
    const r = compareNames("Ibrahim Lawal", "Ibrahim Lawal");

    expect(r.matched).toBe(true);
    expect(r.score).toBe(1);
    expect(r.overlap).toEqual(["IBRAHIM", "LAWAL"]);
  });

  it("tolerates reordered names", () => {
    const r = compareNames("Ibrahim Lawal", "Lawal Ibrahim");

    expect(r.matched).toBe(true);
    expect(r.score).toBe(1);
  });

  it("ignores titles", () => {
    expect(compareNames("Mr John Doe", "John Doe").score).toBe(1);
    expect(compareNames("Dr. Ada Obi", "Ada Obi").score).toBe(1);
    expect(compareNames("Chief Alhaji Musa", "Musa").score).toBe(1);
  });

  it("ignores generational suffixes", () => {
    expect(compareNames("John Doe Jr", "John Doe").score).toBe(1);
  });

  it("is case- and punctuation-insensitive", () => {
    expect(compareNames("Ade-Ola  Bello", "ade ola bello").score).toBe(1);
  });

  it("splits on apostrophes instead of removing them (current behaviour)", () => {
    // normalizeTokens turns "'" into a space, so "O'Brien" becomes two
    // tokens ("O", "BRIEN") that can never equal a single "OBRIEN" token.
    // Documented here so a future fix to the KYC matcher is a deliberate
    // decision rather than a silent behaviour change.
    const r = compareNames("O'Brien Chukwu Emeka", "OBRIEN CHUKWU EMEKA");

    expect(r.signupTokens).toEqual(["O", "BRIEN", "CHUKWU", "EMEKA"]);
    expect(r.score).toBe(0.5);
    expect(r.matched).toBe(false);
  });

  it("tolerates a missing middle name at the 0.6 threshold", () => {
    const r = compareNames("Adebayo Olamide Segun", "Adebayo Segun");

    expect(r.score).toBeCloseTo(2 / 3, 6);
    expect(r.matched).toBe(true);
  });

  it("rejects names that share too little", () => {
    const r = compareNames("John Doe", "Jane Doe");

    expect(r.score).toBe(0.5);
    expect(r.matched).toBe(false);
  });

  it("honours a custom threshold", () => {
    expect(compareNames("John Doe", "Jane Doe", { threshold: 0.5 }).matched).toBe(true);
  });

  it("returns no match when either side is empty or only a title", () => {
    expect(compareNames("", "John Doe")).toMatchObject({ matched: false, score: 0 });
    expect(compareNames("Mr", "Mr")).toMatchObject({ matched: false, score: 0 });
  });

  it("strips corporate suffixes only when asked", () => {
    expect(compareNames("Acme Ltd", "Acme").score).toBe(0.5);
    expect(
      compareNames("Acme Ltd", "Acme", { stripCorporate: true }).score,
    ).toBe(1);
  });

  it("returns the normalized token sets for debugging", () => {
    const r = compareNames("Mr John Doe", "JOHN DOE");

    expect(r.signupTokens).toEqual(["JOHN", "DOE"]);
    expect(r.idTokens).toEqual(["JOHN", "DOE"]);
  });
});

describe("buildIdVerifiedName", () => {
  it("joins and uppercases the parts", () => {
    expect(buildIdVerifiedName("ada", "Chidinma", "obi")).toBe("ADA CHIDINMA OBI");
  });

  it("skips missing parts", () => {
    expect(buildIdVerifiedName("ada", null, "obi")).toBe("ADA OBI");
    expect(buildIdVerifiedName(undefined, undefined, "obi")).toBe("OBI");
  });

  it("skips blank strings", () => {
    expect(buildIdVerifiedName("ada", "   ", "obi")).toBe("ADA OBI");
  });

  it("returns an empty string when nothing is supplied", () => {
    expect(buildIdVerifiedName()).toBe("");
  });
});
