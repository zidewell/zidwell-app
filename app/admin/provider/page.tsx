// app/admin/provider/page.tsx
"use client";
import NombaRangeSection from "./range-section";
import { useCallback, useEffect, useState } from "react";
import AdminSideBar from "@/app/components/admin-components/AdminSideBar";
import AdminHeader from "@/app/components/admin-components/AdminHeader";
import { downloadTransactionReceipt } from "@/lib/generate-admin-receipt"; 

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

  const [searchMode, setSearchMode] = useState<
    "orderReference" | "transactionRef"
  >("orderReference");
  const [searchTerm, setSearchTerm] = useState("");
  const [searchResult, setSearchResult] = useState<NombaTxn | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);

  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const handleDownloadReceipt = useCallback(async (tx: NombaTxn) => {
    if (String(tx.status ?? "").toUpperCase() !== "SUCCESS") {
      alert("Receipts are only available for successful transactions.");
      return;
    }
    const key = tx.id ?? "";
    setDownloadingId(key);
    try {
      await downloadTransactionReceipt(tx);
    } catch (e) {
      console.error("Receipt download failed:", e);
      alert("Failed to download receipt. Please try again.");
    } finally {
      setDownloadingId(null);
    }
  }, []);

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
      const r = await fetch(`/api/admin-apis/nomba/recent?limit=${limit}`, {
        cache: "no-store",
      });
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

  const isSuccess = (tx: NombaTxn | null) =>
    String(tx?.status ?? "").toUpperCase() === "SUCCESS";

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
                    <th className="py-2 pr-3">Receipt</th>
                  </tr>
                </thead>
                <tbody>
                  {recentLoading && recent.length === 0 && (
                    <tr>
                      <td
                        colSpan={6}
                        className="py-4 text-center text-(--text-secondary)"
                      >
                        Loading…
                      </td>
                    </tr>
                  )}
                  {!recentLoading && recent.length === 0 && !recentError && (
                    <tr>
                      <td
                        colSpan={6}
                        className="py-4 text-center text-(--text-secondary)"
                      >
                        No transactions found.
                      </td>
                    </tr>
                  )}
                  {recent.map((t, i) => {
                    const ok = isSuccess(t);
                    const isDownloading = downloadingId === (t.id ?? "");
                    return (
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
                        <td className="py-2 pr-3">
                          <ReceiptIconButton
                            disabled={!ok || isDownloading}
                            loading={isDownloading}
                            onClick={() => handleDownloadReceipt(t)}
                          />
                        </td>
                      </tr>
                    );
                  })}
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
                {/* ── Prominent header with Download Receipt ── */}
                <div className="mb-3 flex flex-wrap items-center gap-3">
                  <StatusPill value={searchResult.status} />
                  <span className="text-sm font-medium">
                    ₦
                    {searchResult.amount !== undefined
                      ? Number(searchResult.amount).toLocaleString("en-NG", {
                          minimumFractionDigits: 2,
                        })
                      : "0.00"}
                  </span>
                  <span className="text-xs text-(--text-secondary)">
                    {searchResult.type ?? "—"} ·{" "}
                    {searchResult.timeCreated
                      ? new Date(searchResult.timeCreated).toLocaleString()
                      : "—"}
                  </span>

                  <button
                    type="button"
                    onClick={() => handleDownloadReceipt(searchResult)}
                    disabled={
                      !isSuccess(searchResult) ||
                      downloadingId === (searchResult.id ?? "")
                    }
                    title={
                      isSuccess(searchResult)
                        ? "Download receipt PDF"
                        : "Only successful transactions have receipts"
                    }
                    className={`ml-auto inline-flex items-center gap-2 rounded-md border px-4 py-2 text-sm font-medium transition-colors ${
                      isSuccess(searchResult)
                        ? "border-(--color-accent-yellow) bg-(--color-accent-yellow) text-(--color-ink) hover:bg-(--color-accent-yellow)/90"
                        : "border-(--border-color) opacity-40 cursor-not-allowed"
                    }`}
                  >
                    {downloadingId === (searchResult.id ?? "") ? (
                      <>
                        <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                        Generating…
                      </>
                    ) : (
                      <>
                        <svg
                          xmlns="http://www.w3.org/2000/svg"
                          width="16"
                          height="16"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                          <polyline points="7 10 12 15 17 10" />
                          <line x1="12" y1="15" x2="12" y2="3" />
                        </svg>
                        Download Receipt
                      </>
                    )}
                  </button>
                </div>

                {/* ── Quick summary ── */}
                <div className="mb-3 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5 text-sm">
                  <SummaryRow
                    label="Transaction ID"
                    value={searchResult.id ?? "—"}
                    mono
                  />
                  <SummaryRow
                    label="Merchant Ref"
                    value={searchResult.merchantTxRef ?? "—"}
                    mono
                  />
                  <SummaryRow
                    label="From"
                    value={
                      searchResult.senderName ??
                      searchResult.customer?.senderName ??
                      "—"
                    }
                  />
                  <SummaryRow
                    label="To"
                    value={
                      searchResult.recipientName ??
                      searchResult.customer?.recipientName ??
                      "—"
                    }
                  />
                  <SummaryRow
                    label="Bank"
                    value={searchResult.bankName ?? "—"}
                  />
                  <SummaryRow
                    label="Fee"
                    value={
                      searchResult.fixedCharge !== undefined
                        ? `₦${Number(searchResult.fixedCharge).toLocaleString(
                            "en-NG",
                            { minimumFractionDigits: 2 }
                          )}`
                        : "—"
                    }
                  />
                  <SummaryRow
                    label="Amount Charged"
                    value={
                      searchResult.amountCharged !== undefined
                        ? `₦${Number(searchResult.amountCharged).toLocaleString(
                            "en-NG",
                            { minimumFractionDigits: 2 }
                          )}`
                        : "—"
                    }
                  />
                  <SummaryRow
                    label="RRN"
                    value={searchResult.rrn ?? "—"}
                    mono
                  />
                  <SummaryRow
                    label="Narration"
                    value={searchResult.narration ?? "—"}
                  />
                  <SummaryRow
                    label="Category"
                    value={searchResult.transactionCategory ?? "—"}
                  />
                </div>

                {/* ── Raw JSON dump ── */}
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-(--text-secondary) hover:text-(--text-primary)">
                    Show raw response
                  </summary>
                  <pre className="mt-2 overflow-x-auto rounded bg-(--bg-primary) p-3 text-xs">
                    {JSON.stringify(searchResult, null, 2)}
                  </pre>
                </details>
              </div>
            )}
          </section>
        </main>
      </div>
    </div>
  );
}

/* ─── Small helpers ───────────────────────────────────────── */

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

function SummaryRow({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-(--border-color)/40 py-1">
      <span className="text-(--text-secondary)">{label}</span>
      <span
        className={`text-right break-all ${
          mono ? "font-mono text-xs" : ""
        } text-(--text-primary)`}
      >
        {value}
      </span>
    </div>
  );
}

function ReceiptIconButton({
  disabled,
  loading,
  onClick,
}: {
  disabled: boolean;
  loading: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={disabled ? "Only successful transactions have receipts" : "Download receipt"}
      className={`inline-flex items-center justify-center h-8 w-8 rounded-md border transition-colors ${
        disabled
          ? "border-(--border-color) text-(--text-secondary) opacity-40 cursor-not-allowed"
          : "border-(--border-color) text-(--text-primary) hover:bg-(--bg-primary)"
      }`}
    >
      {loading ? (
        <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
      ) : (
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="7 10 12 15 17 10" />
          <line x1="12" y1="15" x2="12" y2="3" />
        </svg>
      )}
    </button>
  );
}