// Shared helpers for admin bookkeeping CSV reports.

export const BOOKKEEPING_PERIODS = ["daily", "weekly", "monthly"] as const;
export const BOOKKEEPING_REPORT_TYPES = [
  "transactions",
  "errors",
  "all",
] as const;

export type BookkeepingPeriod = (typeof BOOKKEEPING_PERIODS)[number];
export type BookkeepingReportType = (typeof BOOKKEEPING_REPORT_TYPES)[number];

export interface BookkeepingPeriodRange {
  key: BookkeepingPeriod;
  label: string;
  start: Date;
  end: Date;
  startIso: string;
  endIso: string;
}

export function isBookkeepingPeriod(value: unknown): value is BookkeepingPeriod {
  return (
    typeof value === "string" &&
    (BOOKKEEPING_PERIODS as readonly string[]).includes(value)
  );
}

export function isBookkeepingReportType(
  value: unknown,
): value is BookkeepingReportType {
  return (
    typeof value === "string" &&
    (BOOKKEEPING_REPORT_TYPES as readonly string[]).includes(value)
  );
}

/**
 * Daily means today so far, weekly means the last 7 days, and monthly means
 * the current calendar month so far. These match the admin transactions UI.
 */
export function resolveBookkeepingPeriod(
  value: unknown,
  now: Date = new Date(),
): BookkeepingPeriodRange {
  const key: BookkeepingPeriod = isBookkeepingPeriod(value) ? value : "daily";
  const start = new Date(now);
  let label: string;

  if (key === "weekly") {
    start.setDate(now.getDate() - 7);
    label = "Last 7 days";
  } else if (key === "monthly") {
    start.setFullYear(now.getFullYear(), now.getMonth(), 1);
    start.setHours(0, 0, 0, 0);
    label = "This month";
  } else {
    start.setHours(0, 0, 0, 0);
    label = "Today";
  }

  return {
    key,
    label,
    start,
    end: now,
    startIso: start.toISOString(),
    endIso: now.toISOString(),
  };
}

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '""';

  let text =
    typeof value === "object" ? JSON.stringify(value) : String(value);

  // Avoid spreadsheet formula execution when a text value starts with one of
  // the common formula trigger characters.
  if (/^[=+@\t\r]/.test(text)) text = `'${text}`;

  return `"${text.replace(/"/g, '""')}"`;
}
