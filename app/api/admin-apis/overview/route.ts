// app/api/admin-apis/overview/route.ts
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { createClient } from "@supabase/supabase-js";

const supabaseAdmin = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export async function GET(req: NextRequest) {
  try {
    const adminUser = await requireAdmin(req);
    if (adminUser instanceof NextResponse) return adminUser;

    // Fetch all data in parallel (without RPC)
    const [usersRes, txRes, balanceRes] = await Promise.all([
      supabaseAdmin.from("users").select("id", { count: "exact", head: true }),
      supabaseAdmin.from("transactions").select("id", { count: "exact", head: true }),
      supabaseAdmin.from("users").select("wallet_balance"),
    ]);

    if (usersRes.error) throw new Error(`Users query failed: ${usersRes.error.message}`);
    if (txRes.error) throw new Error(`Transactions query failed: ${txRes.error.message}`);
    if (balanceRes.error) throw new Error(`Balances query failed: ${balanceRes.error.message}`);

    // Calculate total balance in JS
    const totalBalance = balanceRes.data?.reduce(
      (acc, row: any) => acc + (Number(row.wallet_balance) || 0),
      0
    );

    return NextResponse.json({
      totalUsers: usersRes.count ?? 0,
      totalTransactions: txRes.count ?? 0,
      totalBalance: totalBalance ?? 0,
    });
  } catch (error: any) {
    console.error("❌ Admin overview error:", error.message);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
