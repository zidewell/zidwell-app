import { randomUUID } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  createAuthResponse,
  isAuthenticatedWithRefresh,
} from "@/lib/auth-check-api";
import { creditWalletWithLedger } from "@/lib/wallet-ledger";

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

// This endpoint is used by the receipt editor to refund the fixed failed-update
// fee. Keeping the amount server-side prevents a caller from requesting an
// arbitrary credit.
const RECEIPT_UPDATE_REFUND_FEE = 50;

export async function POST(req: NextRequest) {
  const { user, newTokens } = await isAuthenticatedWithRefresh(req);

  if (!user) {
    return NextResponse.json(
      { error: "Please login to access this refund" },
      { status: 401 },
    );
  }

  try {
    const body = await req.json().catch(() => ({}));
    const { amount, description } = body;

    const requestedAmount = Number(amount);
    if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
      const response = NextResponse.json(
        { error: "A valid refund amount is required" },
        { status: 400 },
      );
      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    if (requestedAmount !== RECEIPT_UPDATE_REFUND_FEE) {
      const response = NextResponse.json(
        { error: "Invalid refund amount" },
        { status: 400 },
      );
      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    // The refund always goes to the verified session user. A body-supplied
    // userId is deliberately ignored.
    const refund = await creditWalletWithLedger({
      userId: user.id,
      amount: RECEIPT_UPDATE_REFUND_FEE,
      reference: `RECEIPT_REFUND_${randomUUID()}`,
      reason: "receipt_update_failed_refund",
      description: description || "Refund for failed receipt update",
      metadata: {
        source: "refund_service",
        requested_amount: requestedAmount,
      },
    });

    if (!refund.ok) {
      console.error("[refund-service] Ledger credit failed:", refund.error);
      const response = NextResponse.json(
        { error: refund.error || "Failed to process refund" },
        { status: 500 },
      );
      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    const { data: updatedUser } = await supabase
      .from("users")
      .select("wallet_balance")
      .eq("id", user.id)
      .maybeSingle();

    const responseData = {
      message: "Refund successful",
      walletBalance: Number(updatedUser?.wallet_balance ?? refund.newBalance ?? 0),
    };

    if (newTokens) return createAuthResponse(responseData, newTokens);
    return NextResponse.json(responseData);
  } catch (error: any) {
    console.error("Refund error:", error);
    const response = NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
    if (newTokens) return createAuthResponse(await response.json(), newTokens);
    return response;
  }
}
