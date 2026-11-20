// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  supabase: {
    auth: { getUser: vi.fn() },
  },
  getUserWithDetails: vi.fn(),
  hasSufficientTier: vi.fn(),
  getKycAccess: vi.fn(),
}));

vi.mock("@/lib/supabase-admin", () => ({
  getSupabaseAdmin: () => mocks.supabase,
  getUserWithDetails: mocks.getUserWithDetails,
  hasSufficientTier: mocks.hasSufficientTier,
}));

vi.mock("@/lib/kyc/access", () => ({
  getKycAccess: mocks.getKycAccess,
}));

import { proxy } from "@/proxy";

function makeReq(path: string) {
  return new NextRequest(`http://localhost:3000${path}`, {
    headers: {
      host: "localhost:3000",
      cookie: "sb-access-token=valid-token; sb-refresh-token=valid-refresh",
    },
  });
}

const access = (verified: boolean) => ({
  verified,
  complete: verified,
  identityDone: verified,
  next: verified ? null : "profile_region",
  blocked: null,
  code: verified ? null : "KYC_VERIFICATION_REQUIRED",
  message: verified
    ? "Verified"
    : "Complete verification to access this feature.",
  activationRequired: false,
  activationPaid: false,
  activationFee: 1000,
  activationMinDeposit: 2000,
});

describe("proxy — direct URL KYC enforcement", () => {
  beforeEach(() => {
    mocks.supabase.auth.getUser.mockReset();
    mocks.getUserWithDetails.mockReset();
    mocks.hasSufficientTier.mockReset();
    mocks.getKycAccess.mockReset();

    mocks.supabase.auth.getUser.mockResolvedValue({
      data: { user: { id: "u1" } },
      error: null,
    });
    mocks.getUserWithDetails.mockResolvedValue({
      id: "u1",
      is_blocked: false,
      admin_role: null,
    });
    mocks.hasSufficientTier.mockReturnValue(true);
  });

  it("redirects a direct visit to a protected page with a safe redirect param", async () => {
    mocks.getKycAccess.mockResolvedValue(access(false));

    const res = await proxy(makeReq("/dashboard/transactions?page=2"));

    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/verification");
    expect(location.searchParams.get("redirect")).toBe(
      "/dashboard/transactions?page=2",
    );
  });

  it("protects nested child routes, not just the exact route list", async () => {
    mocks.getKycAccess.mockResolvedValue(access(false));

    const res = await proxy(
      makeReq("/dashboard/services/create-invoice/create"),
    );

    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location")!);
    expect(location.searchParams.get("redirect")).toBe(
      "/dashboard/services/create-invoice/create",
    );
  });

  it("lets a verified user through", async () => {
    mocks.getKycAccess.mockResolvedValue(access(true));

    const res = await proxy(makeReq("/dashboard/transactions"));

    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(mocks.getKycAccess).toHaveBeenCalledWith("u1");
  });

  it("does not apply the KYC gate to unprotected dashboard routes", async () => {
    mocks.getKycAccess.mockResolvedValue(access(false));

    const res = await proxy(makeReq("/dashboard/services/bookkeeping"));

    expect(res.status).toBe(200);
    expect(mocks.getKycAccess).not.toHaveBeenCalled();
  });
});
