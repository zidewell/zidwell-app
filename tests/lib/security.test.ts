// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  analyzeLoginRisk,
  checkRateLimit,
  formatSecurityAlertEmail,
  generateSessionId,
  getClientIp,
  getGeoLocation,
  trackFailedAttempt,
  type DeviceInfo,
  type LoginSecurityContext,
} from "@/lib/security";

const req = (headers: Record<string, string> = {}, ip?: string) =>
  ({ headers: new Headers(headers), ip } as any);

const device = (over: Partial<DeviceInfo> = {}): DeviceInfo => ({
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
  platform: "Win32",
  language: "en-NG",
  timezone: "Africa/Lagos",
  fingerprint: "fp-1",
  ...over,
});

/** Chainable Supabase stand-in: every query resolves to the table's rows. */
function fakeSupabase(tables: Record<string, any[]>) {
  const from = vi.fn((table: string) => {
    const rows = tables[table] ?? [];
    const builder: any = {
      select: () => builder,
      eq: () => builder,
      order: () => builder,
      limit: () => Promise.resolve({ data: rows, error: null }),
      then: (resolve: any) => Promise.resolve({ data: rows, error: null }).then(resolve),
    };
    return builder;
  });
  return { from } as any;
}

describe("getClientIp", () => {
  it("prefers the Vercel header", () => {
    expect(
      getClientIp(
        req({
          "x-vercel-forwarded-for": "9.9.9.9",
          "x-forwarded-for": "1.1.1.1",
          "x-real-ip": "2.2.2.2",
        }),
      ),
    ).toBe("9.9.9.9");
  });

  it("falls back through forwarded and real-ip headers", () => {
    expect(getClientIp(req({ "x-forwarded-for": "1.1.1.1, 5.5.5.5" }))).toBe("1.1.1.1");
    expect(getClientIp(req({ "x-real-ip": "2.2.2.2" }))).toBe("2.2.2.2");
  });

  it("uses the platform ip property when no header exists", () => {
    expect(getClientIp(req({}, "3.3.3.3"))).toBe("3.3.3.3");
  });

  it("returns 'unknown' as a last resort", () => {
    expect(getClientIp(req())).toBe("unknown");
  });
});

describe("getGeoLocation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("short-circuits for local and private IPs without calling the network", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    for (const ip of ["127.0.0.1", "::1", "192.168.1.10", "10.2.3.4"]) {
      expect(await getGeoLocation(ip)).toEqual({
        country: "Local",
        city: "Development",
        countryCode: "LOCAL",
      });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("maps a successful lookup", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          country_name: "Nigeria",
          country_code: "NG",
          city: "Lagos",
          region: "Lagos",
          latitude: 6.5,
          longitude: 3.3,
          timezone: "Africa/Lagos",
        }),
      }),
    );

    expect(await getGeoLocation("102.89.0.1")).toEqual({
      country: "Nigeria",
      countryCode: "NG",
      city: "Lagos",
      region: "Lagos",
      latitude: 6.5,
      longitude: 3.3,
      timezone: "Africa/Lagos",
    });
  });

  it("returns Unknown when the provider reports an error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ error: true }) }));

    expect(await getGeoLocation("102.89.0.1")).toEqual({ country: "Unknown", city: "Unknown" });
  });

  it("degrades gracefully when the lookup throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));

    expect(await getGeoLocation("102.89.0.1")).toEqual({ country: "Unknown", city: "Unknown" });
  });
});

describe("checkRateLimit", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("allows the first attempt and reports the remaining budget", () => {
    const r = checkRateLimit("login:first", 5, 60_000);

    expect(r.allowed).toBe(true);
    expect(r.remaining).toBe(4);
    expect(r.totalAttempts).toBe(1);
  });

  it("decrements the budget on each attempt", () => {
    const id = "login:decrement";
    checkRateLimit(id, 3, 60_000);
    checkRateLimit(id, 3, 60_000);
    const third = checkRateLimit(id, 3, 60_000);

    expect(third.allowed).toBe(true);
    expect(third.remaining).toBe(0);
    expect(third.totalAttempts).toBe(3);
  });

  it("blocks once the maximum is reached", () => {
    const id = "login:blocked";
    for (let i = 0; i < 3; i++) checkRateLimit(id, 3, 60_000);
    const blocked = checkRateLimit(id, 3, 60_000);

    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
  });

  it("resets the budget after the window expires", () => {
    const id = "login:reset";
    for (let i = 0; i < 3; i++) checkRateLimit(id, 3, 60_000);
    expect(checkRateLimit(id, 3, 60_000).allowed).toBe(false);

    vi.advanceTimersByTime(60_001);

    const after = checkRateLimit(id, 3, 60_000);
    expect(after.allowed).toBe(true);
    expect(after.totalAttempts).toBe(1);
  });

  it("tracks identifiers independently", () => {
    for (let i = 0; i < 3; i++) checkRateLimit("login:user-a", 3, 60_000);

    expect(checkRateLimit("login:user-a", 3, 60_000).allowed).toBe(false);
    expect(checkRateLimit("login:user-b", 3, 60_000).allowed).toBe(true);
  });
});

describe("trackFailedAttempt", () => {
  it("does not throw for an unknown identifier", () => {
    expect(() => trackFailedAttempt("never-seen", "a@b.com")).not.toThrow();
  });

  it("records the email on a known identifier", () => {
    const id = "login:tracking";
    checkRateLimit(id, 5, 60_000);

    expect(() => trackFailedAttempt(id, "Ada@Example.com")).not.toThrow();
  });
});

