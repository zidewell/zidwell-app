// app/api/auth/validate-session/route.ts
// Always returns 200. The client reads `data.valid`.
//
// This endpoint used to validate only the raw access token, so a valid
// 30-day refresh cookie was reported as an expired session as soon as the
// short-lived access token expired. It now uses the same refresh-aware auth
// helper as the API routes and returns any rotated cookies in the response.

import type { NextRequest } from "next/server";
import {
  createAuthResponse,
  isAuthenticatedWithRefresh,
} from "@/lib/auth-check-api";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

export async function GET(req: NextRequest) {
  try {
    const sessionId = req.cookies.get("sb-session-id")?.value;
    const { user, newTokens, unavailable } =
      await isAuthenticatedWithRefresh(req);

    // Never log a user out because Supabase could not be reached. The proxy
    // still protects pages; the next heartbeat will retry.
    if (unavailable) {
      return createAuthResponse({ valid: true, reason: "verification_unavailable" });
    }

    if (!user) {
      return createAuthResponse({ valid: false, reason: "invalid_session" });
    }

    if (!sessionId) {
      return createAuthResponse({ valid: false, reason: "missing_session_id" });
    }

    const supabase = getSupabaseAdmin();
    const { data: userData } = await supabase
      .from("users")
      .select("current_session_id, current_session_expires_at")
      .eq("id", user.id)
      .maybeSingle();

    if (!userData) {
      return createAuthResponse({ valid: false, reason: "user_not_found" }, { newTokens });
    }

    if (userData.current_session_id !== sessionId) {
      return createAuthResponse(
        { valid: false, reason: "session_id_mismatch" },
        { newTokens },
      );
    }

    if (userData.current_session_expires_at) {
      const expiresAt = new Date(userData.current_session_expires_at).getTime();
      if (Date.now() > expiresAt) {
        return createAuthResponse(
          { valid: false, reason: "session_expired_in_db" },
          { newTokens },
        );
      }
    }

    return createAuthResponse({ valid: true }, { newTokens });
  } catch (error) {
    console.error("Session validation error:", error);
    return createAuthResponse({ valid: true, reason: "validation_error" });
  }
}
