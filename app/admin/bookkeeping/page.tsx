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

  return (
    <AdminLayout>
      <div className="space-y-8 p-6 text-(--text-primary)">
      <div>
        <h1 className="text-2xl font-semibold">Bookkeeping Alerts</h1>
        <p className="mt-1 text-sm text-neutral-400">
          Critical Nomba issues are saved here and emailed once to every selected admin.
        </p>
      </div>

      {message && (
        <div className="rounded-lg border border-yellow-500/30 bg-yellow-500/10 px-4 py-3 text-sm text-yellow-200">
          {message}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Open issues" value={stats.open} />
        <StatCard label="Pending emails" value={stats.pendingEmails} />
        <StatCard label="Alert recipients" value={stats.recipients} />
      </div>

      <section className="rounded-xl border border-yellow-500/20 bg-neutral-900 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Alert recipients</h2>
            <p className="text-sm text-neutral-400">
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
            <p className="text-sm text-neutral-500">No alert emails added yet.</p>
          )}
          {recipients.map((recipient) => (
            <span
              key={recipient.id}
              className="inline-flex items-center gap-2 rounded-full border border-neutral-700 bg-neutral-800 px-3 py-1 text-sm"
            >
              <span className={recipient.is_active ? "text-neutral-100" : "text-neutral-500"}>
                {recipient.email}
              </span>
              <button
                type="button"
                aria-label={`Remove ${recipient.email}`}
                className="text-neutral-400 hover:text-red-400 disabled:opacity-50"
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

      <section className="rounded-xl border border-neutral-800 bg-neutral-900 p-5">
        <h2 className="text-lg font-semibold">Critical issues</h2>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-neutral-500">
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
            <tbody className="divide-y divide-neutral-800">
              {exceptions.map((row) => (
                <tr key={row.id}>
                  <td className="py-3 pr-4 text-neutral-400">
                    {row.created_at ? new Date(row.created_at).toLocaleString() : "—"}
                  </td>
                  <td className="py-3 pr-4">{row.reason.replace(/_/g, " ")}</td>
                  <td className="py-3 pr-4 text-neutral-400">{row.user_email || "—"}</td>
                  <td className="py-3 pr-4">{formatAmount(row.amount)}</td>
                  <td className="py-3 pr-4 text-neutral-400">{row.provider_tx_id || "—"}</td>
                  <td className="py-3 pr-4">
                    <span
                      className={`rounded-full px-2 py-1 text-xs ${
                        row.status === "open"
                          ? "bg-red-500/15 text-red-300"
                          : "bg-green-500/15 text-green-300"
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
                  <td colSpan={7} className="py-8 text-center text-neutral-500">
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
    <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-5">
      <p className="text-sm text-neutral-400">{label}</p>
      <p className="mt-2 text-3xl font-semibold text-yellow-300">{value}</p>
    </div>
  );
}
