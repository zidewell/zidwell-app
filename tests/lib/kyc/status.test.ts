import { beforeEach, describe, expect, it, vi } from "vitest";

const { db } = vi.hoisted(() => ({ db: { from: vi.fn() } }));

vi.mock("@/lib/supabase-admin", () => ({ getSupabaseAdmin: () => db }));
vi.mock("@/lib/kyc/mode", () => ({ kycMode: () => "live" }));

import { getKycStatus } from "@/lib/kyc/status";

function mockDb(user: Record<string, any> | null, biz: Record<string, any> | null = null) {
  db.from.mockImplementation((table: string) => {
    const builder: any = {
      select: () => builder,
      eq: () => builder,
      single: async () => ({ data: table === "users" ? user : null, error: null }),
      maybeSingle: async () => ({ data: table === "businesses" ? biz : null, error: null }),
    };
    return builder;
  });
}

const verified = {
  purpose: "personal",
  identity_verified: true,
  pin_set: true,
  bank_account_number: "1234567890",
  verification_status: "verified",
  region: "nigeria",
  heard_from: "friend",
};

const businessProfile = {
  business_type: "retail",
  team_size: "1-10",
  is_registered: true,
  business_name: "Zidwell Test Ltd",
};

describe("getKycStatus — step machine", () => {
  beforeEach(() => {
    db.from.mockReset();
  });

  it("starts a brand-new user at the profile step", async () => {
    mockDb({ purpose: null });

    const s = await getKycStatus("u1");

    expect(s.steps).toEqual({
      profile_region: "todo",
      profile_purpose: "locked",
      profile_business: "skipped",
      profile_preferences: "locked",
      identity: "todo",
      pin: "locked",
      business: "skipped",
      account: "locked",
    });
    expect(s.next).toBe("profile_region");
    expect(s.complete).toBe(false);
    expect(s.blocked).toBeNull();
  });

  it("unlocks the PIN step once identity is verified", async () => {
    mockDb({ ...verified, pin_set: false });

    const s = await getKycStatus("u1");

    expect(s.steps.identity).toBe("done");
    expect(s.steps.pin).toBe("todo");
    expect(s.next).toBe("pin");
  });

  it("marks a non-business account complete after identity, PIN and bank details", async () => {
    mockDb(verified);

    const s = await getKycStatus("u1");

    expect(s.steps).toMatchObject({
      profile_region: "done",
      profile_purpose: "done",
      profile_business: "skipped",
      profile_preferences: "done",
      identity: "done",
      pin: "done",
      business: "skipped",
      account: "done",
    });
    expect(s.complete).toBe(true);
    expect(s.next).toBeNull();
  });

  it("puts identity into review when the provider flagged it", async () => {
    mockDb({
      ...verified,
      pin_set: false,
      identity_verified: false,
      verification_status: "needs_review",
    });

    const s = await getKycStatus("u1");

    expect(s.steps.identity).toBe("review");
    expect(s.steps.pin).toBe("locked");
    // A review is waiting on the provider: there is no next action to take.
    expect(s.next).toBeNull();
  });

  it("keeps the account step locked until the bank account exists", async () => {
    mockDb({ ...verified, bank_account_number: null });

    const s = await getKycStatus("u1");

    expect(s.steps.account).toBe("todo");
    expect(s.complete).toBe(false);
    expect(s.next).toBe("account");
  });

  it("requires CAC for a registered business account", async () => {
    mockDb(
      {
        ...verified,
        purpose: "business",
        is_business_registered: true,
        bank_account_number: null,
      },
      { ...businessProfile, cac_verified: false, verification_status: "pending" },
    );

    const s = await getKycStatus("u1");

    expect(s.steps.profile_business).toBe("done");
    expect(s.steps.business).toBe("todo");
    expect(s.steps.account).toBe("locked");
    expect(s.next).toBe("business");
  });

  it("treats a CAC-verified business as done", async () => {
    mockDb(
      {
        ...verified,
        purpose: "business",
        is_business_registered: true,
        bank_account_number: "0012345678",
      },
      { ...businessProfile, cac_verified: true, verification_status: "verified" },
    );

    const s = await getKycStatus("u1");

    expect(s.steps.business).toBe("done");
    expect(s.complete).toBe(true);
  });

  it("skips CAC when the business is declared unregistered", async () => {
    mockDb(
      {
        ...verified,
        purpose: "business",
        is_business_registered: true,
      },
      {
        ...businessProfile,
        is_registered: false,
        cac_verified: false,
        verification_status: "unregistered",
      },
    );

    const s = await getKycStatus("u1");

    expect(s.steps.business).toBe("skipped");
    expect(s.canDeclareUnregistered).toBe(false);
    expect(s.complete).toBe(true);
  });

  it("lets an existing business customer declare unregistered", async () => {
    mockDb({
      ...verified,
      kyc_cohort: "existing",
      purpose: "business",
      region: null,
      heard_from: null,
    });

    const s = await getKycStatus("u1");

    expect(s.legacy).toBe(true);
    expect(s.canDeclareUnregistered).toBe(true);
  });

  it("blocks users outside Nigeria", async () => {
    mockDb({ ...verified, region: "outside" });

    const s = await getKycStatus("u1");

    expect(s.blocked).toBe("region");
    expect(s.next).toBeNull();
  });

  it("does not force CAC for a personal account that happens to have a business row", async () => {
    mockDb(
      verified,
      { cac_verified: false, verification_status: "verified" },
    );

    const s = await getKycStatus("u1");

    expect(s.steps.business).toBe("skipped");
    expect(s.steps.account).toBe("done");
    expect(s.legacy).toBe(false);
  });
});
