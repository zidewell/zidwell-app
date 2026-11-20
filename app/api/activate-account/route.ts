// app/api/activate-account/route.ts
import { NextRequest, NextResponse } from "next/server";
import {
  isAuthenticatedWithRefresh,
  createAuthResponse,
} from "@/lib/auth-check-api";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import {
  processActivation,
  activationRequired,
  ACTIVATION_FEE,
  ACTIVATION_MIN_FUNDING,
} from "@/lib/activation";

const debug = (label: string, data?: any) =>
  console.log(`[/activate-account] ${label}`, data ?? "");

export async function POST(req: NextRequest) {
  debug("=== Manual activation check received ===");

  try {
    const { user, newTokens } = await isAuthenticatedWithRefresh(req);

    if (!user) {
      return NextResponse.json(
        {
          error: "Your session has expired. Please log in again.",
          code: "SESSION_EXPIRED",
        },
        { status: 401 },
      );
    }

    const respond = (body: any, status = 200) =>
      newTokens
        ? createAuthResponse(body, { status, newTokens })
        : NextResponse.json(body, { status });

    const userId = user.id;
    const supabase = getSupabaseAdmin() as any;

    // ─── 1. Load profile with the columns the predicate needs ───
    const { data: profile, error: userErr } = await supabase
      .from("users")
      .select(
        "id, wallet_balance, activation_paid, activation_reference, bank_account_number, purpose, is_business_registered, kyc_cohort",
      )
      .eq("id", userId)
      .single();

    if (userErr || !profile) {
      return respond(
        {
          error:
            "We couldn't load your profile. Please refresh and try again.",
          code: "USER_NOT_FOUND",
        },
        404,
      );
    }

    // ─── 2. Already activated ───
    if (profile.activation_paid) {
      return respond({
        success: true,
        activation: { activated: true, reason: "Already activated" },
      });
    }

    // ─── 3. Not required (personal, existing, unregistered, or pre-CAC) ───
    const { data: business } = await supabase
      .from("businesses")
      .select("cac_verified")
      .eq("user_id", userId)
      .maybeSingle();

    if (!activationRequired(profile, business)) {
      return respond({
        success: true,
        activation: {
          activated: false,
          reason: !business?.cac_verified
            ? "Complete CAC verification before activating your account."
            : "Activation is not required for this account.",
        },
      });
    }

    // ─── 4. No virtual account yet ───
    if (!profile.bank_account_number) {
      return respond(
        {
          error:
            "You haven't completed verification yet. Please finish the identity steps first.",
          code: "NOT_VERIFIED",
          step: "identity",
        },
        400,
      );
    }

    // ─── 5. Find the most recent qualifying deposit ───
    const { data: dep } = await supabase
      .from("transactions")
      .select("id, amount, reference, merchant_tx_ref, metadata")
      .eq("user_id", userId)
      .eq("type", "virtual_account_deposit")
      .eq("status", "success")
      .gte("amount", ACTIVATION_MIN_FUNDING)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!dep) {
      return respond({
        success: true,
        activation: {
          activated: false,
          reason: `Fund your wallet with ₦${ACTIVATION_MIN_FUNDING.toLocaleString()} or more first. We'll debit ₦${ACTIVATION_FEE.toLocaleString()} for activation.`,
        },
      });
    }

    const depositMeta =
      dep.metadata && typeof dep.metadata === "object"
        ? (dep.metadata as Record<string, any>)
        : {};

    const nombaTxId =
      depositMeta.nomba_transaction_id ??
      depositMeta.nombaTransactionId ??
      dep.merchant_tx_ref ??
      dep.reference ??
      dep.id;

    debug("Qualifying deposit found", {
      txId: dep.id,
      amount: dep.amount,
      nombaTxId,
    });

    // ─── 6. Run activation (idempotent) ───
    const result = await processActivation({
      userId,
      depositAmount: Number(dep.amount),
      depositTxId: dep.id,
      nombaTxId,
      inflowReference: nombaTxId,
      inflowChannel: "virtual_account",
    });

    if (!result.ok) {
      return respond(
        {
          error:
            result.reason || "We couldn't complete activation. Please try again.",
          code: "ACTIVATION_CHECK_FAILED",
          retryable: true,
        },
        500,
      );
    }

    return respond({ success: true, activation: result });
  } catch (err: any) {
    console.error("[/activate-account] Unhandled exception:", {
      message: err.message,
      stack: err.stack,
    });
    return NextResponse.json(
      {
        error:
          "Something unexpected happened. Please try again or contact support.",
        code: "UNEXPECTED_ERROR",
        retryable: true,
      },
      { status: 500 },
    );
  }
}
