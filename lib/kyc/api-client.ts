// lib/api-client.ts  (client-safe)
import type { KycStatus } from "@/lib/kyc/status";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string | undefined,
    message: string,
    public retryable = false,
    public step?: string,
  ) {
    super(message);
  }
}

export async function api<T = any>(
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<T> {
  const { timeoutMs, ...rest } = init;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs ?? 40_000);

  let res: Response;
  try {
    res = await fetch(url, {
      credentials: "include",
      ...rest,
      signal: ctrl.signal,
      headers: { "Content-Type": "application/json", ...(rest.headers || {}) },
    });
  } catch {
    throw new ApiError(0, "NETWORK", "Connection lost. Check your internet and try again.", true);
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* e.g. an HTML 504 page */
  }

  if (!res.ok) {
    throw new ApiError(
      res.status,
      data?.code,
      data?.error ??
        (res.status >= 500
          ? "Our servers are busy. Please try again."
          : "Something went wrong. Please try again."),
      !!data?.retryable || res.status >= 502,
      data?.step,
    );
  }
  return data as T;
}

export const fetchKycStatus = () =>
  api<KycStatus>("/api/verify/status", { method: "GET", cache: "no-store" });
