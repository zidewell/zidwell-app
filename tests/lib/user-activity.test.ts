import { describe, expect, it } from "vitest";
import { isRecentlyActive, latestActivityMs } from "@/lib/user-activity";

const cutoff = Date.parse("2026-11-01T00:00:00.000Z");

describe("user activity helpers", () => {
  it("uses the newer of login and logout", () => {
    const user = {
      last_login: "2026-10-10T00:00:00.000Z",
      last_logout: "2026-11-15T00:00:00.000Z",
    };

    expect(latestActivityMs(user)).toBe(Date.parse(user.last_logout));
    expect(isRecentlyActive(user, cutoff)).toBe(true);
  });

  it("treats missing activity as inactive", () => {
    expect(isRecentlyActive({ last_login: null, last_logout: null }, cutoff)).toBe(
      false,
    );
  });

  it("handles invalid timestamps safely", () => {
    expect(
      isRecentlyActive(
        { last_login: "not-a-date", last_logout: "2026-11-20T00:00:00.000Z" },
        cutoff,
      ),
    ).toBe(true);
  });
});
