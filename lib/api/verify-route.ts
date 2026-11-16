// lib/api/verify-route.ts
// One wrapper for every /api/verify/* route:
//  - 503 (retryable) instead of 401 when Supabase auth is unreachable (no surprise logouts)
//  - refreshed auth cookies are attached to EVERY response, including errors
//  - any unexpected throw becomes a clean JSON 500
import { NextRequest, NextResponse } from "next/server";
import {
  isAuthenticatedWithRefresh,
  createAuthResponse,
  type AuthenticatedUser,
} from "@/lib/auth-check-api";

export type VerifyCtx = {
  user: AuthenticatedUser;
  req: NextRequest;
  respond: (body: any, status?: number) => NextResponse;
};

export function verifyRoute(handler: (ctx: VerifyCtx) => Promise<NextResponse>) {
  return async (req: NextRequest): Promise<NextResponse> => {
    const { user, newTokens, unavailable } = await isAuthenticatedWithRefresh(req);

    if (unavailable) {
      return NextResponse.json(
        {
          error: "We can't reach our servers right now. Please try again.",
          code: "UNAVAILABLE",
          retryable: true,
        },
        { status: 503 },
      );
    }
    if (!user) {
      return NextResponse.json(
        { error: "Your session has expired. Please log in again.", code: "SESSION_EXPIRED" },
        { status: 401 },
      );
    }

    const respond = (body: any, status = 200) =>
      newTokens
        ? createAuthResponse(body, { status, newTokens })
        : NextResponse.json(body, { status });

    try {
      return await handler({ user, req, respond });
    } catch (err: any) {
      console.error(`[verify] ${req.nextUrl.pathname}`, err?.message);
      return respond(
        {
          error: "Something went wrong. Please try again.",
          code: "UNEXPECTED_ERROR",
          retryable: true,
        },
        500,
      );
    }
  };
}
