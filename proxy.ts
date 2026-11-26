// proxy.ts
// ─────────────────────────────────────────────────────────────────────────────
// Session validation + subdomain routing for Next.js 16.
// ─────────────────────────────────────────────────────────────────────────────

import { NextResponse, type NextRequest } from "next/server";
import type { User } from "@supabase/supabase-js";
import {
  getSupabaseAdmin,
  getUserWithDetails,
  hasSufficientTier,
  type UserDetails,
} from "@/lib/supabase-admin";
import { getKycAccess } from "@/lib/kyc/access";
import { isKycRequiredRoute } from "@/lib/kyc/routes";
import {
  clearAuthCookies,
  setAuthTokenCookies,
} from "@/lib/session-cookies";
import { dedupeRefresh, refreshTokenKey } from "@/lib/refresh-dedupe";

export const TIER_HIERARCHY = [
  "free",
  "starter",
  "sme",
  "enterprise",
  "console",
] as const;

export type SubscriptionTier = (typeof TIER_HIERARCHY)[number];

const ZIDSTORE_HOST =
  process.env.NEXT_PUBLIC_ZIDSTORE_HOST?.toLowerCase() || "store.zidwell.com";

// Hosts that should get the /online-store → subdomain redirect.
// Preview deployments (*.vercel.app) and localhost are NOT in this list,
// so they will serve /online-store in place instead of redirecting.
// Override via PRODUCTION_HOSTS env var (comma-separated), e.g.
//   PRODUCTION_HOSTS=zidwell.com,www.zidwell.com
const PRODUCTION_HOSTS = new Set<string>(
  (process.env.PRODUCTION_HOSTS ?? "zidwell.com,www.zidwell.com")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean),
);

const premiumRoutes: { path: string; requiredTier: SubscriptionTier }[] = [
  // Starter and above
  { path: "/dashboard/bookkeeping", requiredTier: "starter" },
  { path: "/dashboard/vault", requiredTier: "starter" },
  { path: "/dashboard/financial-statements", requiredTier: "starter" },

  // SME and above
  { path: "/dashboard/bank-statements", requiredTier: "sme" },
  { path: "/dashboard/tax-calculator", requiredTier: "sme" },
  { path: "/dashboard/connected-accounts", requiredTier: "sme" },
  { path: "/dashboard/team", requiredTier: "sme" },
  { path: "/dashboard/tax-filing", requiredTier: "sme" },

  // Enterprise and above
  { path: "/dashboard/roles", requiredTier: "enterprise" },
  { path: "/dashboard/approvals", requiredTier: "enterprise" },
  { path: "/dashboard/reports", requiredTier: "enterprise" },
  { path: "/dashboard/contracts", requiredTier: "enterprise" },
  { path: "/dashboard/vat-filing", requiredTier: "enterprise" },
  { path: "/dashboard/paye-filing", requiredTier: "enterprise" },
  { path: "/dashboard/cfo-guidance", requiredTier: "enterprise" },

  // Console (custom)
  { path: "/dashboard/departments", requiredTier: "console" },
  { path: "/dashboard/payroll", requiredTier: "console" },
  { path: "/dashboard/advanced-reporting", requiredTier: "console" },
  { path: "/dashboard/custom-structure", requiredTier: "console" },
  { path: "/dashboard/account-manager", requiredTier: "console" },
];

const storeProtectedRoutes = new Set([
  "/dashboard/services/payment/create",
  "/dashboard/services/payment/create-link",
  "/dashboard/services/payment/edit",
  "/dashboard/services/payment/page",
  "/dashboard/services/payment/store",
  "/dashboard/services/payment/dashboard",
  "/dashboard/services/payment/store/products",
  "/dashboard/services/payment/store/wallet",
  "/dashboard/services/payment/store/transactions",
  "/dashboard/services/payment/store/customers",
  "/dashboard/services/payment/store/analytics",
  "/dashboard/services/payment/store/bookkeeping",
  "/dashboard/services/payment/store/settings",
]);

const allowedAdminRoles = new Set([
  "super_admin",
  "finance_admin",
  "operations_admin",
  "support_admin",
  "legal_admin",
  "blog_admin",
]);

const RESERVED_STORE_SLUGS = new Set<string>(["link"]);

const publicPaths = [
  "/auth/login",
  "/auth/signup",
  "/auth/password-reset",
  "/auth/forgot-password",
  "/auth/blocked",
  "/auth/verify",
  "/auth/verify-success",
  "/auth/callback",
  "/api/auth/verify",
  "/api/auth/resend-verification",
  "/",
  "/pricing",
  "/about",
  "/contact",
  "/privacy",
  "/terms",
  "/blog",
  "/auth/session-timeout",
  // ── ZidStore landing page (public in dev; 308'd to subdomain in prod) ──
  "/online-store",
];

