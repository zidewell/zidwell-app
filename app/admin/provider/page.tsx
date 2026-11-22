// app/admin/nomba/page.tsx
"use client";
import NombaRangeSection from "./range-section"; 
import { useCallback, useEffect, useState } from "react";
import AdminSideBar from "@/app/components/admin-components/AdminSideBar";
import AdminHeader from "@/app/components/admin-components/AdminHeader";

type NombaStatus = {
  available: boolean;
  httpStatus?: number;
  nombaCode?: string | null;
  message?: string;
  checkedAt?: string;
  error?: string;
};

type NombaTxn = {
  id?: string;
  status?: string;
  amount?: number | string;
  timeCreated?: string;
  type?: string;
  source?: string;
  narration?: string;
  sessionId?: string;
  [k: string]: any;
};

export default function NombaAdminPage() {
  const [status, setStatus] = useState<NombaStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);

  const [recent, setRecent] = useState<NombaTxn[]>([]);
  const [recentLoading, setRecentLoading] = useState(false);
  const [recentError, setRecentError] = useState<string | null>(null);

  const [searchMode, setSearchMode] = useState<"orderReference" | "transactionRef">(
    "orderReference"
  );
  const [searchTerm, setSearchTerm] = useState("");
  const [searchResult, setSearchResult] = useState<NombaTxn | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);

  const loadStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const r = await fetch("/api/admin-apis/nomba/status", {
        cache: "no-store",
      });
      const j = (await r.json()) as NombaStatus;
      setStatus(j);
    } catch (e: any) {
      setStatus({ available: false, error: e?.message ?? "Network error" });
    } finally {
      setStatusLoading(false);
    }
  }, []);

  const loadRecent = useCallback(async (limit = 5) => {
    setRecentLoading(true);
    setRecentError(null);
    try {
      const r = await fetch(
        `/api/admin-apis/nomba/recent?limit=${limit}`,
        { cache: "no-store" }
      );
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error ?? "Failed to load transactions");
      setRecent(j.transactions ?? []);
    } catch (e: any) {
      setRecentError(e?.message ?? "Failed to load transactions");
      setRecent([]);
    } finally {
      setRecentLoading(false);
    }
  }, []);

  const runSearch = useCallback(async () => {
    const term = searchTerm.trim();
    if (!term) return;
    setSearchLoading(true);
    setSearchError(null);
    setSearchResult(null);
    try {
      const qs = `${searchMode}=${encodeURIComponent(term)}`;
      const r = await fetch(`/api/admin-apis/nomba/search?${qs}`, {
        cache: "no-store",
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error ?? "Transaction not found");
      setSearchResult(j.transaction ?? null);
    } catch (e: any) {
      setSearchError(e?.message ?? "Search failed");
    } finally {
      setSearchLoading(false);
    }
  }, [searchMode, searchTerm]);

  useEffect(() => {
    loadStatus();
    loadRecent(5);
  }, [loadStatus, loadRecent]);

  return (
    <div className="flex min-h-screen bg-(--bg-primary)">
      <AdminSideBar />

      <div className="flex-1 min-w-0 flex flex-col">
        <AdminHeader />

        <main className="flex-1 px-6 py-6 space-y-8 overflow-y-auto">
          <header>
            <h2 className="text-2xl font-bold font-(--font-space-grotesk) text-(--text-primary)">
              Nomba Transactions
            </h2>
            <p className="mt-1 text-sm text-(--text-secondary)">
              Live data from Nomba. Nothing here is stored in our database.
            </p>
          </header>

          <NombaRangeSection />


          {/* ── Availability ─────────────────────────────────────── */}
          <section className="rounded-xl border border-(--border-color) bg-(--bg-secondary) p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-semibold">Nomba Availability</h3>
                <p className="text-xs text-(--text-secondary)">
                  {status?.checkedAt
                    ? `Checked ${new Date(status.checkedAt).toLocaleString()}`
                    : "—"}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <span
                  className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm font-medium ${
                    status?.available
                      ? "bg-green-100 text-green-800"
                      : status?.error
                      ? "bg-red-100 text-red-800"
                      : "bg-yellow-100 text-yellow-800"
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      status?.available
                        ? "bg-green-600"
                        : status?.error
                        ? "bg-red-600"
                        : "bg-yellow-600"
                    }`}
                  />
                  {statusLoading
                    ? "Checking…"
                    : status?.available
                    ? "Available"
                    : status?.error
                    ? "Error"
                    : "Unavailable"}
                </span>
                <button
                  onClick={loadStatus}
                  disabled={statusLoading}
                  className="rounded-md border border-(--border-color) px-3 py-1 text-sm disabled:opacity-50"
                >
                  Recheck
                </button>
              </div>
            </div>
            {status?.nombaCode !== undefined && status?.nombaCode !== null && (
              <p className="mt-2 text-xs text-(--text-secondary)">
                Nomba code: <code>{status.nombaCode}</code> · HTTP{" "}
                {status.httpStatus ?? "-"}
                {status.message ? ` · ${status.message}` : ""}
              </p>
            )}
          </section>

          {/* ── Recent transactions ─────────────────────────────── */}
          <section className="rounded-xl border border-(--border-color) bg-(--bg-secondary) p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="font-semibold">Recent Transactions</h3>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => loadRecent(5)}
                  disabled={recentLoading}
                  className="rounded-md border border-(--border-color) px-3 py-1 text-sm disabled:opacity-50"
                >
                  Last 5
                </button>
                <button
                  onClick={() => loadRecent(10)}
                  disabled={recentLoading}
                  className="rounded-md border border-(--border-color) px-3 py-1 text-sm disabled:opacity-50"
                >
                  Last 10
                </button>
              </div>
            </div>

            {recentError && (
              <p className="mt-3 text-sm text-red-600">{recentError}</p>
            )}

            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-(--border-color) text-left text-xs uppercase text-(--text-secondary)">
                    <th className="py-2 pr-3">Time</th>
                    <th className="py-2 pr-3">ID</th>
                    <th className="py-2 pr-3">Type</th>
                    <th className="py-2 pr-3">Amount</th>
                    <th className="py-2 pr-3">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {recentLoading && recent.length === 0 && (
                    <tr>
                      <td
                        colSpan={5}
                        className="py-4 text-center text-(--text-secondary)"
                      >
                        Loading…
                      </td>
                    </tr>
                  )}
                  {!recentLoading && recent.length === 0 && !recentError && (
                    <tr>
                      <td
                        colSpan={5}
                        className="py-4 text-center text-(--text-secondary)"
                      >
                        No transactions found.
                      </td>
                    </tr>
                  )}
                  {recent.map((t, i) => (
                    <tr
                      key={t.id ?? i}
                      className="border-b border-(--border-color)/60"
                    >
                      <td className="py-2 pr-3">
                        {t.timeCreated
                          ? new Date(t.timeCreated).toLocaleString()
                          : "—"}
                      </td>
                      <td className="max-w-[220px] truncate py-2 pr-3 font-mono text-xs">
                        {t.id ?? "—"}
                      </td>
                      <td className="py-2 pr-3">{t.type ?? "—"}</td>
                      <td className="py-2 pr-3">
                        {t.amount !== undefined && t.amount !== null
                          ? Number(t.amount).toLocaleString()
                          : "—"}
                      </td>
                      <td className="py-2 pr-3">
                        <StatusPill value={t.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* ── Search by ID ────────────────────────────────────── */}
          <section className="rounded-xl border border-(--border-color) bg-(--bg-secondary) p-4">
            <h3 className="font-semibold">Search Transaction</h3>
            <p className="mt-1 text-xs text-(--text-secondary)">
              Look up a single Nomba transaction by reference. Results are live.
            </p>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <select
                value={searchMode}
                onChange={(e) =>
                  setSearchMode(
                    e.target.value as "orderReference" | "transactionRef"
                  )
                }
                className="rounded-md border border-(--border-color) bg-(--bg-primary) px-2 py-2 text-sm"
              >
                <option value="orderReference">orderReference</option>
                <option value="transactionRef">transactionRef</option>
              </select>
              <input
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && runSearch()}
                placeholder="Enter reference…"
                className="min-w-[240px] flex-1 rounded-md border border-(--border-color) bg-(--bg-primary) px-3 py-2 text-sm"
              />
              <button
                onClick={runSearch}
                disabled={searchLoading || !searchTerm.trim()}
                className="rounded-md bg-(--brand-primary) px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                {searchLoading ? "Searching…" : "Search"}
              </button>
            </div>

            {searchError && (
              <p className="mt-3 text-sm text-red-600">{searchError}</p>
            )}

            {searchResult && (
              <div className="mt-4 rounded-lg border border-(--border-color) p-3">
                <div className="mb-2 flex flex-wrap items-center gap-3">
                  <StatusPill value={searchResult.status} />
                  <span className="text-sm">
                    {searchResult.amount !== undefined
                      ? Number(searchResult.amount).toLocaleString()
                      : "—"}{" "}
                    · {searchResult.type ?? "—"}
                  </span>
                  <span className="text-xs text-(--text-secondary)">
                    {searchResult.timeCreated
                      ? new Date(searchResult.timeCreated).toLocaleString()
                      : ""}
                  </span>
                </div>
                <pre className="overflow-x-auto rounded bg-(--bg-primary) p-3 text-xs">
                  {JSON.stringify(searchResult, null, 2)}
                </pre>
              </div>
            )}
          </section>
        </main>
      </div>
    </div>
  );
}

function StatusPill({ value }: { value?: string | null }) {
  const v = (value ?? "").toUpperCase();
  const cls =
    v === "SUCCESS"
      ? "bg-green-100 text-green-800"
      : v === "PENDING" || v === "PROCESSING"
      ? "bg-yellow-100 text-yellow-800"
      : v === "FAILED" || v === "REVERSED"
      ? "bg-red-100 text-red-800"
      : "bg-gray-100 text-gray-700";
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${cls}`}>
      {v || "UNKNOWN"}
    </span>
  );
}