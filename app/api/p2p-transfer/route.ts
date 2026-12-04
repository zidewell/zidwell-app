// app/api/p2p-transfer/route.ts
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import bcrypt from "bcryptjs";
import {
  createAuthResponse,
  isAuthenticatedWithRefresh,
} from "@/lib/auth-check-api";

const supabaseAdmin = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

const DEBUG_P2P = process.env.DEBUG_P2P === "true";

function p2pLog(
  level: "info" | "warn" | "error",
  event: string,
  context: Record<string, unknown> = {},
) {
  const payload = { scope: "p2p-transfer", event, ...context };
  if (level === "error") console.error(payload);
  else if (level === "warn") console.warn(payload);
  else if (DEBUG_P2P) console.info(payload);
}

function maskEmail(email?: string | null) {
  if (!email) return undefined;
  const [name, domain] = email.split("@");
  return domain ? `${name.slice(0, 2)}***@${domain}` : "***";
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ─────────────────────────────────────────────────────────────────────────────
// Compensating refund helper
// 
// Creates a NEW refund transaction row and credits the wallet back via
// mutate_wallet_balance. This is deliberately separate from the original
// debit tx so the debit row's balance_before / balance_after / deducted_at
// are NOT overwritten by the rollback.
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
  p2pLog("warn", "refund.started", { userId, amount, reason, originalRef });

  const { data: userData } = await supabaseAdmin
    .from("users")
    .select("wallet_balance")
    .eq("id", userId)
    .single();
  
  const balanceBefore = userData?.wallet_balance ?? 0;
  const balanceAfter = balanceBefore + amount;

  const { data: refundTx, error: insertErr } = await supabaseAdmin
    .from("transactions")
    .insert({
      user_id: userId,
      type: "refund",
      amount,
      status: "pending",
      reference: refundRef,
      description: `Compensating refund — ${reason}`,
      balance_before: balanceBefore,
      balance_after: balanceAfter,
    })
    .select("id")
    .single();

  if (insertErr || !refundTx) {
    p2pLog("error", "refund.transaction_insert_failed", {
      userId, originalRef, error: insertErr?.message,
    });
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
    p2pLog("error", "refund.rpc_failed", {
      userId, originalRef, refundTransactionId: refundTx.id,
      error: refundErr.message,
    });
    await supabaseAdmin
      .from("transactions")
      .update({ status: "failed", updated_at: new Date().toISOString() })
      .eq("id", refundTx.id);
    return;
  }

  const { error: updateErr } = await supabaseAdmin
    .from("transactions")
    .update({ status: "success", updated_at: new Date().toISOString() })
    .eq("id", refundTx.id);

  if (updateErr) {
    p2pLog("error", "refund.status_update_failed", {
      refundTransactionId: refundTx.id, error: updateErr.message,
    });
  } else {
    p2pLog("info", "refund.completed", {
      userId, amount, originalRef, refundTransactionId: refundTx.id,
    });
  }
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
    p2pLog("info", "receiver.lookup_by_email", { email: maskEmail(receiverEmail) });
    const { data, error } = await supabaseAdmin
      .from("users")
      .select(fields)
      .eq("email", receiverEmail)
      .maybeSingle();

    if (!error && data) {
      p2pLog("info", "receiver.found_by_email", { receiverId: data.id });
      return data;
    }
    if (error) p2pLog("warn", "receiver.email_lookup_error", { error: error.message });
  }

  if (receiverAccountId) {
    p2pLog("info", "receiver.lookup_by_account_id", {
      identifierType: UUID_PATTERN.test(receiverAccountId) ? "uuid_or_wallet_id" : "wallet_id",
    });
    // The current Transfer UI sends the recipient's wallet_id.
    const { data, error } = await supabaseAdmin
      .from("users")
      .select(fields)
      .eq("wallet_id", receiverAccountId)
      .maybeSingle();

    if (!error && data) {
      p2pLog("info", "receiver.found_by_wallet_id", { receiverId: data.id });
      return data;
    }
    if (error) p2pLog("warn", "receiver.wallet_lookup_error", { error: error.message });

    // Keep support for callers that send the user UUID directly.
    if (UUID_PATTERN.test(receiverAccountId)) {
      const byId = await supabaseAdmin
        .from("users")
        .select(fields)
        .eq("id", receiverAccountId)
        .maybeSingle();

      if (!byId.error && byId.data) {
        p2pLog("info", "receiver.found_by_uuid", { receiverId: byId.data.id });
        return byId.data;
      }
      if (byId.error) p2pLog("warn", "receiver.uuid_lookup_error", { error: byId.error.message });
    }
  }

  p2pLog("warn", "receiver.not_found");
  return null;
}

