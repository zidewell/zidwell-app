// app/api/admin-apis/nomba/range/route.ts
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { getNombaToken } from "@/lib/nomba";

const MAX_PAGES = 50;          // 50 pages × 100 = 5,000 rows hard cap
const PAGE_SIZE = 100;         // Nomba max per page
const MAX_SPAN_DAYS = 92;      // reject ranges wider than ~3 months

function toIso(d: string) {
  // Accept "2026-07-01" or full ISO. Always return Nomba-friendly ISO.
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return null;
  return dt.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export async function GET(req: NextRequest) {
  try {
    const adminUser = await requireAdmin(req);
    if (adminUser instanceof NextResponse) return adminUser;

    const allowedRoles = ["super_admin", "operations_admin", "support_admin"];
    if (!allowedRoles.includes(adminUser?.admin_role)) {
      return NextResponse.json(
        { error: "Insufficient permissions" },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(req.url);
    const dateFromRaw = searchParams.get("dateFrom");
    const dateToRaw = searchParams.get("dateTo");
    const startCursor = searchParams.get("cursor") ?? undefined;
    const maxPages = Math.min(
      Math.max(Number(searchParams.get("maxPages") ?? MAX_PAGES), 1),
      MAX_PAGES
    );

    if (!dateFromRaw || !dateToRaw) {
      return NextResponse.json(
        { error: "dateFrom and dateTo are required (YYYY-MM-DD or ISO)" },
        { status: 400 }
      );
    }

    const dateFrom = toIso(dateFromRaw);
    const dateTo = toIso(dateToRaw);
    if (!dateFrom || !dateTo) {
      return NextResponse.json(
        { error: "Invalid dateFrom/dateTo" },
        { status: 400 }
      );
    }

    const spanDays =
      (new Date(dateTo).getTime() - new Date(dateFrom).getTime()) /
      (1000 * 60 * 60 * 24);
    if (spanDays < 0) {
      return NextResponse.json(
        { error: "dateTo must be >= dateFrom" },
        { status: 400 }
      );
    }
    if (spanDays > MAX_SPAN_DAYS) {
      return NextResponse.json(
        {
          error: `Range too wide (${Math.round(spanDays)} days). Max ${MAX_SPAN_DAYS} days per request. Split into monthly chunks.`,
        },
        { status: 400 }
      );
    }

    const token = await getNombaToken();

    const all: any[] = [];
    let cursor = startCursor;
    let pages = 0;
    let lastResponseMeta: any = null;

    do {
      const qs = new URLSearchParams({
        dateFrom,
        dateTo,
        limit: String(PAGE_SIZE),
      });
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
          {
            error:
              raw?.description ??
              raw?.message ??
              "Failed to fetch Nomba transactions",
            nombaCode: raw?.code ?? null,
            httpStatus: res.status,
            // Return what we've collected so far so the caller can retry
            partial: all,
            partialCount: all.length,
            lastCursor: cursor ?? null,
          },
          { status: res.status === 401 ? 401 : 502 }
        );
      }

      const batch: any[] = raw?.data?.results ?? [];
      all.push(...batch);
      lastResponseMeta = raw?.data ?? {};
      cursor = raw?.data?.cursor ?? undefined;
      pages++;

      // Hard stop if Nomba keeps returning the same cursor
      if (pages >= maxPages) break;

      // Guard: if Nomba returns no cursor but there might be more,
      // some versions use `nextCursor`. Handle both.
      if (!cursor && raw?.data?.nextCursor) cursor = raw.data.nextCursor;
    } while (cursor);

    return NextResponse.json({
      transactions: all,
      count: all.length,
      pages,
      nextCursor: cursor ?? null,
      hasMore: Boolean(cursor),
      dateFrom,
      dateTo,
      fetchedAt: new Date().toISOString(),
      meta: lastResponseMeta,
    });
  } catch (err: any) {
    console.error("Nomba range route error:", err);
    return NextResponse.json(
      { error: err?.message ?? "Failed to fetch Nomba transactions" },
      { status: 500 }
    );
  }
}