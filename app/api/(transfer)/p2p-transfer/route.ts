// app/api/p2p-transfer/route.ts
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  createAuthResponse,
  isAuthenticatedWithRefresh,
} from "@/lib/auth-check-api";
import {
  getKycAccess,
  kycAccessErrorBody,
} from "@/lib/kyc/access";

const supabaseAdmin = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ─────────────────────────────────────────────────────────────────────────────
// Compensating refund helper
//
// Creates a NEW refund transaction row and credits the wallet back via
// mutate_wallet_balance. This is deliberately separate from the original
// debit tx so the debit row's balance_before / balance_after / deducted_at
// are NOT overwritten by the rollback (the bug in the old code).
// ─────────────────────────────────────────────────────────────────────────────
async function compensateRefund({
  userId,
  amount,
  reason,
  originalRef,
}: {
  userId: string;
  amount: number;
  reason: string;
  originalRef: string;
}) {
  const refundRef = `P2P_REFUND_${originalRef}`;

  const { data: refundTx, error: insertErr } = await supabaseAdmin
    .from("transactions")
    .insert({
      user_id: userId,
      type: "refund",
      amount,
      status: "pending",
      reference: refundRef,
      description: `Compensating refund — ${reason}`,
    })
    .select("id")
    .single();

  if (insertErr || !refundTx) {
    console.error("[p2p] Failed to create refund tx:", insertErr);
    return;
  }

  const { error: refundErr } = await supabaseAdmin.rpc(
    "mutate_wallet_balance",
    {
      p_user_id: userId,
      p_amount: amount,
      p_transaction_id: refundTx.id,
      p_reason: reason,
      p_idempotency_key: `${reason}_${originalRef}`,
    },
  );

  if (refundErr) {
    console.error("[p2p] Refund RPC failed:", refundErr);
    await supabaseAdmin
      .from("transactions")
      .update({ status: "failed", updated_at: new Date().toISOString() })
      .eq("id", refundTx.id);
    return;
  }

  await supabaseAdmin
    .from("transactions")
    .update({ status: "success", updated_at: new Date().toISOString() })
    .eq("id", refundTx.id);
}

async function findReceiver({
  receiverEmail,
  receiverAccountId,
}: {
  receiverEmail?: string;
  receiverAccountId?: string;
}) {
  const fields =
    "id, email, wallet_balance, wallet_frozen, wallet_id, bank_account_number";

  if (receiverEmail) {
    const { data, error } = await supabaseAdmin
      .from("users")
      .select(fields)
      .eq("email", receiverEmail)
      .maybeSingle();

    if (!error && data) return data;
  }

  if (receiverAccountId) {
    // The current Transfer UI sends the recipient's wallet_id.
    const { data, error } = await supabaseAdmin
      .from("users")
      .select(fields)
      .eq("wallet_id", receiverAccountId)
      .maybeSingle();

    if (!error && data) return data;

    // Keep support for callers that send the user UUID directly.
    if (UUID_PATTERN.test(receiverAccountId)) {
      const byId = await supabaseAdmin
        .from("users")
        .select(fields)
        .eq("id", receiverAccountId)
        .maybeSingle();

      if (!byId.error && byId.data) return byId.data;
    }
  }

  return null;
}

