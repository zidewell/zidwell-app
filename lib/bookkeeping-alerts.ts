// Simple, server-only bookkeeping alert helper.
//
// Critical webhook issues are stored once, queued once per selected admin
// email, then sent in one batch per recipient. Non-critical issues never
// create an email.

import { createClient } from "@supabase/supabase-js";
import { sendEmailNotification } from "@/lib/admin-email-service";

export const CRITICAL_REASONS = [
  "webhook_handler_failed",
  "payout_webhook_unmatched",
  "provider_refund_or_cancel",
] as const;

export type CriticalReason = (typeof CRITICAL_REASONS)[number];

export interface BookkeepingIssue {
  providerTxId?: string | null;
  appTransactionId?: string | null;
  userId?: string | null;
  userEmail?: string | null;
  amount?: number | null;
  reason: string;
  details?: Record<string, unknown>;
}

export function buildDedupeKey(exceptionId: string, email: string): string {
  return `${exceptionId}:${email.toLowerCase().trim()}`;
}

export function isCriticalReason(reason: string): boolean {
  return (CRITICAL_REASONS as readonly string[]).includes(reason);
}

function getDb() {
  return createClient(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatAmount(amount: unknown): string {
  const value = Number(amount ?? 0);
  if (!Number.isFinite(value) || value <= 0) return "—";
  return `₦${value.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
}

async function findExistingException(
  supabase: any,
  providerTxId: string | null | undefined,
  reason: string,
) {
  let query = supabase
    .from("admin_bookkeeping_exceptions")
    .select("id")
    .eq("provider", "nomba")
    .eq("reason", reason);

  if (providerTxId) {
    query = query.eq("provider_tx_id", providerTxId);
  } else {
    query = query.is("provider_tx_id", null);
  }

  const { data } = await query.maybeSingle();
  return data;
}

async function queueAlertsForException(
  supabase: any,
  exceptionId: string,
): Promise<void> {
  const { data: recipients } = await supabase
    .from("admin_bookkeeping_recipients")
    .select("email")
    .eq("is_active", true);

  const rows = (recipients ?? [])
    .map((recipient: any) => String(recipient.email || "").trim().toLowerCase())
    .filter(Boolean)
    .map((email: string) => ({
      exception_id: exceptionId,
      recipient_email: email,
      dedupe_key: buildDedupeKey(exceptionId, email),
    }));

  if (!rows.length) return;

  const { error } = await supabase
    .from("admin_bookkeeping_alert_queue")
    .upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true });

  if (error) {
    console.error("[bookkeeping] Failed to queue alerts:", error);
  }
}

/**
 * Store a critical issue and queue one email for every active recipient.
 * Duplicate provider tx + reason rows are ignored.
 */
export async function recordCriticalIssue(
  issue: BookkeepingIssue,
): Promise<string | null> {
  if (!isCriticalReason(issue.reason)) return null;

  const supabase = getDb();

  try {
    const existing = await findExistingException(
      supabase,
      issue.providerTxId,
      issue.reason,
    );
    if (existing?.id) return existing.id as string;

    const { data: created, error } = await supabase
      .from("admin_bookkeeping_exceptions")
      .insert({
        provider: "nomba",
        provider_tx_id: issue.providerTxId ?? null,
        app_transaction_id: issue.appTransactionId ?? null,
        user_id: issue.userId ?? null,
        user_email: issue.userEmail ?? null,
        amount: issue.amount ?? null,
        reason: issue.reason,
        severity: "critical",
        details: issue.details ?? {},
      })
      .select("id")
      .single();

    let exceptionId = created?.id as string | undefined;

    // Two webhooks can race; the unique index keeps one row.
    if (error?.code === "23505") {
      const winner = await findExistingException(
        supabase,
        issue.providerTxId,
        issue.reason,
      );
      exceptionId = winner?.id;
    } else if (error || !exceptionId) {
      console.error("[bookkeeping] Failed to record exception:", error);
      return null;
    }

    if (!exceptionId) return null;

    await queueAlertsForException(supabase, exceptionId);
    return exceptionId;
  } catch (error) {
    console.error("[bookkeeping] recordCriticalIssue failed:", error);
    return null;
  }
}

/** Convenience wrapper used by webhooks; never breaks the webhook response. */
export async function notifyCriticalIssue(issue: BookkeepingIssue): Promise<void> {
  try {
    await recordCriticalIssue(issue);
    await sendPendingAlerts();
  } catch (error) {
    console.error("[bookkeeping] notifyCriticalIssue failed:", error);
  }
}

/**
 * Send pending alerts. One email per recipient, containing all pending issues.
 * Can be called from a webhook, an admin button, or a cron route.
 */
export async function sendPendingAlerts(): Promise<{
  sent: number;
  recipients: number;
  failed: number;
}> {
  const supabase = getDb();

  try {
    const { data: pending, error: pendingError } = await supabase
      .from("admin_bookkeeping_alert_queue")
      .select("id, exception_id, recipient_email, attempts")
      .eq("status", "pending")
      .order("created_at", { ascending: true })
      .limit(200);

    if (pendingError) {
      console.error("[bookkeeping] Failed to load alert queue:", pendingError);
      return { sent: 0, recipients: 0, failed: 0 };
    }

    if (!pending?.length) return { sent: 0, recipients: 0, failed: 0 };

    const exceptionIds = Array.from(
      new Set(pending.map((row: any) => row.exception_id).filter(Boolean)),
    );

    const { data: exceptions } = exceptionIds.length
      ? await supabase
          .from("admin_bookkeeping_exceptions")
          .select("id, reason, amount, user_email, provider_tx_id, created_at")
          .in("id", exceptionIds)
      : { data: [] };

    const byId = new Map<string, any>(
      (exceptions ?? []).map((row: any) => [row.id, row]),
    );

    const grouped = new Map<string, any[]>();
    for (const row of pending as any[]) {
      const email = String(row.recipient_email || "").trim().toLowerCase();
      if (!email || !byId.has(row.exception_id)) continue;
      grouped.set(email, [...(grouped.get(email) ?? []), row]);
    }

    let sent = 0;
    let recipients = 0;
    let failed = 0;

    for (const [email, rows] of grouped.entries()) {
      const shown = rows.slice(0, 25);
      const items = shown
        .map((row) => {
          const issue = byId.get(row.exception_id);
          const when = issue?.created_at
            ? new Date(issue.created_at).toLocaleString("en-NG")
            : "—";
          return `<li style="margin-bottom:10px;">
            <strong>${escapeHtml(issue?.reason)}</strong><br/>
            ${formatAmount(issue?.amount)} · ${escapeHtml(issue?.user_email || "Unknown user")}<br/>
            <span style="color:#6b7280;font-size:13px;">${escapeHtml(when)} · Nomba ${escapeHtml(issue?.provider_tx_id || "—")}</span>
          </li>`;
        })
        .join("");

      const extra = rows.length > shown.length
        ? `<p>And ${rows.length - shown.length} more in the admin dashboard.</p>`
        : "";

      const result = await sendEmailNotification(
        email,
        `[Zidwell Bookkeeping] ${rows.length} critical issue${rows.length === 1 ? "" : "s"} need attention`,
        {
          title: "Bookkeeping needs attention",
          message: `<ul>${items}</ul>${extra}`,
          actionUrl: "/admin/bookkeeping",
        },
      );

      const ids = rows.map((row) => row.id);

      if (result.success) {
        const { error: updateError } = await supabase
          .from("admin_bookkeeping_alert_queue")
          .update({ status: "sent", sent_at: new Date().toISOString() })
          .in("id", ids);

        if (updateError) {
          console.error("[bookkeeping] Failed to mark alerts sent:", updateError);
        } else {
          sent += ids.length;
          recipients += 1;
        }
      } else {
        failed += ids.length;
        const nextAttempts = Math.max(...rows.map((row) => Number(row.attempts || 0))) + 1;
        await supabase
          .from("admin_bookkeeping_alert_queue")
          .update({
            attempts: nextAttempts,
            last_error: String((result as any)?.error?.message || "Email failed"),
            status: nextAttempts >= 3 ? "failed" : "pending",
          })
          .in("id", ids);
      }
    }

    return { sent, recipients, failed };
  } catch (error) {
    console.error("[bookkeeping] sendPendingAlerts failed:", error);
    return { sent: 0, recipients: 0, failed: 0 };
  }
}
