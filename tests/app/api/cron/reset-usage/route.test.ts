// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fromMock } = vi.hoisted(() => ({ fromMock: vi.fn() }));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ from: fromMock }),
}));

import { GET, POST } from "@/app/api/cron/reset-usage/route";

const SECRET = "test-cron-secret";

const req = (authorization?: string) =>
  new Request("http://localhost/api/cron/reset-usage", {
    headers: authorization ? { authorization } : {},
  });

/**
 * users.update().eq().select() and user_trials.update().eq().lt().select()
 * resolve to the configured result per table.
 */
function mockTables(results: Record<string, { data: any; error: any }>) {
  fromMock.mockImplementation((table: string) => {
    const builder: any = {
      update: () => builder,
      eq: () => builder,
      lt: () => builder,
      select: async () => results[table] ?? { data: null, error: null },
    };
    return builder;
  });
}

const json = async (res: Response) => ({ status: res.status, body: await res.json() });

describe("GET /api/cron/reset-usage", () => {
  beforeEach(() => {
    fromMock.mockReset();
    process.env.CRON_SECRET = SECRET;
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    delete process.env.CRON_SECRET;
    vi.restoreAllMocks();
  });

  it("rejects a missing bearer token", async () => {
    const res = await json(await GET(req()));

    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Unauthorized");
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("rejects a wrong bearer token", async () => {
    const res = await json(await GET(req("Bearer wrong")));

    expect(res.status).toBe(401);
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("refuses to run when CRON_SECRET is not configured", async () => {
    delete process.env.CRON_SECRET;

    const res = await json(await GET(req("Bearer anything")));

    expect(res.status).toBe(401);
  });

  it("resets usage and expires finished trials", async () => {
    mockTables({
      users: { data: [{ id: "u1" }, { id: "u2" }], error: null },
      user_trials: { data: [{ id: "t1" }], error: null },
    });

    const res = await json(await GET(req(`Bearer ${SECRET}`)));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      message: "Monthly usage reset successfully",
      usersReset: 2,
      trialsExpired: 1,
    });
    expect(fromMock).toHaveBeenCalledWith("users");
    expect(fromMock).toHaveBeenCalledWith("user_trials");
  });

  it("reports zero counts when nothing matched", async () => {
    mockTables({
      users: { data: [], error: null },
      user_trials: { data: null, error: null },
    });

    const res = await json(await GET(req(`Bearer ${SECRET}`)));

    expect(res.body.usersReset).toBe(0);
    expect(res.body.trialsExpired).toBe(0);
  });

  it("fails with 500 when the usage reset errors", async () => {
    mockTables({
      users: { data: null, error: { message: "db down" } },
      user_trials: { data: null, error: null },
    });

    const res = await json(await GET(req(`Bearer ${SECRET}`)));

    expect(res.status).toBe(500);
    expect(res.body.error).toBe("db down");
  });

  it("still succeeds when only the trial expiry fails", async () => {
    mockTables({
      users: { data: [{ id: "u1" }], error: null },
      user_trials: { data: null, error: { message: "trial table missing" } },
    });

    const res = await json(await GET(req(`Bearer ${SECRET}`)));

    expect(res.status).toBe(200);
    expect(res.body.usersReset).toBe(1);
    expect(res.body.trialsExpired).toBe(0);
  });

  it("supports POST as an alias", async () => {
    mockTables({
      users: { data: [{ id: "u1" }], error: null },
      user_trials: { data: [], error: null },
    });

    const res = await json(await POST(req(`Bearer ${SECRET}`)));

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });
});
