// app/api/admin-apis/nomba/recent/route.ts
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { getNombaToken } from "@/lib/nomba";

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
    const limit = Math.min(
      Math.max(Number(searchParams.get("limit") ?? 5), 1),
      50
    );

    const token = await getNombaToken();
    const res = await fetch(
      `${process.env.NOMBA_URL}/v1/transactions/accounts?limit=${limit}`,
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
          error: raw?.description ?? raw?.message ?? "Failed to fetch Nomba transactions",
          nombaCode: raw?.code ?? null,
          httpStatus: res.status,
        },
        { status: res.status === 401 ? 401 : 502 }
      );
    }

    const transactions = raw?.data?.results ?? [];

    return NextResponse.json({
      transactions,
      count: transactions.length,
      cursor: raw?.data?.cursor ?? null,
      fetchedAt: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error("Nomba recent route error:", err);
    return NextResponse.json(
      { error: err?.message ?? "Failed to fetch Nomba transactions" },
      { status: 500 }
    );
  }
}