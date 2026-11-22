// app/api/admin-apis/nomba/range-summary/route.ts
// Returns per-day transaction counts + sums so the admin can eyeball anomalies
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { getNombaToken } from "@/lib/nomba";

export async function GET(req: NextRequest) {
  try {
    const adminUser = await requireAdmin(req);
    if (adminUser instanceof NextResponse) return adminUser;
    if (!["super_admin", "operations_admin", "support_admin"].includes(adminUser?.admin_role)) {
      return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const dateFrom = searchParams.get("dateFrom");
    const dateTo = searchParams.get("dateTo");
    if (!dateFrom || !dateTo) {
      return NextResponse.json({ error: "dateFrom and dateTo are required" }, { status: 400 });
    }

    const token = await getNombaToken();
    const all: any[] = [];
    let cursor: string | undefined;
    let pages = 0;

    do {
      const qs = new URLSearchParams({ dateFrom, dateTo, limit: "100" });
      if (cursor) qs.set("cursor", cursor);
      const res = await fetch(
        `${process.env.NOMBA_URL}/v1/transactions/accounts?${qs}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            accountId: process.env.NOMBA_ACCOUNT_ID!,
          },
          cache: "no-store",
        }
      );
      const raw = await res.json();
      if (!res.ok || raw?.code !== "00") {
        return NextResponse.json(
          { error: raw?.description ?? raw?.message ?? "Nomba error", partial: all },
          { status: 502 }
        );
      }
      all.push(...(raw?.data?.results ?? []));
      cursor = raw?.data?.cursor;
      pages++;
      if (pages >= 100) break;
    } while (cursor);

    // Bucket by day + status
    const byDay = new Map<
      string,
      { in: number; out: number; count: number; statuses: Record<string, number> }
    >();

    for (const t of all) {
      const d = (t.timeCreated ?? "").slice(0, 10);
      if (!d) continue;
      const cell =
        byDay.get(d) ?? { in: 0, out: 0, count: 0, statuses: {} };
      cell.count++;
      const amt = Number(t.amount ?? 0);
      const isCredit =
        t.type === "vact_transfer" ||
        t.transactionCategory === "Income" ||
        t.source === "virtual_account" ||
        String(t.type ?? "").toLowerCase().includes("credit");
      if (isCredit) cell.in += amt;
      else cell.out += amt;
      cell.statuses[t.status ?? "UNKNOWN"] =
        (cell.statuses[t.status ?? "UNKNOWN"] ?? 0) + 1;
      byDay.set(d, cell);
    }

    const days = Array.from(byDay.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, v]) => ({ date, ...v }));

    const totals = days.reduce(
      (acc, d) => {
        acc.count += d.count;
        acc.in += d.in;
        acc.out += d.out;
        return acc;
      },
      { count: 0, in: 0, out: 0 }
    );

    return NextResponse.json({
      dateFrom,
      dateTo,
      pages,
      totals,
      net: totals.in - totals.out,
      days,
      fetchedAt: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error("Nomba range-summary error:", err);
    return NextResponse.json({ error: err?.message ?? "Server error" }, { status: 500 });
  }
}