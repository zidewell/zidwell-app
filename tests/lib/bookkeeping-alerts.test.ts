import { describe, expect, it } from "vitest";
import { buildDedupeKey, isCriticalReason } from "@/lib/bookkeeping-alerts";

describe("bookkeeping alert helpers", () => {
  it("only alerts on critical money issues", () => {
    expect(isCriticalReason("webhook_handler_failed")).toBe(true);
    expect(isCriticalReason("payout_webhook_unmatched")).toBe(true);
    expect(isCriticalReason("provider_refund_or_cancel")).toBe(true);
    expect(isCriticalReason("invoice_missing_fields")).toBe(false);
  });

  it("builds one dedupe key per exception and recipient email", () => {
    const key = buildDedupeKey("exception-1", "  Finance@Example.com ");
    expect(key).toBe("exception-1:finance@example.com");
    expect(buildDedupeKey("exception-1", "finance@example.com")).toBe(key);
  });
});
