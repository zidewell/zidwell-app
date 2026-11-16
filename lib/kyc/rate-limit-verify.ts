// lib/rate-limit-verify.ts
// Supabase-backed, atomic (single SQL function), safe on multi-instance serverless.
// Requires the functions from database/kyc-migration.sql.
import { getSupabaseAdmin } from "@/lib/supabase-admin";

export interface RateLimitConfig {
  maxAttempts: number;
  windowMs: number;
}

export const IDENTITY_RATE_LIMIT: RateLimitConfig = { maxAttempts: 5, windowMs: 60 * 60 * 1000 };
export const CAC_RATE_LIMIT: RateLimitConfig = { maxAttempts: 3, windowMs: 60 * 60 * 1000 };
export const LOGIN_IP_LIMIT: RateLimitConfig = { maxAttempts: 20, windowMs: 15 * 60 * 1000 };
export const LOGIN_EMAIL_LIMIT: RateLimitConfig = { maxAttempts: 5, windowMs: 15 * 60 * 1000 };

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds?: number;
  remaining?: number;
}

const keyOf = (id: string, action: string) => `${action}:${id}`;

/** Count one attempt. Fails OPEN on infrastructure errors (it protects cost, not money). */
export async function checkAndIncrement(
  id: string,
  action: string,
  config: RateLimitConfig,
): Promise<RateLimitResult> {
  const db = getSupabaseAdmin() as any;
  const { data, error } = await db.rpc("rate_limit_hit", {
    p_key: keyOf(id, action),
    p_max: config.maxAttempts,
    p_window_seconds: Math.round(config.windowMs / 1000),
  });

  const row = Array.isArray(data) ? data[0] : data;
  if (error || !row) {
    console.error("[rate-limit] rpc failed, allowing request:", error?.message);
    return { allowed: true };
  }
  return {
    allowed: !!row.allowed,
    remaining: row.remaining,
    retryAfterSeconds: row.retry_after || undefined,
  };
}

/** Give an attempt back (failure was ours / the provider's, not the user's). */
export async function refundAttempt(id: string, action: string) {
  try {
    await (getSupabaseAdmin() as any).rpc("rate_limit_refund", { p_key: keyOf(id, action) });
  } catch {
    /* non-critical */
  }
}

/** Clear the counter (e.g. after a successful login). */
export async function resetLimit(id: string, action: string) {
  try {
    await (getSupabaseAdmin() as any).rpc("rate_limit_reset", { p_key: keyOf(id, action) });
  } catch {
    /* non-critical */
  }
}