// app/api/admin-apis/nomba/status/route.ts
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { getNombaToken } from "@/lib/nomba";

const cache = new Map<string, { data: any; timestamp: number }>();
const CACHE_TTL = 45 * 1000; // 45s — availability only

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

    const cached = cache.get("nomba_status");
    if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
      return NextResponse.json({ ...cached.data, _fromCache: true });
    }

    const token = await getNombaToken();
    const res = await fetch(
      `${process.env.NOMBA_URL}/v1/transactions/accounts?limit=1`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          accountId: process.env.NOMBA_ACCOUNT_ID!,
        },
        cache: "no-store",
      }
    );
    const raw = await res.json();

    const ok = res.ok && raw?.code === "00";
    const response = {
      available: ok,
      httpStatus: res.status,
      nombaCode: raw?.code ?? null,
      message:
        raw?.description ??
        raw?.message ??
        (ok ? "Nomba is available" : "Nomba is unavailable"),
      checkedAt: new Date().toISOString(),
    };

    // Don't cache auth failures — admin should see it immediately
    if (res.status !== 401) {
      cache.set("nomba_status", { data: response, timestamp: Date.now() });
    }

    return NextResponse.json(response);
  } catch (err: any) {
    console.error("Nomba status route error:", err);
    return NextResponse.json(
      {
        available: false,
        error: err?.message ?? "Failed to check Nomba status",
      },
      { status: 500 }
    );
  }
}