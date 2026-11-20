// lib/kyc/routes.ts
// Shared, client-safe route definitions for KYC-protected pages.
// Used by proxy.ts, the dashboard sidebar, and dashboard feature cards so the
// list cannot drift between client and server.

export const KYC_REQUIRED_ROUTES = [
  "/dashboard/fund-account",
  "/dashboard/fund-account/transfer-page",
  "/dashboard/transactions",
  "/dashboard/services/buy-airtime",
  "/dashboard/services/buy-data",
  "/dashboard/services/buy-power",
  "/dashboard/services/buy-cable-tv",
  "/dashboard/services/create-invoice",
] as const;

export type KycRequiredRoute = (typeof KYC_REQUIRED_ROUTES)[number];

/** Exact route or any nested route under a protected route. */
export function isKycRequiredRoute(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return KYC_REQUIRED_ROUTES.some(
    (route) => pathname === route || pathname.startsWith(`${route}/`),
  );
}

/**
 * Accept only same-origin, root-relative destinations. This prevents an
 * attacker-controlled `redirect` query parameter from becoming an open redirect.
 */
export function getSafeVerificationRedirect(
  value: string | null | undefined,
): string | null {
  if (!value || typeof value !== "string") return null;
  if (!value.startsWith("/") || value.startsWith("//")) return null;

  try {
    const url = new URL(value, "http://localhost");
    if (url.origin !== "http://localhost") return null;
    if (!url.pathname.startsWith("/")) return null;
    return `${url.pathname}${url.search}`;
  } catch {
    return null;
  }
}
