// app/api/store/wallet/credit/route.ts

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/admin-auth";

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: NextRequest) {
  try {
    // This route credits a store wallet through the service role. It must not
    // be callable by a normal user with a client-supplied amount.
    const adminUser = await requireAdmin(req);
    if (adminUser instanceof NextResponse) return adminUser;

    const canCreditWallets =
      adminUser?.admin_role === "super_admin" ||
      adminUser?.permissions?.includes("credit_debit_wallets");

    if (!canCreditWallets) {
      return NextResponse.json(
        { error: "Insufficient permissions" },
        { status: 403 },
      );
    }

    const body = await req.json();
    const { amount, source, sourceId, description } = body;
    const numericAmount = Number(amount);

    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      return NextResponse.json(
        { error: "Amount must be greater than 0" },
        { status: 400 },
      );
    }

    if (
      numericAmount > 1_000_000_000 ||
      Math.round(numericAmount * 100) !== numericAmount * 100
    ) {
      return NextResponse.json({ error: "Invalid amount" }, { status: 400 });
    }

    const validSourceId =
      typeof sourceId === "string" && UUID_PATTERN.test(sourceId)
        ? sourceId
        : null;

    // Credit wallet using RPC
    const { data: result, error } = await supabase.rpc(
      "credit_store_owner_wallet",
      {
        p_user_id: adminUser.id,
        p_amount: numericAmount,
        p_source: source || "manual",
        p_source_id: validSourceId,
        p_description: description || "Manual credit",
      },
    );

    if (error) {
      console.error("Error crediting wallet:", error);
      return NextResponse.json(
        { error: error.message || "Failed to credit wallet" },
        { status: 500 },
      );
    }

    return NextResponse.json({
      success: true,
      message: "Wallet credited successfully",
      data: {
        amount: result?.amount || numericAmount,
        new_balance: result?.new_balance || 0,
        total_earned: result?.total_earned || 0,
        wallet_id: result?.wallet_id,
      },
    });
  } catch (error: any) {
    console.error("Error in credit wallet API:", error);
    return NextResponse.json(
      { error: error.message || "Internal server error" },
      { status: 500 },
    );
  }
}
