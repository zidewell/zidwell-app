import { describe, expect, it } from "vitest";
import { hasRealName, resolveFullName } from "@/lib/resolve-name";

describe("resolveFullName", () => {
  it("prefers an explicit full name", () => {
    expect(resolveFullName({ full_name: "Ada Obi", first_name: "Bola", email: "x@y.com" })).toBe(
      "Ada Obi",
    );
  });

  it("ignores the em-dash placeholder", () => {
    expect(resolveFullName({ full_name: "—", first_name: "Ada", last_name: "Obi" })).toBe("Ada Obi");
  });

  it("joins first and last name", () => {
    expect(resolveFullName({ first_name: "Ada", last_name: "Obi" })).toBe("Ada Obi");
    expect(resolveFullName({ first_name: "Ada" })).toBe("Ada");
    expect(resolveFullName({ last_name: "Obi" })).toBe("Obi");
  });

  it("falls back to a name field", () => {
    expect(resolveFullName({ name: "Zidwell Ltd" })).toBe("Zidwell Ltd");
  });

  it("derives a readable name from the email local part", () => {
    expect(resolveFullName({ email: "ada.obi@example.com" })).toBe("Ada obi");
    expect(resolveFullName({ email: "ada_obi+tag@example.com" })).toBe("Ada obi+tag");
  });

  it("returns an em dash when nothing usable exists", () => {
    expect(resolveFullName({})).toBe("—");
    expect(resolveFullName(null)).toBe("—");
    expect(resolveFullName({ email: "not-an-email" })).toBe("—");
    expect(resolveFullName({ first_name: "   ", full_name: "  " })).toBe("—");
  });

  it("trims surrounding whitespace", () => {
    expect(resolveFullName({ first_name: "  Ada ", last_name: " Obi  " })).toBe("Ada Obi");
  });
});

describe("hasRealName", () => {
  it("is true for any concrete name field", () => {
    expect(hasRealName({ full_name: "Ada Obi" })).toBe(true);
    expect(hasRealName({ first_name: "Ada" })).toBe(true);
    expect(hasRealName({ last_name: "Obi" })).toBe(true);
    expect(hasRealName({ name: "Zidwell" })).toBe(true);
  });

  it("is false for the placeholder or an empty row", () => {
    expect(hasRealName({ full_name: "—" })).toBe(false);
    expect(hasRealName({})).toBe(false);
    expect(hasRealName(null)).toBe(false);
  });
});