describe("analyzeLoginRisk", () => {
  const base = {
    ip: "102.89.0.1",
    location: { country: "Nigeria", city: "Lagos" },
    device: device(),
    timestamp: new Date("2026-06-01T12:00:00.000Z"),
  };

  it("trusts the very first login", async () => {
    const supabase = fakeSupabase({ login_history: [], trusted_devices: [] });

    const r = await analyzeLoginRisk(supabase, "u1", base);

    expect(r.riskScore).toBe(0);
    expect(r.isKnownDevice).toBe(true);
    expect(r.reasons).toEqual(["First login"]);
  });

  it("scores a new country, city and device", async () => {
    const supabase = fakeSupabase({
      login_history: [
        { login_time: "2026-06-01T05:00:00.000Z", country: "Nigeria", city: "Lagos" },
      ],
      trusted_devices: [],
    });

    const r = await analyzeLoginRisk(supabase, "u1", {
      ...base,
      location: { country: "Ghana", city: "Accra" },
      timestamp: new Date("2026-06-01T12:00:00.000Z"), // 7h later: not impossible travel
    });

    expect(r.isKnownDevice).toBe(false);
    expect(r.riskScore).toBe(30); // 15 country + 5 city + 10 device
    expect(r.reasons).toEqual([
      "New country detected: Ghana",
      "New city: Accra",
      "New device",
    ]);
  });

  it("does not penalise a known device in a known city", async () => {
    const supabase = fakeSupabase({
      login_history: [
        { login_time: "2026-06-01T05:00:00.000Z", country: "Nigeria", city: "Lagos" },
      ],
      trusted_devices: [{ device_fingerprint: "fp-1" }],
    });

    const r = await analyzeLoginRisk(supabase, "u1", base);

    expect(r.isKnownDevice).toBe(true);
    expect(r.riskScore).toBe(0);
    expect(r.reasons).toEqual([]);
  });

  it("flags impossible travel when countries differ within two hours", async () => {
    const supabase = fakeSupabase({
      login_history: [
        { login_time: "2026-06-01T11:30:00.000Z", country: "Nigeria", city: "Lagos" },
      ],
      trusted_devices: [{ device_fingerprint: "fp-1" }],
    });

    const r = await analyzeLoginRisk(supabase, "u1", {
      ...base,
      location: { country: "United Kingdom", city: "London" },
      timestamp: new Date("2026-06-01T12:00:00.000Z"),
    });

    expect(r.reasons[0]).toMatch(/Impossible travel: Nigeria → United Kingdom/);
    expect(r.riskScore).toBeGreaterThanOrEqual(30);
  });

  it("adds a penalty for known Tor/VPN ranges", async () => {
    const supabase = fakeSupabase({
      login_history: [
        { login_time: "2026-06-01T11:00:00.000Z", country: "Nigeria", city: "Lagos" },
      ],
      trusted_devices: [{ device_fingerprint: "fp-1" }],
    });

    const r = await analyzeLoginRisk(supabase, "u1", { ...base, ip: "185.220.101.5" });

    expect(r.reasons).toContain("Suspicious IP range detected");
    expect(r.riskScore).toBe(20);
  });

  it("caps the risk score so a correct password is never auto-blocked", async () => {
    const supabase = fakeSupabase({
      login_history: [
        { login_time: "2026-06-01T11:59:00.000Z", country: "Nigeria", city: "Lagos" },
      ],
      trusted_devices: [],
    });

    const r = await analyzeLoginRisk(supabase, "u1", {
      ...base,
      ip: "45.9.1.2",
      location: { country: "Russia", city: "Moscow" },
      timestamp: new Date("2026-06-01T12:00:00.000Z"),
    });

    expect(r.riskScore).toBeLessThanOrEqual(50);
    expect(r.riskScore).toBe(50);
  });
});

describe("formatSecurityAlertEmail", () => {
  const context: LoginSecurityContext = {
    ip: "102.89.0.1",
    location: { country: "Nigeria", city: "Lagos" },
    device: device(),
    timestamp: new Date("2026-06-01T12:00:00.000Z"),
    isKnownDevice: false,
    riskScore: 35,
    reasons: ["New device"],
  };

  it("uses a warning subject for allowed logins", () => {
    const { subject } = formatSecurityAlertEmail("Ada", context, false);
    expect(subject).toContain("New Login Detected");
  });

  it("uses a lock subject for blocked logins", () => {
    const { subject } = formatSecurityAlertEmail("Ada", context, true);
    expect(subject).toContain("Suspicious Login Blocked");
  });

  it("includes the user, location, IP and reasons", () => {
    const { html } = formatSecurityAlertEmail("Ada", context, false);

    expect(html).toContain("Hi Ada");
    expect(html).toContain("Lagos, Nigeria");
    expect(html).toContain("102.89.0.1");
    expect(html).toContain("New device");
    expect(html).toContain("35/100");
  });

  it("omits the flags block when there are no reasons", () => {
    const { html } = formatSecurityAlertEmail("Ada", { ...context, reasons: [] }, false);
    expect(html).not.toContain("Flags:");
  });

  it("adds the blocked notice only when blocked", () => {
    expect(formatSecurityAlertEmail("Ada", context, true).html).toContain("login was blocked");
    expect(formatSecurityAlertEmail("Ada", context, false).html).not.toContain("login was blocked");
  });
});

describe("generateSessionId", () => {
  it("returns 32 random bytes as 64 hex characters", () => {
    const id = generateSessionId();

    expect(id).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is unique per call", () => {
    expect(generateSessionId()).not.toBe(generateSessionId());
  });
});
