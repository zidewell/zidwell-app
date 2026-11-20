// lib/api/require-kyc.ts
// Route-handler guard for money/action APIs. Proxy protects pages; this
// protects the underlying action even when called directly.
import { NextRequest, NextResponse } from "next/server";
import { isAuthenticatedWithRefresh } from "@/lib/auth-check-api";
import {
  getKycAccess,
  kycAccessErrorBody,
  type KycAccessResult,
} from "@/lib/kyc/access";
import type { AuthenticatedUser } from "@/lib/auth-check-api";

type RequireKycResult =
  | {
      error: NextResponse;
      user?: undefined;
      access?: undefined;
      newTokens?: undefined;
    }
  | {
      error?: undefined;
      user: AuthenticatedUser;
      access: KycAccessResult;
      newTokens?: { accessToken: string; refreshToken: string };
    };

export async function requireVerifiedKyc(
  req: NextRequest,
  userId?: string | null,
): Promise<RequireKycResult> {
  const { user, newTokens } = await isAuthenticatedWithRefresh(req);

  if (!user) {
    return {
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  if (userId && userId !== user.id) {
    return {
      error: NextResponse.json({ error: "Unauthorized" }, { status: 403 }),
    };
  }

  const access = await getKycAccess(user.id);
  if (!access.verified) {
    return {
      error: NextResponse.json(kycAccessErrorBody(access), { status: 403 }),
    };
  }

  return { user, access, newTokens };
}
