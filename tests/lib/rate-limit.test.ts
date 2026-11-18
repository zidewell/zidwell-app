// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  checkRateLimit,
  getClientIp,
  type RateLimitRule,
} from "@/lib/rate-limit";

/** Minimal stand-in for the Supabase chain used by checkRateLimit. */
function fakeSupabase(result: { count: number | null; error: any }) {
  const gte = vi.fn().mockResolvedValue(result);
  const eq = vi.fn().mockReturnValue({ gte });
  const select = vi.fn().mockReturnValue({ eq });
  const from = vi.fn().mockReturnValue({ select });

  return { client: { from } as any, from, select, eq, gte };
}

const RULE: RateLimitRule = { windowSeconds: 900, maxRequests: 3 };

describe("checkRateLimit", () => {
  it("allows requests while under the limit and reports what is left", async () => {
    const { client } = fakeSupabase({ count: 1, error: null });

    const r = await checkRateLimit(client, "pin_reset_request_log", "ip", "1.2.3.4", RULE);

    expect(r).toEqual({ allowed: true, remaining: 2, retryAfterSeconds: 0 });
  });

  it("blocks once the limit is reached", async () => {
    const { client } = fakeSupabase({ count: 3, error: null });

    const r = await checkRateLimit(client, "pin_reset_request_log", "ip", "1.2.3.4", RULE);

    expect(r).toEqual({ allowed: false, remaining: 0, retryAfterSeconds: 900 });
  });

  it("blocks when the limit is exceeded", async () => {
    const { client } = fakeSupabase({ count: 99, error: null });

    const r = await checkRateLimit(client, "pin_reset_request_log", "ip", "1.2.3.4", RULE);

    expect(r.allowed).toBe(false);
    expect(r.remaining).toBe(0);
  });

  it("treats a null count as zero used", async () => {
    const { client } = fakeSupabase({ count: null, error: null });

    const r = await checkRateLimit(client, "pin_reset_request_log", "ip", "1.2.3.4", RULE);

    expect(r.allowed).toBe(true);
    expect(r.remaining).toBe(3);
  });

  it("fails closed when the lookup errors", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = fakeSupabase({ count: null, error: { message: "boom" } });

    const r = await checkRateLimit(client, "pin_reset_request_log", "email", "a@b.com", RULE);

    expect(r).toEqual({ allowed: false, remaining: 0, retryAfterSeconds: 900 });
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("queries the requested table, column and time column inside the window", async () => {
    const { client, from, eq, gte } = fakeSupabase({ count: 0, error: null });

    await checkRateLimit(
      client,
      "pin_reset_verify_log",
      "user_id",
      "user-1",
      RULE,
      "attempted_at",
    );

    expect(from).toHaveBeenCalledWith("pin_reset_verify_log");
    expect(eq).toHaveBeenCalledWith("user_id", "user-1");
    expect(gte).toHaveBeenCalledWith("attempted_at", expect.any(String));

    const iso = gte.mock.calls[0][1] as string;
    const ageMs = Date.now() - new Date(iso).getTime();
    // ~15 minutes ago (allow a little scheduling drift)
    expect(ageMs).toBeGreaterThanOrEqual(899_000);
    expect(ageMs).toBeLessThanOrEqual(901_000);
  });
});

describe("getClientIp", () => {
  const req = (headers: Record<string, string>) => new Request("http://localhost", { headers });

  it("uses the first hop of x-forwarded-for", () => {
    expect(getClientIp(req({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" }))).toBe("1.2.3.4");
    expect(getClientIp(req({ "x-forwarded-for": " 9.9.9.9 " }))).toBe("9.9.9.9");
  });

  it("falls back to a single-IP header", () => {
    expect(getClientIp(req({ "x-real-ip": "2.2.2.2" }))).toBe("2.2.2.2");
    expect(getClientIp(req({ "cf-connecting-ip": "3.3.3.3" }))).toBe("3.3.3.3");
    expect(getClientIp(req({ "x-vercel-forwarded-for": "4.4.4.4" }))).toBe("4.4.4.4");
  });

  it("returns 'unknown' when no IP header is present", () => {
    expect(getClientIp(req({}))).toBe("unknown");
  });
});