export async function POST(req: NextRequest) {
  const { user, newTokens } = await isAuthenticatedWithRefresh(req);

  if (!user) {
    return NextResponse.json(
      { error: "Unauthorized", logout: true },
      { status: 401 },
    );
  }

  try {
    const body = await req.json();
    const {
      sender_id,
      receiver_email,
      receiverAccountId,
      receiver_id,
      amount,
      pin,
      narration,
      invoice_reference,
      invoicePaymentData,
      invoiceTxRef,
    } = body;

    // ─────────────────────────────────────────────────────────────
    // SENDER IDENTITY — always taken from the verified session
    // ─────────────────────────────────────────────────────────────
    const claimedSenderId = sender_id || body.userId;
    if (claimedSenderId && claimedSenderId !== user.id) {
      const response = NextResponse.json(
        { error: "Sender does not match the authenticated user" },
        { status: 403 },
      );
      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    const senderId = user.id;

    // ─────────────────────────────────────────────────────────────
    // VALIDATION
    // ─────────────────────────────────────────────────────────────
    const receiverIdentifier =
      receiver_email || receiverAccountId || receiver_id || body.receiverId;

    if (!receiverIdentifier || !amount) {
      const response = NextResponse.json(
        { error: "receiver and amount are required" },
        { status: 400 },
      );
      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    if (sender_id !== user.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    if (!pin || !/^\d{4,6}$/.test(String(pin))) {
      const response = NextResponse.json(
        { error: "Valid transaction PIN is required" },
        { status: 400 },
      );
      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    const parsedAmount = Number(amount);
    if (
      isNaN(parsedAmount) ||
      parsedAmount <= 0 ||
      parsedAmount > 1_000_000_000 ||
      Math.round(parsedAmount * 100) !== parsedAmount * 100
    ) {
      const response = NextResponse.json(
        { error: "Invalid amount" },
        { status: 400 },
      );
      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    // ─────────────────────────────────────────────────────────────
    // SENDER LOOKUP + FREEZE CHECK
    // ─────────────────────────────────────────────────────────────
    const { data: sender, error: senderError } = await supabaseAdmin
      .from("users")
      .select("id, email, wallet_balance, wallet_frozen, wallet_freeze_reason")
      .eq("id", senderId)
      .single();

    if (senderError || !sender) {
      return NextResponse.json({ error: "Sender not found" }, { status: 404 });
    }

    if (sender.wallet_frozen) {
      return NextResponse.json(
        {
          error:
            sender.wallet_freeze_reason ||
            "Your wallet is frozen. Please contact support.",
          walletFrozen: true,
        },
        { status: 403 },
      );
    }

    // ─── KYC + new-business activation gates ───
    // Always gate the verified session user, never a client-supplied id.
    const access = await getKycAccess(senderId);
    if (!access.verified) {
      return createAuthResponse(kycAccessErrorBody(access), {
        status: 403,
        newTokens,
      });
    }

    if (access.activationRequired && !access.activationPaid) {
      return createAuthResponse(
        {
          error: `Activate your business account first. Deposit ₦${access.activationMinDeposit.toLocaleString()} or more to your virtual account — ₦${access.activationFee.toLocaleString()} is deducted as a one-time activation fee.`,
          code: "ACTIVATION_REQUIRED",
          activationRequired: true,
          activationFee: access.activationFee,
          activationMinDeposit: access.activationMinDeposit,
        },
        { status: 409, newTokens },
      );
    }

    // ─────────────────────────────────────────────────────────────
    // RECEIVER LOOKUP + FREEZE CHECK
    // ─────────────────────────────────────────────────────────────
    const receiver = await findReceiver({
      receiverEmail: receiver_email ? String(receiver_email) : undefined,
      receiverAccountId: receiverAccountId
        ? String(receiverAccountId)
        : receiver_id || body.receiverId,
    });

    if (!receiver) {
      return NextResponse.json({ error: "Receiver not found" }, { status: 404 });
    }

    if (sender.id === receiver.id) {
      return NextResponse.json(
        { error: "Cannot transfer to yourself" },
        { status: 400 },
      );
    }

    if (receiver.wallet_frozen) {
      return NextResponse.json(
        { error: "Receiver's wallet is frozen. Cannot send to this user." },
        { status: 403 },
      );
    }

    // ─────────────────────────────────────────────────────────────
    // FEE CALCULATION
    // ─────────────────────────────────────────────────────────────
    const isInvoicePayment = !!invoicePaymentData;
    const platformFee = isInvoicePayment ? parsedAmount * 0.02 : 0;
    const transferRef =
      invoiceTxRef || `P2P_${Date.now()}_${sender.id.slice(0, 8)}`;

    // ─────────────────────────────────────────────────────────────
    // 1️⃣ DEBIT SENDER — atomic, PIN-checked, freeze-checked, idempotent
    // ─────────────────────────────────────────────────────────────
    const { data: debitResult, error: debitError } = await supabaseAdmin.rpc(
      "deduct_wallet_balance",
      {
        p_user_id: sender.id,
        p_amount: parsedAmount,
        p_transaction_type: "p2p_transfer",
        p_reference: transferRef,
        p_description: narration || `Transfer to ${receiver.email}`,
        p_pin: String(pin),
        p_idempotency_key: `p2p_debit_${transferRef}`,
      },
    );

    if (debitError) {
      console.error("[p2p] debit RPC error:", debitError);
      return NextResponse.json(
        { error: "Wallet deduction failed", detail: debitError.message },
        { status: 500 },
      );
    }

    if (!debitResult || debitResult.status !== "OK") {
      const statusMap: Record<string, string> = {
        INSUFFICIENT_FUNDS: "Insufficient wallet balance",
        INVALID_PIN: "Invalid transaction PIN",
        PIN_LOCKED: "PIN is locked. Try again later or reset it.",
        WALLET_FROZEN: "Your wallet is frozen.",
      };
      const httpStatus = debitResult?.status === "PIN_LOCKED" ? 429 : 400;
      const response = NextResponse.json(
        {
          error: statusMap[debitResult?.status] || "Transfer failed",
          status: debitResult?.status,
        },
        { status: httpStatus },
      );
      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    // ─────────────────────────────────────────────────────────────
    // 2️⃣ CREATE RECEIVER TX (pending) + CREDIT VIA mutate
    // ─────────────────────────────────────────────────────────────
    const receiverCreditAmount = isInvoicePayment
      ? parsedAmount - platformFee
      : parsedAmount;

    const { data: receiverTx, error: receiverTxError } = await supabaseAdmin
      .from("transactions")
      .insert({
        user_id: receiver.id,
        type: "p2p_received",
        amount: receiverCreditAmount,
        status: "pending",
        reference: `${transferRef}_credit`,
        description: narration || `Transfer from ${sender.email}`,
      })
      .select("id")
      .single();

    if (receiverTxError || !receiverTx) {
      console.error("[p2p] failed to create receiver tx:", receiverTxError);

      // 🔁 Compensating refund — separate row, original debit untouched
      await compensateRefund({
        userId: sender.id,
        amount: parsedAmount,
        reason: "p2p_transfer_rollback",
        originalRef: transferRef,
      });

      return NextResponse.json(
        { error: "Failed to credit receiver. Sender refunded." },
        { status: 500 },
      );
    }

    const { data: creditResult, error: creditError } = await supabaseAdmin.rpc(
      "mutate_wallet_balance",
      {
        p_user_id: receiver.id,
        p_amount: receiverCreditAmount,
        p_transaction_id: receiverTx.id,
        p_reason: "p2p_transfer_credit",
        p_idempotency_key: `p2p_credit_${transferRef}`,
      },
    );

    if (creditError || creditResult === null) {
      console.error("[p2p] credit RPC error:", creditError);

      // 🔁 Compensating refund
      await compensateRefund({
        userId: sender.id,
        amount: parsedAmount,
        reason: "p2p_credit_failed",
        originalRef: transferRef,
      });

      // Mark the orphan receiver tx as failed
      await supabaseAdmin
        .from("transactions")
        .update({ status: "failed", updated_at: new Date().toISOString() })
        .eq("id", receiverTx.id);

      return NextResponse.json(
        { error: "Failed to credit receiver. Sender refunded." },
        { status: 500 },
      );
    }

    // Mark receiver tx success
    await supabaseAdmin
      .from("transactions")
      .update({ status: "success", updated_at: new Date().toISOString() })
      .eq("id", receiverTx.id);

    // ─────────────────────────────────────────────────────────────
    // 3️⃣ PLATFORM FEE (invoice payments only)
    // ─────────────────────────────────────────────────────────────
    if (platformFee > 0) {
      const { error: feeError } = await supabaseAdmin.rpc(
        "deduct_wallet_balance",
        {
          p_user_id: receiver.id,
          p_amount: platformFee,
          p_transaction_type: "platform_fee",
          p_reference: `PLATFORM_FEE_${transferRef}`,
          p_description: `2% platform fee for invoice ${
            invoice_reference || invoiceTxRef
          }`,
          p_pin: null, // platform fee is forced — no user PIN required
          p_idempotency_key: `platform_fee_${transferRef}`,
        },
      );

      if (feeError) {
        // Non-fatal: money already moved. Log for ops reconciliation.
        console.error("[p2p] platform fee deduction failed:", feeError);
      }
    }

    // ─────────────────────────────────────────────────────────────
    // 4️⃣ RESPONSE
    // ─────────────────────────────────────────────────────────────
    const responseData = {
      success: true,
      transfer_reference: transferRef,
      sender_transaction_id: debitResult.tx_id,
      receiver_transaction_id: receiverTx.id,
      amount_sent: parsedAmount,
      platform_fee: platformFee,
      amount_received: receiverCreditAmount,
      sender_new_balance: debitResult.new_balance,
      receiver_new_balance: creditResult,
    };

    if (newTokens) return createAuthResponse(responseData, newTokens);
    return NextResponse.json(responseData);
  } catch (err: any) {
    console.error("[p2p] transfer error:", err);
    return NextResponse.json(
      { error: "Internal server error", detail: err?.message },
      { status: 500 },
    );
  }
}
