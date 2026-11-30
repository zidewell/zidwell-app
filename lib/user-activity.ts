// Shared activity helpers for admin user exports.

function timestampMs(value: unknown): number {
  if (!value) return 0;

  const time =
    value instanceof Date
      ? value.getTime()
      : Date.parse(String(value));

  return Number.isFinite(time) ? time : 0;
}

export function latestActivityMs(user: {
  last_login?: unknown;
  last_logout?: unknown;
}): number {
  return Math.max(timestampMs(user.last_login), timestampMs(user.last_logout));
}

export function isRecentlyActive(
  user: { last_login?: unknown; last_logout?: unknown },
  cutoffMs: number,
): boolean {
  return latestActivityMs(user) >= cutoffMs;
}
