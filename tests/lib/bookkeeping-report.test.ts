import { describe, expect, it } from "vitest";
import {
  csvCell,
  isBookkeepingPeriod,
  isBookkeepingReportType,
  resolveBookkeepingPeriod,
} from "@/lib/bookkeeping-report";

describe("bookkeeping report helpers", () => {
  const now = new Date("2026-11-30T14:30:00.000Z");

  it("resolves daily, weekly, and monthly ranges", () => {
    const daily = resolveBookkeepingPeriod("daily", now);
    expect(daily.start.getFullYear()).toBe(now.getFullYear());
    expect(daily.start.getMonth()).toBe(now.getMonth());
    expect(daily.start.getDate()).toBe(now.getDate());
    expect(daily.start.getHours()).toBe(0);
    expect(daily.end).toBe(now);

    const weekly = resolveBookkeepingPeriod("weekly", now);
    expect(Math.round((now.getTime() - weekly.start.getTime()) / 3600000)).toBe(
      24 * 7,
    );

    const monthly = resolveBookkeepingPeriod("monthly", now);
    expect(monthly.start.getFullYear()).toBe(now.getFullYear());
    expect(monthly.start.getMonth()).toBe(now.getMonth());
    expect(monthly.start.getDate()).toBe(1);
    expect(monthly.start.getHours()).toBe(0);
  });

  it("falls back to daily for invalid periods", () => {
    expect(resolveBookkeepingPeriod("yearly", now).key).toBe("daily");
    expect(isBookkeepingPeriod("weekly")).toBe(true);
    expect(isBookkeepingPeriod("yearly")).toBe(false);
  });

  it("validates report types", () => {
    expect(isBookkeepingReportType("all")).toBe(true);
    expect(isBookkeepingReportType("errors")).toBe(true);
    expect(isBookkeepingReportType("refunds")).toBe(false);
  });

  it("escapes CSV values", () => {
    expect(csvCell('Hello "world"')).toBe('"Hello ""world"""');
    expect(csvCell(null)).toBe('""');
    expect(csvCell("=SUM(A1:A2)")).toBe('"\'=SUM(A1:A2)"');
  });
});
