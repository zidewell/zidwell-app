// app/admin/provider/range-section.tsx
"use client";

import { useCallback, useState } from "react";
import { downloadTransactionReceipt } from "@/lib/generate-admin-receipt"; 

type Row = {
  id?: string;
  timeCreated?: string;
  type?: string;
  amount?: number | string;
  status?: string;
  narration?: string;
  customerBillerId?: string;
  [k: string]: any;
};

type SummaryDay = {
  date: string;
  in: number;
  out: number;
  count: number;
  statuses: Record<string, number>;
};

function isoDay(d: Date) {
  return d.toISOString().slice(0, 10);
}

function chunkRange(from: string, to: string, days = 30) {
  const out: { from: string; to: string }[] = [];
  let cur = new Date(from + "T00:00:00Z");
  const end = new Date(to + "T23:59:59Z");
  while (cur <= end) {
    const next = new Date(cur);
    next.setUTCDate(next.getUTCDate() + days);
    const chunkEnd = next > end ? end : next;
    out.push({ from: isoDay(cur), to: isoDay(chunkEnd) });
    cur = new Date(chunkEnd);
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return out;
}

export default function NombaRangeSection() {
  const [dateFrom, setDateFrom] = useState("2026-07-01");
  const [dateTo, setDateTo] = useState(new Date().toISOString().slice(0, 10));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [summary, setSummary] = useState<SummaryDay[]>([]);
  const [totals, setTotals] = useState<{
    in: number;
    out: number;
    count: number;
  } | null>(null);
  const [progress, setProgress] = useState<string>("");
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const handleDownloadReceipt = useCallback(async (r: Row) => {
    const s = String(r.status ?? "").toUpperCase();
    if (s !== "SUCCESS") {
      alert("Receipts are only available for successful transactions.");
      return;
    }
    const key = r.id ?? "";
    setDownloadingId(key);
    try {
      await downloadTransactionReceipt(r);
    } catch (e) {
      console.error(e);
      alert("Failed to download receipt. Please try again.");
    } finally {
      setDownloadingId(null);
    }
  }, []);

  const run = useCallback(async () => {
    setLoading(true);
    setError(null);
    setRows([]);
    setSummary([]);
    setTotals(null);
    try {
      setProgress("Loading summaryΓÇª");
      const sRes = await fetch(
        `/api/admin-apis/nomba/range-summary?dateFrom=${dateFrom}&dateTo=${dateTo}`,
        { cache: "no-store" }
      );
      const sJson = await sRes.json();
      if (!sRes.ok) throw new Error(sJson?.error ?? "Summary failed");
      setSummary(sJson.days ?? []);
      setTotals(sJson.totals ?? null);

      const chunks = chunkRange(dateFrom, dateTo, 30);
      const all: Row[] = [];
      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i];
        setProgress(
          `Loading transactions ${i + 1}/${chunks.length} (${c.from} ΓåÆ ${c.to})ΓÇª`
        );
        let cursor: string | undefined;
        let page = 0;
        do {
          const qs = new URLSearchParams({
            dateFrom: c.from + "T00:00:00",
            dateTo: c.to + "T23:59:59",
            maxPages: "50",
          });
          if (cursor) qs.set("cursor", cursor);
          const r = await fetch(`/api/admin-apis/nomba/range?${qs}`, {
            cache: "no-store",
          });
          const j = await r.json();
          if (!r.ok) throw new Error(j?.error ?? "Range fetch failed");
          all.push(...(j.transactions ?? []));
          cursor = j.nextCursor ?? undefined;
          page++;
          setProgress(
            `Loading transactions ${i + 1}/${chunks.length} ΓÇö page ${page} (${all.length} rows)`
          );
        } while (cursor);
      }
      setRows(all);
      setProgress(`Done. ${all.length} transactions loaded.`);
    } catch (e: any) {
      setError(e?.message ?? "Failed");
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo]);

  const exportCsv = () => {
    if (!rows.length) return;
    const headers = Array.from(
      rows.reduce((s, r) => {
        Object.keys(r).forEach((k) => s.add(k));
        return s;
      }, new Set<string>())
    );
    const lines = [
      headers.join(","),
      ...rows.map((r) =>
        headers
          .map((h) => {
            const v = (r as any)[h];
            if (v === undefined || v === null) return "";
            const s = typeof v === "object" ? JSON.stringify(v) : String(v);
            return `"${s.replace(/"/g, '""')}"`;
          })
          .join(",")
      ),
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `nomba-${dateFrom}-to-${dateTo}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="rounded-xl border border-(--border-color) bg-(--bg-secondary) p-4">
      <h3 className="font-semibold">Full Date Range</h3>
      <p className="mt-1 text-xs text-(--text-secondary)">
        Pull every Nomba transaction for the selected range. Splits into 30-day
        chunks so the API never times out.
      </p>

      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className="flex flex-col text-xs">
          <span className="mb-1 text-(--text-secondary)">From</span>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="rounded-md border border-(--border-color) bg-(--bg-primary) px-2 py-2 text-sm"
          />
        </label>
        <label className="flex flex-col text-xs">
          <span className="mb-1 text-(--text-secondary)">To</span>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="rounded-md border border-(--border-color) bg-(--bg-primary) px-2 py-2 text-sm"
          />
        </label>
        <button
          onClick={run}
          disabled={loading}
          className="rounded-md bg-(--brand-primary) px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {loading ? "LoadingΓÇª" : "Fetch range"}
        </button>
        <button
          onClick={exportCsv}
          disabled={!rows.length}
          className="rounded-md border border-(--border-color) px-4 py-2 text-sm disabled:opacity-50"
        >
          Export CSV
        </button>
      </div>

      {progress && (
        <p className="mt-3 text-xs text-(--text-secondary)">{progress}</p>
      )}
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

      {totals && (
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <Stat label="Txns" value={totals.count.toLocaleString()} />
          <Stat
            label="Inflow"
            value={`Γéª${totals.in.toLocaleString()}`}
            tone="green"
          />
          <Stat
            label="Outflow"
            value={`Γéª${totals.out.toLocaleString()}`}
            tone="red"
          />
        </div>
      )}

      {summary.length > 0 && (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-(--border-color) text-left text-xs uppercase text-(--text-secondary)">
                <th className="py-2 pr-3">Date</th>
                <th className="py-2 pr-3 text-right">Count</th>
                <th className="py-2 pr-3 text-right">Inflow</th>
                <th className="py-2 pr-3 text-right">Outflow</th>
                <th className="py-2 pr-3 text-right">Net</th>
                <th className="py-2 pr-3">Statuses</th>
              </tr>
            </thead>
            <tbody>
              {summary.map((d) => {
                const net = d.in - d.out;
                return (
                  <tr
                    key={d.date}
                    className="border-b border-(--border-color)/60"
                  >
                    <td className="py-2 pr-3">{d.date}</td>
                    <td className="py-2 pr-3 text-right">{d.count}</td>
                    <td className="py-2 pr-3 text-right text-green-700">
                      Γéª{d.in.toLocaleString()}
                    </td>
                    <td className="py-2 pr-3 text-right text-red-700">
                      Γéª{d.out.toLocaleString()}
                    </td>
                    <td
                      className={`py-2 pr-3 text-right ${
                        net >= 0 ? "text-green-700" : "text-red-700"
                      }`}
                    >
                      Γéª{net.toLocaleString()}
                    </td>
                    <td className="py-2 pr-3 text-xs text-(--text-secondary)">
                      {Object.entries(d.statuses)
                        .map(([k, v]) => `${k}:${v}`)
                        .join(" ┬╖ ")}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {rows.length > 0 && (
        <div className="mt-4 overflow-x-auto">
          <div className="max-h-96 overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-(--bg-secondary)">
                <tr className="border-b border-(--border-color) text-left text-xs uppercase text-(--text-secondary)">
                  <th className="py-2 pr-3">Time</th>
                  <th className="py-2 pr-3">ID</th>
                  <th className="py-2 pr-3">Type</th>
                  <th className="py-2 pr-3 text-right">Amount</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Narration</th>
                  <th className="py-2 pr-3">Receipt</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const isSuccess =
                    String(r.status ?? "").toUpperCase() === "SUCCESS";
                  const isDownloading = downloadingId === (r.id ?? "");
                  return (
                    <tr
                      key={r.id ?? i}
                      className="border-b border-(--border-color)/60"
                    >
                      <td className="py-2 pr-3 whitespace-nowrap">
                        {r.timeCreated
                          ? new Date(r.timeCreated).toLocaleString()
                          : "ΓÇö"}
                      </td>
                      <td className="max-w-[220px] truncate py-2 pr-3 font-mono text-xs">
                        {r.id ?? "ΓÇö"}
                      </td>
                      <td className="py-2 pr-3">{r.type ?? "ΓÇö"}</td>
                      <td className="py-2 pr-3 text-right">
                        {r.amount !== undefined && r.amount !== null
                          ? Number(r.amount).toLocaleString()
                          : "ΓÇö"}
                      </td>
                      <td className="py-2 pr-3">{r.status ?? "ΓÇö"}</td>
                      <td className="max-w-[280px] truncate py-2 pr-3 text-xs">
                        {r.narration ?? "ΓÇö"}
                      </td>
                      <td className="py-2 pr-3">
                        <button
                          type="button"
                          onClick={() => handleDownloadReceipt(r)}
                          disabled={!isSuccess || isDownloading}
                          title={
                            isSuccess
                              ? "Download receipt"
                              : "Only successful transactions have receipts"
                          }
                          className={`inline-flex items-center justify-center h-8 w-8 rounded-md border transition-colors ${
                            isSuccess
                              ? "border-(--border-color) text-(--text-primary) hover:bg-(--bg-primary)"
                              : "border-(--border-color) text-(--text-secondary) opacity-40 cursor-not-allowed"
                          }`}
                        >
                          {isDownloading ? (
                            <span className="text-xs">ΓÇª</span>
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
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "green" | "red";
}) {
  const cls =
    tone === "green"
      ? "text-green-700"
      : tone === "red"
      ? "text-red-700"
      : "text-(--text-primary)";
  return (
    <div className="rounded-lg border border-(--border-color) p-3">
      <div className="text-xs uppercase text-(--text-secondary)">{label}</div>
      <div className={`mt-1 text-lg font-semibold ${cls}`}>{value}</div>
    </div>
  );
}
