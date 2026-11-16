// app/api/admin-apis/nomba/search/route.ts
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
    const orderReference = searchParams.get("orderReference")?.trim();
    const transactionRef = searchParams.get("transactionRef")?.trim();

    if (!orderReference && !transactionRef) {
      return NextResponse.json(
        { error: "Provide orderReference or transactionRef" },
        { status: 400 }
      );
    }

    const qs = orderReference
      ? `orderReference=${encodeURIComponent(orderReference)}`
      : `transactionRef=${encodeURIComponent(transactionRef!)}`;

    const token = await getNombaToken();
    const res = await fetch(
      `${process.env.NOMBA_URL}/v1/transactions/accounts/single?${qs}`,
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
          error: raw?.description ?? raw?.message ?? "Transaction not found",
          nombaCode: raw?.code ?? null,
          httpStatus: res.status,
        },
        {
          status:
            res.status === 404
              ? 404
              : res.status === 401
              ? 401
              : 502,
        }
      );
    }

    return NextResponse.json({
      transaction: raw?.data ?? null,
      fetchedAt: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error("Nomba search route error:", err);
    return NextResponse.json(
      { error: err?.message ?? "Failed to search Nomba transaction" },
      { status: 500 }
    );
  }
}