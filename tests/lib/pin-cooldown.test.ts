import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluateCooldown } from "@/lib/pin-cooldown";

const HOUR = 60 * 60 * 1000;
const COOLDOWN_24H = 24 * HOUR;

describe("evaluateCooldown", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("allows a change when the PIN has never been changed", () => {
    expect(evaluateCooldown(null)).toEqual({ allowed: true });
    expect(evaluateCooldown(undefined)).toEqual({ allowed: true });
  });

  it("allows a change when the stored timestamp is invalid", () => {
    expect(evaluateCooldown("not-a-date")).toEqual({ allowed: true });
  });

  it("blocks inside the cooldown window and reports the wait", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));

    const r = evaluateCooldown("2026-06-01T00:00:00.000Z", COOLDOWN_24H);

    expect(r.allowed).toBe(false);
    expect(r.hoursRemaining).toBe(12);
    expect(r.nextAllowedAt?.toISOString()).toBe("2026-06-02T00:00:00.000Z");
    expect(r.message).toContain("once every 24 hours");
    expect(r.message).toContain("12 hours");
  });

  it("allows a change exactly at the end of the window", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-02T00:00:00.000Z"));

    expect(evaluateCooldown("2026-06-01T00:00:00.000Z", COOLDOWN_24H)).toEqual({
      allowed: true,
    });
  });

  it("rounds any remaining time up to at least one hour", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T23:59:30.000Z"));

    const r = evaluateCooldown("2026-06-01T00:00:00.000Z", COOLDOWN_24H);

    expect(r.allowed).toBe(false);
    expect(r.hoursRemaining).toBe(1);
  });

  it("accepts a Date object", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));

    const r = evaluateCooldown(new Date("2026-06-01T06:00:00.000Z"), COOLDOWN_24H);

    expect(r.allowed).toBe(false);
    expect(r.hoursRemaining).toBe(18);
  });

  it("supports a custom cooldown length", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T00:01:00.000Z"));

    expect(evaluateCooldown("2026-06-01T00:00:00.000Z", 30_000).allowed).toBe(true);
    expect(evaluateCooldown("2026-06-01T00:00:30.000Z", 60_000).allowed).toBe(false);
  });

  it("uses singular wording for one hour", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T23:00:30.000Z"));

    const r = evaluateCooldown("2026-06-01T00:00:00.000Z", COOLDOWN_24H);

    expect(r.hoursRemaining).toBe(1);
    expect(r.message).toContain("1 hour.");
  });
});
