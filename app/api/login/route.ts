// app/api/login/route.ts
// Fixes vs. the old file:
//  - password check uses a FRESH, non-persisting anon client per request
//    (the shared "@/app/supabase/supabase" singleton stored sessions across users on warm instances)
//  - every database call uses the service-role client
//  - no account enumeration: one generic message; listUsers(perPage:1000) removed
//  - email-verified check happens AFTER a correct password
//  - DB-backed rate limits (the in-memory Map did not work across serverless instances)
//  - tokens are no longer returned in the JSON body (httpOnly cookies are the only copy)
//  - login_history / trusted_devices writes are awaited (fire-and-forget is killed on serverless)
//  - geo lookup only after the password is correct
import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createClient } from "@supabase/supabase-js";
import { getUserWithDetails, invalidateUserCache } from "@/lib/supabase-admin";
import { getKycAccess } from "@/lib/kyc/access";
import {
  getClientIp,
  getGeoLocation,
  analyzeLoginRisk,
  generateSessionId,
  type DeviceInfo,
} from "@/lib/security";
import { SESSION_TIMEOUT_MS } from "@/lib/session-config";
import {
  checkAndIncrement,
  resetLimit,
  LOGIN_IP_LIMIT,
  LOGIN_EMAIL_LIMIT,
} from "@/lib/kyc/rate-limit-verify";

const supabaseAdmin = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

// fresh client per request, never persists a session
const authClient = () =>
  createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );

function isNetworkError(err: any): boolean {
  if (!err) return false;
  const name = err?.name || "";
  const msg = (err?.message || "").toLowerCase();
  if (name === "AuthRetryableFetchError" || name === "AbortError") return true;
  if (name === "AuthUnknownError" && msg.includes("fetch")) return true;
  if (name === "TypeError" && msg.includes("fetch")) return true;
  return [
    "fetch failed", "econnrefused", "econnreset", "enotfound", "etimedout",
    "eai_again", "und_err", "network", "socket hang up", "connection timeout",
    "connect timeout", "getaddrinfo",
  ].some((s) => msg.includes(s));
}

function buildFallbackFingerprint(parts: string[]): string {
  const str = parts.join("::");
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash = hash & hash;
  }
  return `fb_${Math.abs(hash).toString(16)}`;
}

const GENERIC_LOGIN_ERROR = "Invalid email or password.";
const UNREACHABLE = {
  error: "Authentication service is temporarily unreachable. Please try again in a moment.",
  retryable: true,
};

