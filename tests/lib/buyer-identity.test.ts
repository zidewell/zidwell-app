// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  clearBuyerIdentity,
  loadBuyerIdentity,
  saveBuyerIdentity,
} from "@/lib/buyer-identity";

const SLUG = "ada-store";

describe("buyer identity persistence", () => {
  beforeEach(() => {
    clearBuyerIdentity(SLUG);
    clearBuyerIdentity("other-page");
  });

  it("saves and reloads the full identity", () => {
    saveBuyerIdentity(SLUG, { name: "Ada Obi", email: "ada@example.com", phone: "08031234567" });

    expect(loadBuyerIdentity(SLUG)).toEqual({
      name: "Ada Obi",
      email: "ada@example.com",
      phone: "08031234567",
    });
  });

  it("returns an empty object when nothing is stored", () => {
    expect(loadBuyerIdentity("never-seen")).toEqual({});
  });

  it("is scoped per payment page", () => {
    saveBuyerIdentity(SLUG, { name: "Ada Obi" });
    saveBuyerIdentity("other-page", { name: "Bola Ade" });

    expect(loadBuyerIdentity(SLUG).name).toBe("Ada Obi");
    expect(loadBuyerIdentity("other-page").name).toBe("Bola Ade");
  });

  it("prefers the cookie over localStorage", () => {
    saveBuyerIdentity(SLUG, { email: "cookie@example.com" });
    localStorage.setItem(`zidwell_buyer_email_${SLUG}`, "local@example.com");

    expect(loadBuyerIdentity(SLUG).email).toBe("cookie@example.com");
  });

  it("falls back to localStorage when the cookie is gone", () => {
    localStorage.setItem(`zidwell_buyer_name_${SLUG}`, "Local Name");

    expect(loadBuyerIdentity(SLUG).name).toBe("Local Name");
  });

  it("round-trips special characters", () => {
    saveBuyerIdentity(SLUG, { name: "Ada & Obi (Ltd)", email: "a+b@example.com" });

    expect(loadBuyerIdentity(SLUG)).toMatchObject({
      name: "Ada & Obi (Ltd)",
      email: "a+b@example.com",
    });
  });

  it("ignores empty fields", () => {
    saveBuyerIdentity(SLUG, { name: "", email: "ada@example.com" });

    expect(loadBuyerIdentity(SLUG).name).toBeUndefined();
  });

  it("clears everything", () => {
    saveBuyerIdentity(SLUG, { name: "Ada Obi", phone: "08031234567" });
    clearBuyerIdentity(SLUG);

    expect(loadBuyerIdentity(SLUG)).toEqual({});
    expect(localStorage.getItem(`zidwell_buyer_name_${SLUG}`)).toBeNull();
  });

  it("does not throw when localStorage is unavailable", () => {
    const original = window.localStorage;
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new Error("blocked");
      },
    });

    expect(() => saveBuyerIdentity(SLUG, { name: "Ada" })).not.toThrow();
    expect(loadBuyerIdentity(SLUG)).toEqual({});

    Object.defineProperty(window, "localStorage", { configurable: true, value: original });
  });
});
