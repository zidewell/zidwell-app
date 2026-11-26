// lib/refresh-dedupe.ts
// Coalesce simultaneous refresh-token rotations.
//
// A page load can fire several authenticated API requests at once. If the
// access cookie has expired, every request sees the same stale pair and calls
// refreshSession(). Supabase rotates the refresh token, so the first request
// wins and the rest fail with "invalid refresh token" — the classic
// "login succeeded, dashboard bounced back" symptom. Sharing one in-flight
// refresh per token across requests on the same server instance prevents that
// race. The promise is removed as soon as it settles, so the next genuinely
// new request can refresh normally.

type CacheEntry = Promise<unknown>;

const inFlight = new Map<string, CacheEntry>();

/** Short, non-crypto key so this also works in edge runtimes (proxy.ts). */
export function refreshTokenKey(token: string): string {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${token.length}:${(hash >>> 0).toString(36)}`;
}

export async function dedupeRefresh<T>(
  key: string,
  operation: () => Promise<T>,
): Promise<T> {
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<T>;

  const promise = operation();
  inFlight.set(key, promise);

  const cleanup = () => {
    if (inFlight.get(key) === promise) inFlight.delete(key);
  };
  // Attach both handlers so a rejected refresh never creates an unhandled
  // rejection from the cleanup chain itself.
  promise.then(cleanup, cleanup);

  return promise;
}