export async function POST(request: NextRequest) {
  const startTime = Date.now();

  try {
    const body = await request.json().catch(() => ({}));
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    const deviceInfo = body.deviceInfo as DeviceInfo | undefined;

    if (!email || !password) {
      return NextResponse.json({ error: "Email and password are required" }, { status: 400 });
    }

    // ─── RATE LIMIT (database-backed) ───
    const ip = getClientIp(request);
    const [ipLimit, emailLimit] = await Promise.all([
      checkAndIncrement(ip, "login_ip", LOGIN_IP_LIMIT),
      checkAndIncrement(email, "login_email", LOGIN_EMAIL_LIMIT),
    ]);
    if (!ipLimit.allowed || !emailLimit.allowed) {
      const retryAfter = Math.max(ipLimit.retryAfterSeconds ?? 0, emailLimit.retryAfterSeconds ?? 0) || 900;
      return NextResponse.json(
        { error: "Too many login attempts. Please try again later.", retryAfter },
        { status: 429 },
      );
    }

    const device: DeviceInfo = deviceInfo || {
      userAgent: request.headers.get("user-agent") || "unknown",
      platform: "unknown",
      language: "unknown",
      timezone: "unknown",
    };
    if (!device.fingerprint) {
      device.fingerprint = buildFallbackFingerprint([
        device.userAgent || "unknown",
        device.platform || "unknown",
        device.language || "unknown",
        ip,
      ]);
    }

    const logFailure = async (reason: string) => {
      try {
        await supabaseAdmin.from("failed_login_attempts").insert({
          email,
          ip_address: ip,
          device_info: device as any,
          reason,
        });
      } catch (e) {
        console.error("Failed to log failed attempt:", e);
      }
    };

    // ─── AUTHENTICATE ───
    const { data: authData, error: authError } = await authClient().auth.signInWithPassword({
      email,
      password,
    });

    if (authError || !authData?.session) {
      if (isNetworkError(authError)) {
        return NextResponse.json(UNREACHABLE, { status: 503 });
      }

      // Supabase only says this after the password was correct
      if ((authError?.message || "").toLowerCase().includes("email not confirmed")) {
        const { data: row } = await supabaseAdmin
          .from("users")
          .select("email_verification_token, email_verification_token_expires")
          .eq("email", email)
          .maybeSingle();
        const exp = row?.email_verification_token_expires
          ? new Date(row.email_verification_token_expires).getTime()
          : 0;
        return NextResponse.json(
          {
            error: "Please verify your email before logging in.",
            requiresVerification: true,
            email,
            hasPendingToken: !!row?.email_verification_token && exp > Date.now(),
            resendAvailable: true,
          },
          { status: 403 },
        );
      }

      await logFailure(authError?.message || "Invalid credentials");
      return NextResponse.json({ error: GENERIC_LOGIN_ERROR }, { status: 401 });
    }

    const { access_token, refresh_token } = authData.session;
    const userId = authData.user.id;

    // ─── EMAIL VERIFIED? (with self-heal when Supabase already confirmed it) ───
    const { data: existingUser } = await supabaseAdmin
      .from("users")
      .select("id, email_verified, email_verification_token, email_verification_token_expires")
      .eq("id", userId)
      .maybeSingle();

    if (existingUser && !existingUser.email_verified) {
      if (authData.user.email_confirmed_at) {
        await supabaseAdmin
          .from("users")
          .update({
            email_verified: true,
            email_verification_token: null,
            email_verification_token_expires: null,
          })
          .eq("id", userId);
      } else {
        const exp = existingUser.email_verification_token_expires
          ? new Date(existingUser.email_verification_token_expires).getTime()
          : 0;
        return NextResponse.json(
          {
            error: "Please verify your email before logging in.",
            requiresVerification: true,
            email,
            hasPendingToken: !!existingUser.email_verification_token && exp > Date.now(),
            resendAvailable: true,
          },
          { status: 403 },
        );
      }
    }

    // ─── PROFILE + BLOCK CHECK ───
    invalidateUserCache(userId);
    const userProfile = await getUserWithDetails(userId, { bypassCache: true });
    if (!userProfile) {
      return NextResponse.json({ error: "Account not found. Please sign up first." }, { status: 404 });
    }

    const kycAccess = await getKycAccess(userId);
    if (userProfile.is_blocked) {
      return NextResponse.json(
        {
          error: "Your account has been blocked. Please contact support for assistance.",
          blocked: true,
          blockedReason: userProfile.block_reason,
          blockedAt: userProfile.blocked_at,
        },
        { status: 403 },
      );
    }

    // ─── GEO + RISK + SESSION + BUSINESS + STORE ───
    const location = await getGeoLocation(ip);
    const timestamp = new Date();
    const sessionToken = generateSessionId();
    const sessionExpiresAt = new Date(Date.now() + SESSION_TIMEOUT_MS);

    const [riskRes, sessionRes, businessRes, storeRes] = await Promise.allSettled([
      analyzeLoginRisk(supabaseAdmin, userId, { ip, location, device, timestamp }),
      supabaseAdmin
        .from("users")
        .update({
          current_session_id: sessionToken,
          current_session_ip: ip,
          current_session_device: `${device.platform} | ${device.userAgent?.slice(0, 60)}`,
          current_session_expires_at: sessionExpiresAt.toISOString(),
          last_login: timestamp.toISOString(),
        })
        .eq("id", userId),
      supabaseAdmin.from("businesses").select("business_name").eq("user_id", userId).maybeSingle(),
      supabaseAdmin
        .from("online_stores")
        .select(
          "id, name, slug, description, keywords, cac_number, logo_url, cover_url, country, state, city, street_address, location_enabled, is_active, activation_paid, activated_at, activation_reference, wallet_balance, total_revenue, total_orders, total_views, created_at, updated_at",
        )
        .eq("owner_id", userId)
        .maybeSingle(),
    ]);

    // A session we couldn't record would be rejected by validate-session moments later
    if (sessionRes.status === "rejected" || sessionRes.value.error) {
      console.error(
        "Failed to record session:",
        sessionRes.status === "rejected" ? sessionRes.reason : sessionRes.value.error?.message,
      );
      return NextResponse.json(UNREACHABLE, { status: 503 });
    }

    let securityContext =
      riskRes.status === "fulfilled"
        ? riskRes.value
        : { riskScore: 0, reasons: [] as string[], isKnownDevice: true };

    const isDevLocalhost =
      process.env.NODE_ENV === "development" &&
      (ip === "127.0.0.1" || ip === "::1" || ip === "unknown");
    if (isDevLocalhost) {
      securityContext = { ...securityContext, riskScore: 0, reasons: [], isKnownDevice: true };
    }
    const isSuspicious = securityContext.riskScore > 30;

    const businessData = businessRes.status === "fulfilled" ? businessRes.value.data : null;
    const displayName = businessData?.business_name || userProfile.full_name;

    let storeData: any = null;
    if (storeRes.status === "fulfilled" && storeRes.value.data) {
      const s: any = storeRes.value.data;
      storeData = {
        id: s.id,
        owner_id: userId,
        name: s.name,
        slug: s.slug,
        description: s.description || "",
        keywords: s.keywords || [],
        cac_number: s.cac_number,
        logo_url: s.logo_url,
        cover_url: s.cover_url,
        country: s.country || "Nigeria",
        state: s.state || "",
        city: s.city || "",
        street_address: s.street_address || "",
        location_enabled: s.location_enabled !== false,
        is_active: s.is_active || false,
        activation_paid: s.activation_paid || false,
        activated_at: s.activated_at,
        activation_reference: s.activation_reference,
        wallet_balance: s.wallet_balance || 0,
        total_revenue: s.total_revenue || 0,
        total_orders: s.total_orders || 0,
        total_views: s.total_views || 0,
        created_at: s.created_at,
        updated_at: s.updated_at,
      };
    }

    // ─── COOKIES ───
    const secure = process.env.NODE_ENV === "production";
    const cookieStore = await cookies();
    const base = { secure, sameSite: "lax" as const, path: "/" };
    cookieStore.set("sb-access-token", access_token, { ...base, httpOnly: true, maxAge: 60 * 60 * 24 * 7 });
    cookieStore.set("sb-refresh-token", refresh_token, { ...base, httpOnly: true, maxAge: 60 * 60 * 24 * 30 });
    cookieStore.set("sb-client-session", "true", { ...base, httpOnly: false, maxAge: 60 * 60 * 24 * 7 });
    cookieStore.set("sb-login-time", Date.now().toString(), { ...base, httpOnly: false, maxAge: 60 * 60 });
    cookieStore.set("sb-session-risk", String(securityContext.riskScore), { ...base, httpOnly: true, maxAge: 60 * 60 * 24 });
    cookieStore.set("sb-session-id", sessionToken, { ...base, httpOnly: true, maxAge: 60 * 60 * 24 * 7 });

    // ─── AUDIT WRITES (awaited; non-fatal) ───
    await Promise.allSettled([
      supabaseAdmin.from("login_history").insert({
        user_id: userId,
        ip_address: ip,
        country: location.country,
        city: location.city,
        region: location.region,
        latitude: location.latitude,
        longitude: location.longitude,
        timezone: location.timezone,
        user_agent: device.userAgent,
        device_fingerprint: device.fingerprint,
        platform: device.platform,
        screen_resolution: device.screenResolution,
        is_suspicious: isSuspicious,
        suspicious_reasons: securityContext.reasons,
        is_successful: true,
        session_id: access_token.slice(-16),
        session_token: sessionToken,
      }),
      supabaseAdmin.from("trusted_devices").upsert(
        {
          user_id: userId,
          device_fingerprint: device.fingerprint!,
          device_name: `${device.platform || "Unknown"} - ${(device.userAgent || "Browser").slice(0, 100)}`,
          last_location: `${location.city}, ${location.country}`,
          last_ip: ip,
          last_used: new Date().toISOString(),
          is_trusted: !isSuspicious,
        },
        { onConflict: "user_id,device_fingerprint" },
      ),
      resetLimit(email, "login_email"),
    ]);

    // ─── RESPONSE ───
    const profile = {
      id: userProfile.id,
      fullName: displayName,
      email: userProfile.email,
      phone: userProfile.phone,
      currentLoginSession: sessionToken,
      zidcoinBalance: userProfile.zidcoin_balance,
      walletBalance: userProfile.wallet_balance,
      bvnVerification: userProfile.bvn_verification,
      isBvnVerified: userProfile.bvn_verification === "verified",
      role: userProfile.admin_role,
      referralCode: userProfile.referral_code,
      state: userProfile.state,
      city: userProfile.city,
      address: userProfile.address,
      dateOfBirth: userProfile.date_of_birth,
      profilePicture: userProfile.profile_picture,
      subscriptionTier: userProfile.subscription_tier,
      subscriptionExpiresAt: userProfile.subscription_expires_at,
      isBlocked: userProfile.is_blocked,
      pinSet: userProfile.pin_set,

      identityVerified: userProfile.identity_verified ?? false,
      verificationCompleted: userProfile.verification_completed ?? false,
      bank78Verified: userProfile.bank78_verified ?? false,
      is_business_registered: userProfile.is_business_registered ?? false,
      purpose: userProfile.purpose,

      kycVerified: kycAccess.verified,
      kycComplete: kycAccess.complete,
      kycNextStep: kycAccess.next,
      kycCohort: userProfile.kyc_cohort ?? null,
      reverificationRequired:
        !kycAccess.verified && userProfile.kyc_cohort === "existing",

      bankName: userProfile.bank_name,
      bankAccountName: userProfile.bank_account_name,
      bankAccountNumber: userProfile.bank_account_number,

      activationPaid: userProfile.activation_paid ?? false,
      activatedAt: userProfile.activated_at,
      activationReference: userProfile.activation_reference,

      store: storeData,
      hasStore: storeData !== null,
      storeIsActive: storeData?.is_active === true && storeData?.activation_paid === true,
      storePendingActivation:
        storeData !== null && (storeData.is_active === false || storeData.activation_paid === false),
    };

    console.log(`Login completed in ${Date.now() - startTime}ms for ${email}`);

    return NextResponse.json({
      profile,
      isVerified: profile.kycVerified,
      sessionEstablished: true,
      security: {
        riskScore: securityContext.riskScore,
        isSuspicious,
        isKnownDevice: securityContext.isKnownDevice,
        location: { city: location.city, country: location.country },
        newDevice: !securityContext.isKnownDevice,
      },
    });
  } catch (err: any) {
    console.error("Secure Login API Error:", err?.message);
    if (isNetworkError(err)) return NextResponse.json(UNREACHABLE, { status: 503 });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}