// @vitest-environment node
import { describe, expect, it } from "vitest";
import { evaluateKycAccess } from "@/lib/kyc/access";
import type { KycStatus } from "@/lib/kyc/status";

function status(overrides: Partial<KycStatus> = {}): KycStatus {
  return {
    steps: {
      profile_region: "done",
      profile_purpose: "done",
      profile_business: "skipped",
      profile_preferences: "done",
      identity: "done",
      pin: "done",
      business: "skipped",
      account: "done",
    },
    next: null,
    blocked: null,
    complete: true,
    mode: "live",
    legacy: false,
    canDeclareUnregistered: false,
    activationRequired: false,
    activationPaid: false,
    activationFee: 1000,
    activationMinDeposit: 2000,
    ...overrides,
  } as KycStatus;
}

describe("evaluateKycAccess", () => {
  it("requires the new KYC flow even when a legacy user has bvn_verification=verified", () => {
    // bvn_verification is deliberately absent from this predicate: only the
    // server-computed KYC state can grant access to verified-only routes.
    const access = evaluateKycAccess(
      status({
        complete: false,
        legacy: true,
        steps: {
          profile_region: "todo",
          profile_purpose: "locked",
          profile_business: "skipped",
          profile_preferences: "locked",
          identity: "todo",
          pin: "skipped",
          business: "skipped",
          account: "done",
        },
        next: "profile_region",
      }),
    );

    expect(access.verified).toBe(false);
    expect(access.code).toBe("KYC_VERIFICATION_REQUIRED");
    expect(access.next).toBe("profile_region");
  });

  it("grants access only when the state machine is complete and identity is done", () => {
    const access = evaluateKycAccess(status());

    expect(access.verified).toBe(true);
    expect(access.complete).toBe(true);
    expect(access.identityDone).toBe(true);
    expect(access.code).toBeNull();
  });

  it("does not grant access while identity is still in review", () => {
    const access = evaluateKycAccess(
      status({
        complete: false,
        steps: { ...status().steps, identity: "review" },
      }),
    );

    expect(access.identityDone).toBe(false);
    expect(access.verified).toBe(false);
    expect(access.code).toBe("KYC_VERIFICATION_REQUIRED");
  });

  it("does not grant access when the account is blocked by region", () => {
    const access = evaluateKycAccess(
      status({
        blocked: "region",
        complete: false,
        next: null,
        steps: { ...status().steps, identity: "todo" },
      }),
    );

    expect(access.verified).toBe(false);
    expect(access.code).toBe("KYC_REGION_UNSUPPORTED");
    expect(access.message).toMatch(/Nigeria only/i);
  });

  it("keeps activation state separate from KYC verification", () => {
    const access = evaluateKycAccess(
      status({
        activationRequired: true,
        activationPaid: false,
        activationFee: 1000,
        activationMinDeposit: 2000,
      }),
    );

    expect(access.verified).toBe(true);
    expect(access.activationRequired).toBe(true);
    expect(access.activationPaid).toBe(false);
    expect(access.activationFee).toBe(1000);
    expect(access.activationMinDeposit).toBe(2000);
  });
});