export async function POST(req: NextRequest) {
  const requestId = crypto.randomUUID();
  const startedAt = Date.now();
  p2pLog("info", "request.started", { requestId, method: req.method });

  let authResult;
  try {
    authResult = await isAuthenticatedWithRefresh(req);
  } catch (error: any) {
    p2pLog("error", "authentication.check_failed", {
      requestId, error: error?.message,
    });
    return NextResponse.json({ error: "Authentication check failed", requestId }, { status: 500 });
  }
  const { user, newTokens } = authResult;

  if (!user) {
    p2pLog("warn", "request.unauthorized", { requestId });
    return NextResponse.json(
      { error: "Unauthorized", logout: true },
      { status: 401 },
    );
  }

  try {
    const body = await req.json();
    p2pLog("info", "request.authenticated", {
      requestId, userId: user.id, hasRefreshedTokens: Boolean(newTokens),
    });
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
      p2pLog("warn", "validation.sender_mismatch", {
        requestId, authenticatedUserId: user.id, claimedSenderId,
      });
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
      p2pLog("warn", "validation.missing_receiver_or_amount", {
        requestId, hasReceiver: Boolean(receiverIdentifier), hasAmount: amount !== undefined && amount !== null,
      });
      const response = NextResponse.json(
        { error: "receiver and amount are required" },
        { status: 400 },
      );
      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    if (!pin || !/^\d{4}$/.test(String(pin))) {
      p2pLog("warn", "validation.invalid_pin_format", { requestId });
      const response = NextResponse.json(
        { error: "Valid 4-digit transaction PIN is required" },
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
      p2pLog("warn", "validation.invalid_amount", { requestId, amount });
      const response = NextResponse.json(
        { error: "Invalid amount" },
        { status: 400 },
      );
      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    // ─────────────────────────────────────────────────────────────
    // SENDER LOOKUP + PIN LOCK CHECK
    // ─────────────────────────────────────────────────────────────
    const { data: sender, error: senderError } = await supabaseAdmin
      .from("users")
      .select("id, email, wallet_balance, wallet_frozen, wallet_freeze_reason, transaction_pin, pin_attempts, pin_locked_until")
      .eq("id", senderId)
      .single();

    if (senderError || !sender) {
      p2pLog("error", "sender.lookup_failed", {
        requestId, userId: senderId, error: senderError?.message,
      });
      return NextResponse.json({ error: "Sender not found" }, { status: 404 });
    }

    if (sender.wallet_frozen) {
      p2pLog("warn", "sender.wallet_frozen", { requestId, senderId });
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

    // Check if PIN is locked
    if (sender.pin_locked_until && new Date(sender.pin_locked_until) > new Date()) {
      const lockedUntil = new Date(sender.pin_locked_until);
      const minutesLeft = Math.ceil((lockedUntil.getTime() - Date.now()) / 60000);
      return NextResponse.json(
        {
          error: `PIN is locked. Try again in ${minutesLeft} minutes.`,
          locked: true,
        },
        { status: 429 },
      );
    }

    // Validate PIN with bcrypt (same pattern as other working services)
    const plainPin = Array.isArray(pin) ? pin.join("") : pin;
    const isValidPin = sender.transaction_pin
      ? await bcrypt.compare(plainPin, sender.transaction_pin)
      : false;

    if (!isValidPin) {
      const newAttempts = (sender.pin_attempts || 0) + 1;
      
      if (newAttempts >= 3) {
        const lockDuration = 30 * 60 * 1000; // 30 minutes
        
        await supabaseAdmin
          .from("users")
          .update({ 
            pin_attempts: newAttempts,
            pin_locked_until: new Date(Date.now() + lockDuration),
          })
          .eq("id", senderId);

        return NextResponse.json(
          {
            error: `PIN locked due to ${newAttempts} failed attempts. Reset your PIN via email.`,
            locked: true,
          },
          { status: 429 },
        );
      }

      await supabaseAdmin
        .from("users")
        .update({ pin_attempts: newAttempts })
        .eq("id", senderId);

      return NextResponse.json(
        {
          error: `Invalid transaction PIN. ${3 - newAttempts} attempt${3 - newAttempts !== 1 ? "s" : ""} remaining.`,
          remainingAttempts: 3 - newAttempts,
        },
        { status: 401 },
      );
    }

    // Reset PIN attempts on success
    await supabaseAdmin
      .from("users")
      .update({ pin_attempts: 0, pin_locked_until: null })
      .eq("id", senderId);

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
      p2pLog("warn", "receiver.lookup_failed", { requestId });
      return NextResponse.json({ error: "Receiver not found" }, { status: 404 });
    }

    if (sender.id === receiver.id) {
      p2pLog("warn", "validation.self_transfer", { requestId, senderId });
      return NextResponse.json(
        { error: "Cannot transfer to yourself" },
        { status: 400 },
      );
    }

    if (receiver.wallet_frozen) {
      p2pLog("warn", "receiver.wallet_frozen", { requestId, receiverId: receiver.id });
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

    p2pLog("info", "transfer.validated", {
      requestId, transferRef, senderId: sender.id, receiverId: receiver.id,
      amount: parsedAmount, isInvoicePayment, platformFee,
      receiverCreditAmount: parsedAmount - platformFee,
    });

    // ─────────────────────────────────────────────────────────────
    // 1️⃣ DEBIT SENDER — use deduct_wallet_balance with PIN already validated
    // ─────────────────────────────────────────────────────────────
    const debitRef = `P2P_DEBIT_${transferRef}`;
    
    const { data: debitResult, error: debitError } = await supabaseAdmin.rpc(
      "deduct_wallet_balance",
      {
        p_user_id: sender.id,
        p_amount: parsedAmount,
        p_transaction_type: "p2p_transfer",
        p_reference: debitRef,
        p_description: narration || `Transfer to ${receiver.email}`,
        p_pin: null, // PIN already validated with bcrypt above
        p_idempotency_key: `p2p_debit_${transferRef}`,
      },
    );

    if (debitError) {
      p2pLog("error", "debit.rpc_error", {
        requestId, transferRef, senderId: sender.id, error: debitError.message,
      });
      return NextResponse.json(
        { error: "Wallet deduction failed", detail: debitError.message },
        { status: 500 },
      );
    }

    if (!debitResult || debitResult.status !== "OK") {
      p2pLog("warn", "debit.rejected", {
        requestId, transferRef, senderId: sender.id,
        debitStatus: debitResult?.status ?? "EMPTY_RESULT",
      });
      const statusMap: Record<string, string> = {
        INSUFFICIENT_FUNDS: "Insufficient wallet balance",
        INVALID_PIN: "Invalid transaction PIN",
        PIN_LOCKED: "PIN is locked. Try again later or reset it.",
        WALLET_FROZEN: "Your wallet is frozen.",
      };
      const httpStatus = debitResult?.status === "PIN_LOCKED" ? 429 : 400;
      return NextResponse.json(
        {
          error: statusMap[debitResult?.status] || "Transfer failed",
          status: debitResult?.status,
        },
        { status: httpStatus },
      );
    }

    p2pLog("info", "debit.completed", {
      requestId, transferRef, senderId: sender.id,
      senderTransactionId: debitResult.tx_id, newBalance: debitResult.new_balance,
    });

    // Update debit transaction status to success (deduct_wallet_balance creates it as "pending")
    await supabaseAdmin
      .from("transactions")
      .update({ status: "success", updated_at: new Date().toISOString() })
      .eq("id", debitResult.tx_id);

    // ─────────────────────────────────────────────────────────────
    // 2️⃣ CREDIT RECEIVER
    // ─────────────────────────────────────────────────────────────
    const receiverCreditAmount = isInvoicePayment
      ? parsedAmount - platformFee
      : parsedAmount;

    const receiverCreditRef = `${transferRef}_credit`;
    
    // Get receiver's current balance for audit trail
    const { data: receiverData } = await supabaseAdmin
      .from("users")
      .select("wallet_balance")
      .eq("id", receiver.id)
      .single();
    
    const receiverBalanceBefore = receiverData?.wallet_balance ?? 0;
    
    // Create pending receiver transaction
    const { data: receiverTx, error: receiverTxError } = await supabaseAdmin
      .from("transactions")
      .insert({
        user_id: receiver.id,
        type: "p2p_received",
        amount: receiverCreditAmount,
        status: "pending",
        reference: receiverCreditRef,
        description: narration || `Transfer from ${sender.email}`,
      })
      .select("id")
      .single();

    if (receiverTxError || !receiverTx) {
      p2pLog("error", "receiver.transaction_insert_failed", {
        requestId, transferRef, receiverId: receiver.id,
        error: receiverTxError?.message,
      });

      // 🔁 Compensating refund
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
      p2pLog("error", "receiver.credit_failed", {
        requestId, transferRef, receiverId: receiver.id,
        error: creditError?.message, nullResult: creditResult === null,
      });

      // 🔁 Compensating refund
      await compensateRefund({
        userId: sender.id,
        amount: parsedAmount,
        reason: "p2p_transfer_rollback",
        originalRef: transferRef,
      });

      // Mark receiver tx as failed
      await supabaseAdmin
        .from("transactions")
        .update({ status: "failed", updated_at: new Date().toISOString() })
        .eq("id", receiverTx.id);

      return NextResponse.json(
        { error: "Failed to credit receiver. Sender refunded." },
        { status: 500 },
      );
    }

    // Update receiver transaction with balance tracking
    const receiverNewBalance = Number(creditResult);
    await supabaseAdmin
      .from("transactions")
      .update({ 
        status: "success",
        balance_before: receiverBalanceBefore,
        balance_after: receiverNewBalance,
        updated_at: new Date().toISOString()
      })
      .eq("id", receiverTx.id);

    p2pLog("info", "receiver.credit_completed", {
      requestId, transferRef, receiverId: receiver.id,
      newBalance: creditResult,
      balanceBefore: receiverBalanceBefore,
      balanceAfter: receiverNewBalance,
    });

    // ─────────────────────────────────────────────────────────────
    // 3️⃣ PLATFORM FEE (invoice payments only)
    // ─────────────────────────────────────────────────────────────
    if (platformFee > 0) {
      const { error: feeError } = await supabaseAdmin.rpc(
        "mutate_wallet_balance",
        {
          p_user_id: receiver.id,
          p_amount: -platformFee,
          p_reason: "platform_fee_deduction",
          p_idempotency_key: `platform_fee_${transferRef}`,
        },
      );

      if (feeError) {
        p2pLog("error", "platform_fee.deduction_failed", {
          requestId, transferRef, receiverId: receiver.id,
          platformFee, error: feeError.message,
        });
        console.error("[p2p] platform fee deduction failed:", feeError);
      } else {
        p2pLog("info", "platform_fee.deduction_completed", {
          requestId, transferRef, receiverId: receiver.id, platformFee,
        });
      }
    }

    // ─────────────────────────────────────────────────────────────
    // 4️⃣ RESPONSE
    // ─────────────────────────────────────────────────────────────
    const responseData = {
      success: true,
      transfer_reference: transferRef,
      sender_transaction_id: debitResult.tx_id,
      amount_sent: parsedAmount,
      platform_fee: platformFee,
      amount_received: receiverCreditAmount,
      sender_new_balance: debitResult.new_balance,
      receiver_new_balance: creditResult,
    };

    p2pLog("info", "transfer.completed", {
      requestId, transferRef, senderId: sender.id, receiverId: receiver.id,
      amount: parsedAmount, platformFee, durationMs: Date.now() - startedAt,
    });

    if (newTokens) return createAuthResponse(responseData, newTokens);
    return NextResponse.json({ ...responseData, request_id: requestId });
  } catch (err: any) {
    p2pLog("error", "transfer.unhandled_error", {
      requestId, durationMs: Date.now() - startedAt,
      error: err?.message, stack: DEBUG_P2P ? err?.stack : undefined,
    });
    return NextResponse.json(
      { error: "Internal server error", request_id: requestId },
      { status: 500 },
    );
  }
}