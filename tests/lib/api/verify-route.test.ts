// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { auth } = vi.hoisted(() => ({
  auth: {
    isAuthenticatedWithRefresh: vi.fn(),
    createAuthResponse: vi.fn(),
  },
}));

vi.mock("@/lib/auth-check-api", () => auth);

import { NextResponse } from "next/server";
import { verifyRoute } from "@/lib/api/verify-route";

const req = { nextUrl: { pathname: "/api/verify/test" } } as any;

describe("verifyRoute", () => {
  beforeEach(() => {
    auth.isAuthenticatedWithRefresh.mockReset();
    auth.createAuthResponse.mockReset();
    auth.createAuthResponse.mockImplementation((body: any, init: any) =>
      NextResponse.json(body, init),
    );
  });

  it("returns a retryable 503 when Supabase auth is unreachable", async () => {
    auth.isAuthenticatedWithRefresh.mockResolvedValue({ unavailable: true });

    const res = await verifyRoute(async () => NextResponse.json({ ok: true }))(req);
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.code).toBe("UNAVAILABLE");
    expect(body.retryable).toBe(true);
  });

  it("returns 401 when there is no user", async () => {
    auth.isAuthenticatedWithRefresh.mockResolvedValue({ user: null });

    const res = await verifyRoute(async () => NextResponse.json({ ok: true }))(req);
    const body = await res.json();

    expect(res.status).toBe(401);
    expect(body.code).toBe("SESSION_EXPIRED");
  });

  it("passes the authenticated user to the handler", async () => {
    const user = { id: "u1", email: "ada@example.com" };
    auth.isAuthenticatedWithRefresh.mockResolvedValue({ user });

    const handler = vi.fn(async ({ user: u }: any) => NextResponse.json({ id: u.id }));
    const res = await verifyRoute(handler)(req);

    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ user }));
    expect(await res.json()).toEqual({ id: "u1" });
  });

  it("attaches refreshed tokens to the response when present", async () => {
    const newTokens = { access_token: "new" };
    auth.isAuthenticatedWithRefresh.mockResolvedValue({ user: { id: "u1" }, newTokens });

    const res = await verifyRoute(async ({ respond }: any) =>
      respond({ ok: true }, 201),
    )(req);

    expect(auth.createAuthResponse).toHaveBeenCalledWith({ ok: true }, { status: 201, newTokens });
    expect(res.status).toBe(201);
  });

  it("turns an unexpected throw into a clean retryable 500", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    auth.isAuthenticatedWithRefresh.mockResolvedValue({ user: { id: "u1" } });

    const res = await verifyRoute(async () => {
      throw new Error("boom");
    })(req);
    const body = await res.json();

    expect(res.status).toBe(500);
    expect(body.code).toBe("UNEXPECTED_ERROR");
    expect(body.retryable).toBe(true);
  });
});
