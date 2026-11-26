// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db } = vi.hoisted(() => ({ db: { from: vi.fn() } }));

vi.mock("@/lib/supabase-admin", () => ({ getSupabaseAdmin: () => db }));
vi.mock("@/lib/kyc/mode", () => ({ kycMode: () => "live" }));

import { getKycAccess } from "@/lib/kyc/access";
import { getKycStatus } from "@/lib/kyc/status";

function mockDb(
  user: Record<string, any> | null,
  biz: Record<string, any> | null = null,
) {
  db.from.mockImplementation((table: string) => {
    const builder: any = {
      select: () => builder,
      eq: () => builder,
      is: () => builder,
      or: () => builder,
      single: async () => ({ data: table === "users" ? user : null, error: null }),
      maybeSingle: async () => ({
        data: table === "businesses" ? biz : null,
        error: null,
      }),
    };
    return builder;
  });
}

const completePersonal = {
  kyc_cohort: "new",
  region: "nigeria",
  purpose: "personal",
  heard_from: "friend",
  identity_verified: true,
  verification_status: "verified",
  pin_set: true,
  bank_account_number: "1234567890",
};

describe("getKycAccess — server truth for verified-only access", () => {
  beforeEach(() => {
    db.from.mockReset();
  });

  it("blocks an existing legacy user until the new re-verification flow is done", async () => {
    mockDb({
      kyc_cohort: "existing",
      bvn_verification: "verified", // legacy flag must not grant access
      region: null,
      purpose: null,
      heard_from: null,
      identity_verified: false,
      pin_set: true,
      bank_account_number: "3580219918",
    });

    const access = await getKycAccess("u1");
    const status = await getKycStatus("u1");

    expect(access.verified).toBe(false);
    expect(access.code).toBe("KYC_VERIFICATION_REQUIRED");
    expect(access.next).toBe("profile_region");
    expect(status.legacy).toBe(true);
    expect(status.steps.pin).toBe("skipped");
    expect(status.steps.account).toBe("done");
    expect(status.activationRequired).toBe(false);
  });

  it("grants access to an existing user after profile + identity, without PIN or provisioning again", async () => {
    mockDb({
      kyc_cohort: "existing",
      bvn_verification: "verified",
      region: "nigeria",
      purpose: "personal",
      heard_from: "friend",
      identity_verified: true,
      verification_status: "verified",
      // Deliberately missing pin_set / bank_account_number: existing users
      // must never be sent back through those steps.
    });

    const access = await getKycAccess("u1");
    const status = await getKycStatus("u1");

    expect(access.verified).toBe(true);
    expect(status.complete).toBe(true);
    expect(status.next).toBeNull();
    expect(status.steps.pin).toBe("skipped");
    expect(status.steps.account).toBe("done");
    expect(status.activationRequired).toBe(false);
  });

  it("requires existing CAC-verified business users to pay ₦500 activation", async () => {
    mockDb(
      {
        kyc_cohort: "existing",
        bvn_verification: "verified",
        region: "nigeria",
        purpose: "business",
        heard_from: "friend",
        identity_verified: true,
        verification_status: "verified",
        is_business_registered: true,
        activation_paid: false,
        has_business_account_pro: true,
      },
      {
        cac_verified: true,
        verification_status: "verified",
        business_type: "retail",
        team_size: "1-10",
        is_registered: true,
        business_name: "Zidwell Existing Ltd",
      },
    );

    const status = await getKycStatus("u1");
    expect(status.activationRequired).toBe(true);
    expect(status.activationPaid).toBe(false);
    expect(status.activationFee).toBe(500);
    expect(status.activationMinDeposit).toBe(1500);
  });

  it("verifies a fully onboarded new personal user", async () => {
    mockDb(completePersonal);

    const access = await getKycAccess("u1");

    expect(access.verified).toBe(true);
    expect(access.complete).toBe(true);
    expect(access.code).toBeNull();
  });

  it("does not let the activation fee become a KYC gate", async () => {
    mockDb(
      {
        ...completePersonal,
        purpose: "business",
        is_business_registered: true,
        activation_paid: false,
      },
      {
        cac_verified: true,
        verification_status: "verified",
        business_type: "retail",
        team_size: "1-10",
        is_registered: true,
        business_name: "Zidwell Test Ltd",
      },
    );

    const access = await getKycAccess("u1");

    expect(access.verified).toBe(true);
    expect(access.activationRequired).toBe(true);
    expect(access.activationPaid).toBe(false);
    expect(access.activationFee).toBe(1000);
    expect(access.activationMinDeposit).toBe(2000);
  });

  it("still blocks a new user with incomplete profile steps", async () => {
    mockDb({ kyc_cohort: "new", purpose: "personal" });

    const access = await getKycAccess("u1");

    expect(access.verified).toBe(false);
    expect(access.next).toBe("profile_region");
  });
});
