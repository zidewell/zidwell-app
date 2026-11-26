// lib/session-cookies.ts
// Single source of truth for Zidwell auth cookie names, attributes and cleanup.
//
// All auth cookies are host-only. Older releases wrote some cookies with
// `domain=.zidwell.com`, which meant the same cookie name could exist twice
// (host-only + domain-scoped). That is a common cause of "login succeeded but
// the dashboard bounced back to login": a route read a stale domain cookie.
// Every writer below clears that legacy domain copy before setting the fresh
// host-only value.

import type { NextResponse } from "next/server";

export const ACCESS_TOKEN_MAX_AGE = 60 * 60 * 24 * 7; // 7 days
export const REFRESH_TOKEN_MAX_AGE = 60 * 60 * 24 * 30; // 30 days
export const SESSION_ID_MAX_AGE = ACCESS_TOKEN_MAX_AGE;

const LEGACY_COOKIE_DOMAIN = ".zidwell.com";

export const AUTH_COOKIE_NAMES = [
  "sb-access-token",
  "sb-refresh-token",
  "sb-client-session",
  "sb-login-time",
  "sb-user-data",
  "verified",
  "sb-session-risk",
  "sb-session-id",
  "payment_processed",
] as const;

const HTTP_ONLY_COOKIES = new Set<string>([
  "sb-access-token",
  "sb-refresh-token",
  "sb-session-risk",
  "sb-session-id",
]);

function isProduction() {
  return process.env.NODE_ENV === "production";
}

function baseOptions(httpOnly: boolean) {
  return {
    httpOnly,
    secure: isProduction(),
    sameSite: "lax" as const,
    path: "/",
  };
}

function clearLegacyDomainCookie(
  response: NextResponse,
  name: string,
  httpOnly: boolean,
) {
  if (!isProduction()) return;
  response.cookies.set(name, "", {
    ...baseOptions(httpOnly),
    domain: LEGACY_COOKIE_DOMAIN,
    maxAge: 0,
    expires: new Date(0),
  });
}

function setHostOnlyCookie(
  response: NextResponse,
  name: string,
  value: string,
  options: { httpOnly: boolean; maxAge: number },
) {
  clearLegacyDomainCookie(response, name, options.httpOnly);
  response.cookies.set(name, value, {
    ...baseOptions(options.httpOnly),
    maxAge: options.maxAge,
  });
}

export function setAuthTokenCookies(
  response: NextResponse,
  tokens: { accessToken: string; refreshToken: string },
) {
  setHostOnlyCookie(response, "sb-access-token", tokens.accessToken, {
    httpOnly: true,
    maxAge: ACCESS_TOKEN_MAX_AGE,
  });
  setHostOnlyCookie(response, "sb-refresh-token", tokens.refreshToken, {
    httpOnly: true,
    maxAge: REFRESH_TOKEN_MAX_AGE,
  });
  setHostOnlyCookie(response, "sb-client-session", "true", {
    httpOnly: false,
    maxAge: ACCESS_TOKEN_MAX_AGE,
  });
}

export function setSessionCookies(
  response: NextResponse,
  session: {
    accessToken: string;
    refreshToken: string;
    loginTime?: number;
    sessionId: string;
    riskScore?: number;
  },
) {
  setAuthTokenCookies(response, session);

  setHostOnlyCookie(
    response,
    "sb-login-time",
    String(session.loginTime ?? Date.now()),
    { httpOnly: false, maxAge: 60 * 60 },
  );
  setHostOnlyCookie(response, "sb-session-id", session.sessionId, {
    httpOnly: true,
    maxAge: SESSION_ID_MAX_AGE,
  });
  if (session.riskScore !== undefined) {
    setHostOnlyCookie(response, "sb-session-risk", String(session.riskScore), {
      httpOnly: true,
      maxAge: 60 * 60 * 24,
    });
  }
}

export function clearAuthCookies(
  response: NextResponse,
  additionalNames: string[] = [],
) {
  const names = new Set<string>([...AUTH_COOKIE_NAMES, ...additionalNames]);

  names.forEach((name) => {
    const httpOnly = HTTP_ONLY_COOKIES.has(name);
    response.cookies.set(name, "", {
      ...baseOptions(httpOnly),
      maxAge: 0,
      expires: new Date(0),
    });
    clearLegacyDomainCookie(response, name, httpOnly);
  });
}
