// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  getSafeVerificationRedirect,
  isKycRequiredRoute,
  KYC_REQUIRED_ROUTES,
} from "@/lib/kyc/routes";

describe("isKycRequiredRoute", () => {
  it("protects every route in the shared list", () => {
    for (const route of KYC_REQUIRED_ROUTES) {
      expect(isKycRequiredRoute(route), route).toBe(true);
    }
  });

  it("includes the transactions page that previously drifted out of the lists", () => {
    expect(isKycRequiredRoute("/dashboard/transactions")).toBe(true);
    expect(isKycRequiredRoute("/dashboard/transactions/tx_123")).toBe(true);
  });

  it("matches nested child routes, closing the exact-match proxy bypass", () => {
    expect(isKycRequiredRoute("/dashboard/fund-account/transfer-page")).toBe(true);
    expect(isKycRequiredRoute("/dashboard/services/create-invoice/create")).toBe(true);
    expect(
      isKycRequiredRoute("/dashboard/services/create-invoice/invoice/edit/1"),
    ).toBe(true);
  });

  it("does not treat similarly named or unprotected routes as protected", () => {
    expect(isKycRequiredRoute("/dashboard")).toBe(false);
    expect(isKycRequiredRoute("/dashboard/fund-account-fake")).toBe(false);
    expect(isKycRequiredRoute("/dashboard/services/bookkeeping")).toBe(false);
    expect(isKycRequiredRoute("/verification")).toBe(false);
    expect(isKycRequiredRoute(null)).toBe(false);
  });
});

describe("getSafeVerificationRedirect", () => {
  it("keeps root-relative paths and query strings", () => {
    expect(getSafeVerificationRedirect("/dashboard/transactions")).toBe(
      "/dashboard/transactions",
    );
    expect(getSafeVerificationRedirect("/dashboard/transactions?page=2")).toBe(
      "/dashboard/transactions?page=2",
    );
  });

  it("rejects external, protocol-relative, and script URLs", () => {
    expect(getSafeVerificationRedirect("https://evil.example")).toBeNull();
    expect(getSafeVerificationRedirect("//evil.example/path")).toBeNull();
    expect(getSafeVerificationRedirect("javascript:alert(1)")).toBeNull();
    expect(getSafeVerificationRedirect("dashboard/transactions")).toBeNull();
    expect(getSafeVerificationRedirect("")).toBeNull();
    expect(getSafeVerificationRedirect(null)).toBeNull();
  });
});
