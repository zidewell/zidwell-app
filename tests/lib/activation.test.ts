// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

let db: any;

vi.mock("@/lib/supabase-admin", () => ({
  getSupabaseAdmin: () => db,
}));

import {
  ACTIVATION_FEE,
  ACTIVATION_MIN_FUNDING,
  activationRequired,
  processActivation,
} from "@/lib/activation";

const state = {
  user: {} as Record<string, any>,
  business: {} as Record<string, any>,
  fresh: {} as Record<string, any>,
  claim: null as Record<string, any> | null,
  feeTx: null as Record<string, any> | null,
  flipErrorOnce: null as Error | null,
};

const calls = {
  rpc: [] as Array<{ name: string; params: Record<string, any> }>,
  updates: [] as Array<{ table: string; payload: Record<string, any> }>,
  inserts: [] as Array<{ table: string; payload: Record<string, any> }>,
};

function makeBuilder(table: string) {
  let selected = "";
  let payload: Record<string, any> | null = null;
  let updateError: Error | null = null;

  const builder: any = {
    select: vi.fn((columns: string) => {
      selected = columns;
      return builder;
    }),
    eq: vi.fn(() => builder),
    is: vi.fn(() => builder),
    or: vi.fn(() => builder),
    update: vi.fn((next: Record<string, any>) => {
      payload = next;
      calls.updates.push({ table, payload: next });
      if (next.activation_paid === true && state.flipErrorOnce) {
        updateError = state.flipErrorOnce;
        state.flipErrorOnce = null;
      }
      return builder;
    }),
    insert: vi.fn((next: Record<string, any>) => {
      payload = next;
      calls.inserts.push({ table, payload: next });
      return builder;
    }),
    single: vi.fn(async () => {
      if (table === "users") {
        if (selected.includes("wallet_frozen")) {
          return { data: state.fresh, error: null };
        }
        return { data: state.user, error: null };
      }
      if (table === "businesses") {
        return { data: state.business, error: null };
      }
      if (table === "transactions") {
        return { data: { id: "tx_activation" }, error: null };
      }
      return { data: null, error: null };
    }),
    maybeSingle: vi.fn(async () => {
      if (table === "businesses") {
        return { data: state.business, error: null };
      }
      if (table === "users") {
        return { data: state.claim, error: null };
      }
      if (table === "transactions" && selected.includes("reference")) {
        return { data: state.feeTx, error: null };
      }
      return { data: null, error: null };
    }),
    then: (resolve: (value: any) => any) =>
      Promise.resolve({ data: null, error: updateError }).then(resolve),
  };

  // Keep TS from treating `payload` as unused; the chain above records it.
  void payload;
  return builder;
}

