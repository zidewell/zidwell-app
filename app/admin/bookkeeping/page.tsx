"use client";

import { useState } from "react";
import useSWR from "swr";
import fetcher from "@/app/lib/fetcher";
import AdminLayout from "@/app/components/admin-components/layout";
import { Button } from "@/app/components/ui/button";
import { Input } from "@/app/components/ui/input";

interface ExceptionRow {
  id: string;
  reason: string;
  provider_tx_id: string | null;
  user_email: string | null;
  amount: number | null;
  status: string;
  created_at: string;
  resolution_note: string | null;
}

interface Recipient {
  id: string;
  email: string;
  is_active: boolean;
}

export default function AdminBookkeepingPage() {
  const { data, mutate, isLoading } = useSWR<any>(
    "/api/admin-apis/bookkeeping",
    fetcher,
  );

  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [reportPeriod, setReportPeriod] = useState("daily");
  const [reportType, setReportType] = useState("all");
  const [downloading, setDownloading] = useState(false);

  const exceptions: ExceptionRow[] = data?.exceptions ?? [];
  const recipients: Recipient[] = data?.recipients ?? [];
  const stats = data?.stats ?? { open: 0, pendingEmails: 0, recipients: 0 };

  async function runAction(payload: Record<string, unknown>, success?: string) {
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/admin-apis/bookkeeping", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Request failed");
      setMessage(
        payload.action === "send_alerts"
          ? `Sent ${json.sent ?? 0} queued alert(s) to ${json.recipients ?? 0} admin(s).`
          : success || "Saved.",
      );
      await mutate();
    } catch (error: any) {
      setMessage(error?.message || "Request failed");
    } finally {
      setBusy(false);
    }
  }

  function formatAmount(value: number | null) {
    if (!value || Number(value) <= 0) return "—";
    return `₦${Number(value).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
  }

  async function downloadReport() {
    setDownloading(true);
    setMessage("");
    try {
      const params = new URLSearchParams({
        period: reportPeriod,
        type: reportType,
      });
      const response = await fetch(
        `/api/admin-apis/bookkeeping/export?${params.toString()}`,
      );
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload?.error || "Failed to download report");
      }

      const blob = await response.blob();
      const disposition = response.headers.get("Content-Disposition") || "";
      const filenameMatch = disposition.match(/filename="?([^";]+)"?/i);
      const filename =
        filenameMatch?.[1] || `bookkeeping-${reportPeriod}-${reportType}.csv`;
      const downloadUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(downloadUrl);

      const count = response.headers.get("X-Report-Count") ?? "0";
      setMessage(`Downloaded ${count} bookkeeping record(s).`);
    } catch (error: any) {
      setMessage(error?.message || "Failed to download report");
    } finally {
      setDownloading(false);
    }
  }

  return (
    <AdminLayout>
      <div className="space-y-8 p-6 text-(--text-primary)">
      <div>
        <h1 className="text-2xl font-semibold">Bookkeeping Alerts</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          Critical Nomba issues are saved here and emailed once to every selected admin.
        </p>
      </div>

      {message && (
        <div className="rounded-lg border border-[--color-accent-yellow]/40 bg-[--color-accent-yellow]/10 px-4 py-3 text-sm text-[--color-ink]">
          {message}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Open issues" value={stats.open} />
        <StatCard label="Pending emails" value={stats.pendingEmails} />
        <StatCard label="Alert recipients" value={stats.recipients} />
      </div>

      <section className="rounded-xl border border-(--border-color) bg-(--bg-secondary) p-5">
        <div>
          <h2 className="text-lg font-semibold">Download bookkeeping report</h2>
          <p className="mt-1 text-sm text-(--text-secondary)">
            Export admin transactions, critical errors, or both for today, the last 7 days, or this month.
          </p>
        </div>

        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="text-xs font-semibold uppercase tracking-widest text-(--text-secondary)">
              Period
            </span>
            <select
              value={reportPeriod}
              onChange={(event) => setReportPeriod(event.target.value)}
              className="h-9 rounded-md border border-(--border-color) bg-(--bg-primary) px-3 text-sm text-(--text-primary)"
            >
              <option value="daily">Daily</option>
              <option value="weekly">Weekly (last 7 days)</option>
              <option value="monthly">Monthly (this month)</option>
            </select>
          </label>

          <label className="flex flex-col gap-1.5 text-sm">
            <span className="text-xs font-semibold uppercase tracking-widest text-(--text-secondary)">
              Records
            </span>
            <select
              value={reportType}
              onChange={(event) => setReportType(event.target.value)}
              className="h-9 rounded-md border border-(--border-color) bg-(--bg-primary) px-3 text-sm text-(--text-primary)"
            >
              <option value="all">Transactions and errors</option>
              <option value="transactions">Transactions only</option>
              <option value="errors">Errors only</option>
            </select>
          </label>

          <Button
            variant="zidwell-primary"
            disabled={downloading}
            onClick={downloadReport}
          >
            {downloading ? "Preparing CSV..." : "Download CSV"}
          </Button>
        </div>
      </section>

      <section className="rounded-xl border border-(--border-color) bg-(--bg-secondary) p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Alert recipients</h2>
            <p className="text-sm text-(--text-secondary)">
              Add as many admin emails as you want. Only critical issues trigger a send.
            </p>
          </div>
          <Button
            variant="zidwell-outline"
            size="zidwell-sm"
            disabled={busy}
            onClick={() => runAction({ action: "send_alerts" })}
          >
            {busy ? "Working..." : "Send pending emails now"}
          </Button>
        </div>

        <form
          className="mt-5 flex flex-col gap-3 sm:flex-row"
          onSubmit={(event) => {
            event.preventDefault();
            if (!email.trim()) return;
            runAction(
              { action: "add_recipient", email },
              `${email} added to alerts.`,
            );
            setEmail("");
          }}
        >
          <Input
            type="email"
            required
            placeholder="admin@company.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="sm:max-w-md"
          />
          <Button type="submit" variant="zidwell-primary" disabled={busy}>
            Add email
          </Button>
        </form>

        <div className="mt-5 flex flex-wrap gap-2">
          {recipients.length === 0 && (
            <p className="text-sm text-(--text-secondary)">No alert emails added yet.</p>
          )}
          {recipients.map((recipient) => (
            <span
              key={recipient.id}
              className="inline-flex items-center gap-2 rounded-full border border-(--border-color) bg-(--bg-primary) px-3 py-1 text-sm"
            >
              <span className={recipient.is_active ? "text-(--text-primary)" : "text-(--text-secondary)"}>
                {recipient.email}
              </span>
              <button
                type="button"
                aria-label={`Remove ${recipient.email}`}
                className="text-(--text-secondary) hover:text-destructive disabled:opacity-50"
                disabled={busy}
                onClick={() =>
                  runAction(
                    { action: "remove_recipient", id: recipient.id },
                    `${recipient.email} removed.`,
                  )
                }
              >
                ×
              </button>
            </span>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-(--border-color) bg-(--bg-secondary) p-5">
        <h2 className="text-lg font-semibold">Critical issues</h2>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-(--text-secondary)">
              <tr>
                <th className="py-3 pr-4">Date</th>
                <th className="py-3 pr-4">Issue</th>
                <th className="py-3 pr-4">User</th>
                <th className="py-3 pr-4">Amount</th>
                <th className="py-3 pr-4">Nomba ID</th>
                <th className="py-3 pr-4">Status</th>
                <th className="py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-(--border-color)">
              {exceptions.map((row) => (
                <tr key={row.id}>
                  <td className="py-3 pr-4 text-(--text-secondary)">
                    {row.created_at ? new Date(row.created_at).toLocaleString() : "—"}
                  </td>
                  <td className="py-3 pr-4">{row.reason.replace(/_/g, " ")}</td>
                  <td className="py-3 pr-4 text-(--text-secondary)">{row.user_email || "—"}</td>
                  <td className="py-3 pr-4">{formatAmount(row.amount)}</td>
                  <td className="py-3 pr-4 text-(--text-secondary)">{row.provider_tx_id || "—"}</td>
                  <td className="py-3 pr-4">
                    <span
                      className={`rounded-full px-2 py-1 text-xs ${
                        row.status === "open"
                          ? "bg-destructive/15 text-destructive"
                          : "bg-[--color-lemon-green]/15 text-[--color-lemon-green]"
                      }`}
                    >
                      {row.status}
                    </span>
                  </td>
                  <td className="py-3 text-right">
                    {row.status === "open" && (
                      <Button
                        variant="zidwell-outline"
                        size="zidwell-sm"
                        disabled={busy}
                        onClick={() =>
                          runAction({ action: "resolve", id: row.id }, "Issue marked resolved.")
                        }
                      >
                        Resolve
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
              {!isLoading && exceptions.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-(--text-secondary)">
                    No critical issues yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      </div>
    </AdminLayout>
  );
}

function StatCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-(--border-color) bg-(--bg-secondary) p-5">
      <p className="text-sm text-(--text-secondary)">{label}</p>
      <p className="mt-2 text-3xl font-semibold text-[--color-accent-yellow]">{value}</p>
    </div>
  );
}
