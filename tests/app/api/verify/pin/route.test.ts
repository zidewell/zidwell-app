// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db } = vi.hoisted(() => ({ db: { from: vi.fn() } }));
const { kyc } = vi.hoisted(() => ({
  kyc: { blocked: null as null | string, steps: { identity: "todo", pin: "locked" } as any },
}));

// The wrapper is tested separately; here we call the handler directly.
vi.mock("@/lib/api/verify-route", () => ({ verifyRoute: (handler: any) => handler }));
vi.mock("@/lib/supabase-admin", () => ({ getSupabaseAdmin: () => db }));
vi.mock("@/lib/kyc/status", () => ({ getKycStatus: vi.fn(async () => kyc) }));

import { NextResponse } from "next/server";
import { POST } from "@/app/api/verify/pin/route";

function ctx(body: any, user: { id: string } | null = { id: "u1" }) {
  return {
    user,
    req: { json: async () => body } as any,
    respond: (payload: any, status = 200) => NextResponse.json(payload, { status }),
  } as any;
}

/** users.update().eq().or().select() resolves to { data, error }. */
function mockUpdate(result: { data: any; error: any }) {
  db.from.mockImplementation(() => {
    const builder: any = {
      update: () => builder,
      eq: () => builder,
      or: () => builder,
      select: async () => result,
    };
    return builder;
  });
}

const json = async (res: Response) => ({ status: res.status, body: await res.json() });

describe("POST /api/verify/pin", () => {
  beforeEach(() => {
    db.from.mockReset();
    kyc.blocked = null;
    kyc.steps = { identity: "done", pin: "todo" };
  });

  it("rejects a missing or unconfirmed PIN", async () => {
    const res = await json(await POST(ctx({ pin: "1234" })));

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("MISSING_PIN");
  });

  it("rejects an entirely empty PIN body", async () => {
    const res = await json(await POST(ctx({})));

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("MISSING_PIN");
  });

  it("rejects a 4-character non-numeric PIN", async () => {
    for (const pin of ["abc", "12a4", "    "]) {
      const res = await json(await POST(ctx({ pin, confirmPin: pin })));
      expect(res.body.code).toBe("INVALID_PIN_FORMAT");
    }
  });

  it("rejects mismatched confirmation", async () => {
    const res = await json(await POST(ctx({ pin: "7391", confirmPin: "7392" })));

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("PIN_MISMATCH");
  });

  it.each(["0000", "7777", "1234", "4321", "1212", "2580", "2024", "2026"])(
    "rejects the weak PIN %s",
    async (pin) => {
      const res = await json(await POST(ctx({ pin, confirmPin: pin })));

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("WEAK_PIN");
    },
  );

  it("rejects a PIN of the wrong length as a format error", async () => {
    for (const pin of ["123", "12345"]) {
      const res = await json(await POST(ctx({ pin, confirmPin: pin })));
      expect(res.body.code).toBe("INVALID_PIN_FORMAT");
    }
  });

  it("lets a non-blocklisted PIN through to the KYC gate", async () => {
    kyc.steps = { identity: "todo", pin: "locked" };

    const res = await json(await POST(ctx({ pin: "1357", confirmPin: "1357" })));

    expect(res.body.code).toBe("STEP_LOCKED");
  });

  it("blocks users outside the supported region", async () => {
    kyc.blocked = "region";

    const res = await json(await POST(ctx({ pin: "7391", confirmPin: "7391" })));

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("REGION_UNSUPPORTED");
  });

  it("refuses to set a PIN before identity verification", async () => {
    kyc.steps = { identity: "todo", pin: "locked" };

    const res = await json(await POST(ctx({ pin: "7391", confirmPin: "7391" })));

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("STEP_LOCKED");
    expect(res.body.step).toBe("identity");
  });

  it("refuses to overwrite an existing PIN", async () => {
    kyc.steps = { identity: "done", pin: "done" };

    const res = await json(await POST(ctx({ pin: "7391", confirmPin: "7391" })));

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("PIN_ALREADY_SET");
  });

  it("hashes and stores a strong PIN", async () => {
    let saved: any;
    db.from.mockImplementation(() => {
      const builder: any = {
        update: (payload: any) => {
          saved = payload;
          return builder;
        },
        eq: () => builder,
        or: () => builder,
        select: async () => ({ data: [{ id: "u1" }], error: null }),
      };
      return builder;
    });

    const res = await json(await POST(ctx({ pin: "7391", confirmPin: "7391" })));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true });
    expect(saved.pin_set).toBe(true);
    expect(saved.pin_attempts).toBe(0);
    expect(saved.verification_step).toBe(2);
    expect(saved.transaction_pin).toMatch(/^\$2[aby]\$/);
    expect(saved.transaction_pin).not.toContain("7391");
  });

  it("surfaces a database failure as retryable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockUpdate({ data: null, error: { message: "boom" } });

    const res = await json(await POST(ctx({ pin: "7391", confirmPin: "7391" })));

    expect(res.status).toBe(500);
    expect(res.body.code).toBe("DB_UPDATE_FAILED");
    expect(res.body.retryable).toBe(true);
  });

  it("returns a conflict when a concurrent request already set the PIN", async () => {
    mockUpdate({ data: [], error: null });

    const res = await json(await POST(ctx({ pin: "7391", confirmPin: "7391" })));

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("PIN_ALREADY_SET");
  });
});