const sortedPremiumRoutes = [...premiumRoutes].sort(
  (a, b) => b.path.length - a.path.length,
);

function getRequiredTier(pathname: string): SubscriptionTier | null {
  for (const { path, requiredTier } of sortedPremiumRoutes) {
    if (pathname === path || pathname.startsWith(path + "/")) {
      return requiredTier;
    }
  }
  return null;
}

function requiresStoreOwnership(pathname: string): boolean {
  for (const route of storeProtectedRoutes) {
    if (pathname === route || pathname.startsWith(route + "/")) return true;
  }
  return false;
}

function isPublicStoreFront(pathname: string): boolean {
  const singleMatch = pathname.match(/^\/store\/([^\/]+)$/);
  if (singleMatch) {
    return !RESERVED_STORE_SLUGS.has(singleMatch[1].toLowerCase());
  }
  const doubleMatch = pathname.match(/^\/store\/([^\/]+)\/([^\/]+)$/);
  if (doubleMatch) {
    const [, storeSlug, productSlug] = doubleMatch;
    if (productSlug.toLowerCase() === "link") return false;
    return !RESERVED_STORE_SLUGS.has(storeSlug.toLowerCase());
  }
  if (/^\/store\/[^\/]+\/link\/[^\/]+$/.test(pathname)) return true;
  return false;
}

function isPublicPaymentPage(pathname: string): boolean {
  return (
    /^\/pay\/[^\/]+$/.test(pathname) ||
    pathname.startsWith("/payment-page/status") ||
    pathname.startsWith("/payment/callback") ||
    pathname.startsWith("/payment-page-success")
  );
}

function isValidSlug(slug: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,100}$/i.test(slug);
}

function areStoreFrontSlugsValid(pathname: string): boolean {
  const parts = pathname.split("/").filter(Boolean);
  if (parts.length < 2) return false;
  return parts.slice(1).every(isValidSlug);
}

function shouldBypassAuth(pathname: string): boolean {
  if (
    /\.(ico|png|jpg|jpeg|svg|css|js|webmanifest|json|xml|webp|avif|woff|woff2|ttf|eot)$/.test(
      pathname,
    )
  ) {
    return true;
  }
  if (publicPaths.some((p) => pathname === p || pathname.startsWith(p + "/"))) {
    return true;
  }
  if (isPublicStoreFront(pathname)) return true;
  if (isPublicPaymentPage(pathname)) return true;
  return false;
}

function redirectToLogin(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const fullUrl = `${pathname}${search}`;
  const loginUrl = new URL("/auth/login", req.url);
  loginUrl.searchParams.set("callbackUrl", encodeURIComponent(fullUrl));
  const res = NextResponse.redirect(loginUrl);
  clearAuthCookies(res);
  return res;
}

// ─── Network error detection ───
function isNetworkError(err: any): boolean {
  if (!err) return false;

  const name = err?.name || "";
  const msg = (err?.message || "").toLowerCase();

  if (name === "AuthRetryableFetchError") return true;
  if (name === "AuthUnknownError" && msg.includes("fetch")) return true;
  if (name === "TypeError" && msg.includes("fetch")) return true;
  if (name === "AbortError") return true;

  const networkSignals = [
    "fetch failed",
    "econnrefused",
    "econnreset",
    "enotfound",
    "etimedout",
    "eai_again",
    "und_err",
    "network",
    "socket hang up",
    "connection timeout",
    "connect timeout",
    "getaddrinfo",
  ];

  return networkSignals.some((s) => msg.includes(s));
}

type ValidationResult =
  | {
      status: "valid";
      user: User;
      newTokens?: { access: string; refresh: string };
    }
  | { status: "invalid" }
  | { status: "unavailable" };

async function validateOrRefresh(
  accessToken: string | undefined,
  refreshToken: string | undefined,
): Promise<ValidationResult> {
  const supabase = getSupabaseAdmin();

  let sawNetworkError = false;

  if (accessToken) {
    try {
      const {
        data: { user },
        error,
      } = await supabase.auth.getUser(accessToken);

      if (!error && user) {
        return { status: "valid", user };
      }

      if (error && isNetworkError(error)) {
        sawNetworkError = true;
      }
    } catch (err: any) {
      if (isNetworkError(err)) {
        sawNetworkError = true;
      }
    }
  }

  if (sawNetworkError) {
    return { status: "unavailable" };
  }

  if (refreshToken) {
    type RefreshOutcome =
      | {
          ok: true;
          user: User;
          newTokens: { access: string; refresh: string };
        }
      | { ok: false; error: any };

    // Multiple protected requests can arrive together with the same expired
    // access cookie. Refresh once so a rotated refresh token is not consumed
    // by a racing request.
    const outcome = await dedupeRefresh(
      refreshTokenKey(refreshToken),
      async (): Promise<RefreshOutcome> => {
        try {
          const { data, error } = await supabase.auth.refreshSession({
            refresh_token: refreshToken,
          });

          if (error || !data.session || !data.user) {
            return { ok: false, error };
          }

          return {
            ok: true,
            user: data.user,
            newTokens: {
              access: data.session.access_token,
              refresh: data.session.refresh_token!,
            },
          };
        } catch (err) {
          return { ok: false, error: err };
        }
      },
    );

    if (outcome.ok) {
      return { status: "valid", user: outcome.user, newTokens: outcome.newTokens };
    }

    const refreshError = "error" in outcome ? outcome.error : undefined;
    if (refreshError && isNetworkError(refreshError)) {
      return { status: "unavailable" };
    }
  }

  return { status: "invalid" };
}

