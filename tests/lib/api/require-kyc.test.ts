// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const { auth, accessMocks } = vi.hoisted(() => ({
  auth: { isAuthenticatedWithRefresh: vi.fn() },
  accessMocks: { getKycAccess: vi.fn() },
}));

vi.mock("@/lib/auth-check-api", () => ({
  isAuthenticatedWithRefresh: auth.isAuthenticatedWithRefresh,
}));

vi.mock("@/lib/kyc/access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/kyc/access")>();
  return { ...actual, getKycAccess: accessMocks.getKycAccess };
});

import { requireVerifiedKyc } from "@/lib/api/require-kyc";

const req = {} as NextRequest;

const verifiedAccess = {
  verified: true,
  complete: true,
  identityDone: true,
  next: null,
  blocked: null,
  code: null,
  message: "Verified",
  activationRequired: false,
  activationPaid: false,
  activationFee: 1000,
  activationMinDeposit: 2000,
};

const unverifiedAccess = {
  ...verifiedAccess,
  verified: false,
  complete: false,
  identityDone: false,
  next: "profile_region",
  code: "KYC_VERIFICATION_REQUIRED",
  message: "Complete verification to access this feature.",
};

describe("requireVerifiedKyc — API bypass protection", () => {
  beforeEach(() => {
    auth.isAuthenticatedWithRefresh.mockReset();
    accessMocks.getKycAccess.mockReset();
    auth.isAuthenticatedWithRefresh.mockResolvedValue({
      user: { id: "u1" },
      newTokens: undefined,
    });
  });

  it("rejects unauthenticated action requests", async () => {
    auth.isAuthenticatedWithRefresh.mockResolvedValue({ user: null });

    const result = await requireVerifiedKyc(req);

    expect(result.error?.status).toBe(401);
    expect(result.user).toBeUndefined();
    expect(accessMocks.getKycAccess).not.toHaveBeenCalled();
  });

  it("rejects a body userId that does not match the session user", async () => {
    const result = await requireVerifiedKyc(req, "another-user");

    expect(result.error?.status).toBe(403);
    expect(accessMocks.getKycAccess).not.toHaveBeenCalled();
  });

  it("rejects a verified action when the authoritative KYC state is incomplete", async () => {
    accessMocks.getKycAccess.mockResolvedValue(unverifiedAccess);

    const result = await requireVerifiedKyc(req, "u1");

    expect(result.error?.status).toBe(403);
    const body = await result.error!.json();
    expect(body).toMatchObject({
      code: "KYC_VERIFICATION_REQUIRED",
      requiresVerification: true,
      kycNextStep: "profile_region",
      kycComplete: false,
    });
  });

  it("allows the action when KYC is complete", async () => {
    accessMocks.getKycAccess.mockResolvedValue(verifiedAccess);

    const result = await requireVerifiedKyc(req, "u1");

    expect(result.error).toBeUndefined();
    expect(result.user.id).toBe("u1");
    expect(result.access.verified).toBe(true);
  });
});