describe("business activation", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});

    calls.rpc.length = 0;
    calls.updates.length = 0;
    calls.inserts.length = 0;

    state.user = {
      id: "u1",
      wallet_balance: 1950,
      activation_paid: false,
      activation_reference: null,
      purpose: "business",
      is_business_registered: true,
      kyc_cohort: "new",
    };
    state.business = { cac_verified: true };
    state.fresh = { wallet_balance: 1950, wallet_frozen: false };
    state.claim = { id: "u1" };
    state.feeTx = null;
    state.flipErrorOnce = null;

    db = {
      from: vi.fn((table: string) => makeBuilder(table)),
      rpc: vi.fn(async (name: string, params: Record<string, any>) => {
        calls.rpc.push({ name, params });
        return { data: 950, error: null };
      }),
    };
  });

  describe("activationRequired predicate", () => {
    it("targets CAC-verified registered business accounts in new/existing cohorts that have not paid", () => {
      expect(activationRequired(state.user, state.business)).toBe(true);
      expect(
        activationRequired({ ...state.user, kyc_cohort: "existing" }, state.business),
      ).toBe(true);
      expect(activationRequired({ ...state.user, purpose: "personal" }, state.business)).toBe(
        false,
      );
      expect(
        activationRequired(
          { ...state.user, is_business_registered: false },
          state.business,
        ),
      ).toBe(false);
      expect(
        activationRequired({ ...state.user, activation_paid: true }, state.business),
      ).toBe(false);
      expect(activationRequired(state.user, { cac_verified: false })).toBe(false);
      expect(activationRequired(state.user, null)).toBe(false);
    });
  });

  it("charges exactly ₦1,000 through the single six-parameter RPC", async () => {
    const result = await processActivation({
      userId: "u1",
      depositAmount: ACTIVATION_MIN_FUNDING,
      nombaTxId: "NOMBA_1",
    });

    expect(result.ok).toBe(true);
    expect(result.activated).toBe(true);
    expect(result.feeCharged).toBe(ACTIVATION_FEE);
    expect(result.newBalance).toBe(950);

    expect(calls.rpc).toHaveLength(1);
    expect(calls.rpc[0].name).toBe("mutate_wallet_balance");
    expect(Object.keys(calls.rpc[0].params)).toHaveLength(6);
    expect(calls.rpc[0].params).toEqual({
      p_user_id: "u1",
      p_amount: -1000,
      p_transaction_id: "tx_activation",
      p_reason: "business_activation_fee",
      p_idempotency_key: "activation_fee_u1",
      p_bypass_freeze: false,
    });

    const feeTx = calls.inserts.find((c) => c.table === "transactions");
    expect(feeTx?.payload).toMatchObject({
      type: "activation_fee",
      amount: 1000,
      gross_amount: 1000,
      status: "pending",
    });
    expect(feeTx?.payload.metadata).toMatchObject({
      nomba_transaction_id: "NOMBA_1",
      deposit_amount: 2000,
    });
  });

  it("ignores deposits below the cohort activation threshold", async () => {
    const result = await processActivation({
      userId: "u1",
      depositAmount: 1999,
    });

    expect(result.ok).toBe(true);
    expect(result.activated).toBe(false);
    expect(result.reason).toMatch(/below/i);
    expect(calls.rpc).toHaveLength(0);
  });

  it("charges existing cohort users ₦500 with a ₦1,500 minimum deposit", async () => {
    state.user.kyc_cohort = "existing";
    state.user.wallet_balance = 1450;
    state.fresh.wallet_balance = 1450;
    db.rpc = vi.fn(async (name: string, params: Record<string, any>) => {
      calls.rpc.push({ name, params });
      return { data: 950, error: null };
    });

    const result = await processActivation({
      userId: "u1",
      depositAmount: 1500,
      nombaTxId: "NOMBA_EXISTING",
    });

    expect(result.ok).toBe(true);
    expect(result.activated).toBe(true);
    expect(result.feeCharged).toBe(500);
    expect(calls.rpc[0].params.p_amount).toBe(-500);
    const feeTx = calls.inserts.find((c) => c.table === "transactions");
    expect(feeTx?.payload).toMatchObject({
      amount: 500,
      gross_amount: 500,
      net_amount: 500,
    });
    expect(feeTx?.payload.metadata).toMatchObject({
      activation_fee: 500,
      activation_min_funding: 1500,
      activation_cohort: "existing",
    });
  });

  it("defers the fee until CAC is verified", async () => {
    state.business.cac_verified = false;

    const result = await processActivation({
      userId: "u1",
      depositAmount: ACTIVATION_MIN_FUNDING,
    });

    expect(result.ok).toBe(true);
    expect(result.activated).toBe(false);
    expect(result.reason).toMatch(/CAC/i);
    expect(calls.rpc).toHaveLength(0);
  });

  it("finalizes an activation whose fee was already debited but not flipped", async () => {
    state.flipErrorOnce = new Error("activation_paid write failed");

    const first = await processActivation({
      userId: "u1",
      depositAmount: ACTIVATION_MIN_FUNDING,
      nombaTxId: "NOMBA_1",
    });

    expect(first.ok).toBe(false);
    expect(calls.rpc).toHaveLength(1);

    // Simulate the persisted state after that failed flip: debit succeeded,
    // the fee tx is marked successful, and the claim is still held.
    state.user.activation_reference = "NOMBA_1";
    state.user.wallet_balance = 950;
    state.fresh.wallet_balance = 950;
    state.feeTx = {
      id: "tx_activation",
      status: "success",
      reference: "ACT-NOMBA_1",
    };

    const retry = await processActivation({
      userId: "u1",
      depositAmount: ACTIVATION_MIN_FUNDING,
      nombaTxId: "NOMBA_1",
    });

    expect(retry.ok).toBe(true);
    expect(retry.activated).toBe(true);
    expect(calls.rpc).toHaveLength(1);
    expect(
      calls.updates.filter((c) => c.table === "users" && c.payload.activation_paid === true),
    ).toHaveLength(2);
  });

  it("replays a pending fee transaction with the same idempotency key", async () => {
    state.user.activation_reference = "NOMBA_1";
    state.feeTx = {
      id: "tx_activation",
      status: "pending",
      reference: "ACT-NOMBA_1",
    };

    const result = await processActivation({
      userId: "u1",
      depositAmount: ACTIVATION_MIN_FUNDING,
      nombaTxId: "NOMBA_1",
    });

    expect(result.ok).toBe(true);
    expect(result.activated).toBe(true);
    expect(calls.rpc).toHaveLength(1);
    expect(calls.rpc[0].params).toMatchObject({
      p_amount: -1000,
      p_transaction_id: "tx_activation",
      p_idempotency_key: "activation_fee_u1",
    });
  });

  it("does not double-charge when the activation claim is already taken", async () => {
    state.claim = null;

    const result = await processActivation({
      userId: "u1",
      depositAmount: ACTIVATION_MIN_FUNDING,
    });

    expect(result.ok).toBe(true);
    expect(result.alreadyClaimed).toBe(true);
    expect(calls.rpc).toHaveLength(0);
  });

  it("releases the claim and does not debit when the net balance is too low", async () => {
    state.fresh.wallet_balance = 500;

    const result = await processActivation({
      userId: "u1",
      depositAmount: ACTIVATION_MIN_FUNDING,
    });

    expect(result.ok).toBe(true);
    expect(result.activated).toBe(false);
    expect(result.reason).toMatch(/below/i);
    expect(calls.rpc).toHaveLength(0);
    expect(
      calls.updates.some(
        (c) =>
          c.table === "users" && c.payload.activation_reference === null,
      ),
    ).toBe(true);
  });
});