export async function proxy(req: NextRequest) {
  const currentPath = req.nextUrl.pathname;
  const hostname = req.headers.get("host")?.split(":")[0]?.toLowerCase();

  // ─────────────────────────────────────────────────────────────────────
  // Subdomain: store.zidwell.com
  //   - "/"                          → rewrite to /online-store (URL stays "/")
  //   - "/online-store"              → 308 to "/" (canonicalize)
  //   - anything else (assets, API)  → pass through
  // ─────────────────────────────────────────────────────────────────────
  if (hostname === ZIDSTORE_HOST) {
    if (
      currentPath.startsWith("/_next") ||
      currentPath.startsWith("/api") ||
      /\.(ico|png|jpg|jpeg|svg|css|js|webmanifest|json|xml|webp|avif|woff|woff2|ttf|eot)$/.test(
        currentPath,
      )
    ) {
      return NextResponse.next();
    }

    if (currentPath === "/online-store" || currentPath === "/online-store/") {
      return NextResponse.redirect(new URL("/", req.url), 308);
    }

    if (currentPath === "/") {
      const url = req.nextUrl.clone();
      url.pathname = "/online-store";
      return NextResponse.rewrite(url);
    }

    return NextResponse.next();
  }

  // ─────────────────────────────────────────────────────────────────────
  // Main domain: zidwell.com
  //   - "/online-store" on PRODUCTION hosts → 308 to https://store.zidwell.com/
  //   - "/online-store" on preview/dev      → serve normally (publicPaths)
  //
  // The redirect is gated on the request hostname (not NODE_ENV/VERCEL_ENV),
  // so Vercel preview deployments (*.vercel.app) and localhost serve the page
  // in place instead of being bounced to the production subdomain.
  // ─────────────────────────────────────────────────────────────────────
  const isProductionHost = hostname ? PRODUCTION_HOSTS.has(hostname) : false;

  if (
    isProductionHost &&
    (currentPath === "/online-store" || currentPath.startsWith("/online-store/"))
  ) {
    const suffix = currentPath.replace(/^\/online-store/, "");
    const target = new URL(suffix || "/", `https://${ZIDSTORE_HOST}`);
    target.search = req.nextUrl.search;
    return NextResponse.redirect(target, 308);
  }

  // ── Public storefront slug validation ──
  if (isPublicStoreFront(currentPath)) {
    if (!areStoreFrontSlugsValid(currentPath)) {
      return NextResponse.redirect(new URL("/", req.url));
    }
    return NextResponse.next();
  }

  // ── Public routes (login, signup, /online-store in dev, etc.) ──
  if (shouldBypassAuth(currentPath)) {
    return NextResponse.next();
  }

  if (currentPath === "/app") {
    return NextResponse.redirect(new URL("/", req.url));
  }

  // ── Auth ──
  const accessToken = req.cookies.get("sb-access-token")?.value;
  const refreshToken = req.cookies.get("sb-refresh-token")?.value;

  if (!accessToken && !refreshToken) {
    return redirectToLogin(req);
  }

  const validation = await validateOrRefresh(accessToken, refreshToken);

  if (validation.status === "unavailable") {
    console.warn(
      "⚠️ Supabase unreachable — allowing request through without auth refresh",
    );
    return NextResponse.next();
  }

  if (validation.status === "invalid") {
    return redirectToLogin(req);
  }

  const { user } = validation;

  // A refresh rotates the refresh token. If we don't attach the new pair to
  // every possible response — including redirects — the next request presents
  // an already-used token and looks logged out.
  const withRefreshedCookies = <T extends NextResponse>(res: T): T => {
    if (validation.newTokens) {
      setAuthTokenCookies(res, {
        accessToken: validation.newTokens.access,
        refreshToken: validation.newTokens.refresh,
      });
    }
    return res;
  };

  let userDetails: UserDetails | null = null;
  try {
    userDetails = await getUserWithDetails(user.id);
  } catch (err: any) {
    console.error("❌ proxy: getUserWithDetails failed:", err);
    if (isNetworkError(err)) {
      return withRefreshedCookies(NextResponse.next());
    }
    return redirectToLogin(req);
  }

  if (!userDetails) {
    console.warn("⚠️ Could not load user details — allowing request through");
    return withRefreshedCookies(NextResponse.next());
  }

  if (userDetails.is_blocked) {
    const res = NextResponse.redirect(new URL("/auth/blocked", req.url));
    clearAuthCookies(res);
    return res;
  }

  const buildResponse = () => withRefreshedCookies(NextResponse.next());

  // ── Store ownership check ──
  if (requiresStoreOwnership(currentPath)) {
    try {
      const supabase = getSupabaseAdmin();
      const { data: store, error: storeError } = await supabase
        .from("online_stores")
        .select("id, is_active, activation_paid")
        .eq("owner_id", user.id)
        .maybeSingle();

      if (storeError && isNetworkError(storeError)) {
        return buildResponse();
      }

      if (!store) {
        const res = NextResponse.redirect(
          new URL("/dashboard/services/payment", req.url),
        );
        res.cookies.set(
          "store_required",
          "You need to create a store to access this page",
          { httpOnly: true, maxAge: 5, path: "/", sameSite: "lax" },
        );
        return withRefreshedCookies(res);
      }

      if (store.is_active !== true || store.activation_paid !== true) {
        const res = NextResponse.redirect(
          new URL("/dashboard/services/payment", req.url),
        );
        res.cookies.set(
          "store_required_message",
          "Please activate your store",
          { httpOnly: false, maxAge: 5, path: "/", sameSite: "lax" },
        );
        return withRefreshedCookies(res);
      }
    } catch (err: any) {
      console.error("❌ proxy: store check failed:", err);
      if (isNetworkError(err)) {
        return buildResponse();
      }
      const res = NextResponse.redirect(
        new URL("/dashboard/services/payment", req.url),
      );
      res.cookies.set(
        "store_required",
        "You need to create a store to access this page",
        { httpOnly: true, maxAge: 5, path: "/", sameSite: "lax" },
      );
      return withRefreshedCookies(res);
    }
  }

  // ── KYC verification check ──
  // Legacy bvn_verification is not enough: existing users must finish the new
  // profile + identity re-verification flow before verified-only pages open.
  if (isKycRequiredRoute(currentPath)) {
    const access = await getKycAccess(user.id);
    if (!access.verified) {
      // Preserve the full destination (path + query) so a direct URL returns
      // the user exactly where they were trying to go after verifying.
      const originalPath = `${currentPath}${req.nextUrl.search}`;
      const verificationUrl = new URL("/verification", req.url);
      verificationUrl.searchParams.set("redirect", originalPath);
      const res = NextResponse.redirect(verificationUrl);
      res.cookies.set("verification_message", access.message, {
        httpOnly: true,
        maxAge: 5,
        path: "/",
        sameSite: "lax",
      });
      return withRefreshedCookies(res);
    }
  }

  // ── Tier check ──
  const requiredTier = getRequiredTier(currentPath);
  if (requiredTier && !hasSufficientTier(userDetails, requiredTier)) {
    const res = NextResponse.redirect(
      new URL(
        `/pricing?upgrade=${requiredTier}&redirect=${encodeURIComponent(
          currentPath,
        )}`,
        req.url,
      ),
    );
    res.cookies.set(
      "subscription_message",
      `This feature requires the ${requiredTier} plan`,
      { httpOnly: true, maxAge: 5, path: "/", sameSite: "lax" },
    );
    return withRefreshedCookies(res);
  }

  // ── Admin check ──
  if (
    currentPath.startsWith("/admin") ||
    currentPath.startsWith("/blog/admin")
  ) {
    if (
      !userDetails.admin_role ||
      !allowedAdminRoles.has(userDetails.admin_role)
    ) {
      return withRefreshedCookies(
        NextResponse.redirect(new URL("/dashboard", req.url)),
      );
    }
  }

  return buildResponse();
}

export const config = {
  matcher: [
    "/",
    "/app",
    "/online-store",
    "/dashboard/:path*",
    "/admin/:path*",
    "/blog/admin/:path*",
    "/auth/:path*",
    "/pay/:path*",
    "/payment-page/status",
    "/payment/callback",
    "/payment-page-success",
    /*
     * Also catch arbitrary paths on the ZidStore subdomain so the "/" rewrite
     * works. Middleware's matcher runs before routing, and "/" is already in
     * the list above, so no extra entry is strictly required — but keeping
     * this comment makes it obvious why "/" is not prefixed with a domain.
     */
  ],
};
