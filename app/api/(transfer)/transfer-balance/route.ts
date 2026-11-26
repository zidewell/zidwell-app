import { NextRequest, NextResponse } from "next/server";
import { getNombaToken } from "@/lib/nomba";
import { createClient } from "@supabase/supabase-js";
import bcrypt from "bcryptjs";
import {
  isAuthenticatedWithRefresh,
  createAuthResponse,
} from "@/lib/auth-check-api";
import { sendPinResetEmail } from "@/lib/email/pin-reset";
import {
  sendWithdrawalEmail,
  generateTransferReceipt,
} from "../../webhook/helpers/email-helpers";
import {
  calculateFees,
  checkTransferLimits,
  type AccountTier,
} from "@/lib/fee";
import { upsertSavedBankAccount } from "@/lib/saved-accounts";
import {
  getKycAccess,
  kycAccessErrorBody,
} from "@/lib/kyc/access";

export async function POST(req: NextRequest) {
  const { user, newTokens } = await isAuthenticatedWithRefresh(req);

  if (!user) {
    return NextResponse.json(
      { error: "Please login to access transactions", logout: true },
      { status: 401 },
    );
  }

  const supabase = createClient(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  );

  try {
    const {
      userId,
      senderName,
      senderAccountNumber,
      senderBankName,
      amount,
      accountNumber,
      accountName,
      bankName,
      bankCode,
      narration,
      pin,
      category,
      categoryId,
    } = await req.json();

    if (userId !== user.id) {
      console.error(`User ID mismatch: ${userId} vs ${user.id}`);
      return NextResponse.json(
        { error: "Unauthorized: User ID mismatch" },
        { status: 403 },
      );
    }

    if (
      !userId ||
      !pin ||
      !amount ||
      amount < 100 ||
      !accountNumber ||
      !accountName ||
      !bankCode ||
      !bankName
    ) {
      return NextResponse.json(
        { message: "Missing or invalid required fields" },
        { status: 400 },
      );
    }

    const { data: userData, error: userError } = await supabase
      .from("users")
      .select(
        "id, transaction_pin, wallet_balance, pin_attempts, pin_locked_until, email, first_name, last_name, full_name, account_tier, custom_outflow_percent, custom_outflow_min , wallet_frozen,wallet_freeze_reason",
      )
      .eq("id", userId)
      .single();

    if (userError || !userData) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    if (userData.wallet_frozen) {
      const response = NextResponse.json(
        {
          message:
            userData.wallet_freeze_reason ||
            "Your wallet is frozen. Please contact support.",
          walletFrozen: true,
        },
        { status: 403 },
      );
      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    // ─── KYC + new-business activation gates ───
    const access = await getKycAccess(userId);
    if (!access.verified) {
      const response = NextResponse.json(kycAccessErrorBody(access), {
        status: 403,
      });
      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    if (access.activationRequired && !access.activationPaid) {
      const response = NextResponse.json(
        {
          message: `Activate your business account first. Deposit ₦${access.activationMinDeposit.toLocaleString()} or more to your virtual account — ₦${access.activationFee.toLocaleString()} is deducted as a one-time activation fee.`,
          code: "ACTIVATION_REQUIRED",
          activationRequired: true,
          activationFee: access.activationFee,
          activationMinDeposit: access.activationMinDeposit,
        },
        { status: 409 },
      );
      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    if (
      userData.pin_locked_until &&
      new Date(userData.pin_locked_until) > new Date()
    ) {
      const lockedUntil = new Date(userData.pin_locked_until);
      const minutesLeft = Math.ceil(
        (lockedUntil.getTime() - Date.now()) / 60000,
      );

      const response = NextResponse.json(
        {
          message: `PIN is locked due to multiple failed attempts. Please try again in ${minutesLeft} minutes or reset your PIN via email.`,
          locked: true,
          lockedUntil: userData.pin_locked_until,
        },
        { status: 401 },
      );

      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    const plainPin = Array.isArray(pin) ? pin.join("") : pin;
    const isValid = await bcrypt.compare(plainPin, userData.transaction_pin);

    if (!isValid) {
      const newAttempts = (userData.pin_attempts || 0) + 1;
      const updateData: any = { pin_attempts: newAttempts };
      let shouldSendEmail = false;

      if (newAttempts >= 3) {
        const lockDuration = 30 * 60 * 1000;
        updateData.pin_locked_until = new Date(Date.now() + lockDuration);
        const resetToken = crypto.randomUUID();
        const tokenExpiry = new Date(Date.now() + 60 * 60 * 1000);
        updateData.pin_reset_token = resetToken;
        updateData.pin_reset_token_expires = tokenExpiry;
        shouldSendEmail = true;
      }

      await supabase.from("users").update(updateData).eq("id", userId);

      if (shouldSendEmail && userData.email) {
        const userName =
          userData.first_name && userData.last_name
            ? `${userData.first_name} ${userData.last_name}`
            : undefined;

        await sendPinResetEmail(
          userData.email,
          updateData.pin_reset_token,
          userId,
          userName,
        );

        const response = NextResponse.json(
          {
            message: `PIN locked due to ${newAttempts} failed attempts. A reset link has been sent to your email.`,
            locked: true,
            remainingAttempts: 0,
            resetEmailSent: true,
          },
          { status: 401 },
        );

        if (newTokens)
          return createAuthResponse(await response.json(), newTokens);
        return response;
      }

      const remainingAttempts = 3 - newAttempts;
      const response = NextResponse.json(
        {
          message: `Invalid transaction PIN. ${remainingAttempts} attempt${
            remainingAttempts !== 1 ? "s" : ""
          } remaining before PIN is locked.`,
          remainingAttempts,
          attempts: newAttempts,
        },
        { status: 401 },
      );

      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    await supabase
      .from("users")
      .update({
        pin_attempts: 0,
        pin_locked_until: null,
        pin_reset_token: null,
        pin_reset_token_expires: null,
      })
      .eq("id", userId);

    const tier: AccountTier =
      (userData.account_tier as AccountTier) || "tier_3";

    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const { data: todayTx, error: todayError } = await supabase
      .from("transactions")
      .select("amount, status")
      .eq("user_id", userId)
      .eq("type", "withdrawal")
      .in("status", ["success", "processing", "pending"])
      .gte("created_at", startOfDay.toISOString());

    if (todayError) {
      console.error("❌ Failed to fetch today's transactions:", todayError);
      const response = NextResponse.json(
        { message: "Could not verify daily transfer limit. Please try again." },
        { status: 500 },
      );
      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    const dailyTotalSoFar = (todayTx || []).reduce(
      (sum, t) => sum + Number(t.amount || 0),
      0,
    );

    const limitCheck = checkTransferLimits(
      Number(amount),
      tier,
      dailyTotalSoFar,
    );

    if (!limitCheck.allowed) {
      console.log(
        `🚫 Limit exceeded for user ${userId} (${tier}): ${limitCheck.reason}`,
      );
      const response = NextResponse.json(
        {
          message: limitCheck.reason,
          limitExceeded: true,
          tier,
          perTransferLimit: limitCheck.perTransferLimit,
          dailyLimit: limitCheck.dailyLimit,
          dailyUsed: limitCheck.dailyUsed,
          dailyRemaining: limitCheck.dailyRemaining,
        },
        { status: 400 },
      );
      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    const feeResult = calculateFees(
      Number(amount),
      "transfer",
      "bank_transfer",
      tier,
      "outflow",
      {
        custom_outflow_percent: userData.custom_outflow_percent,
        custom_outflow_min: userData.custom_outflow_min,
      },
    );

    const serverFee = feeResult.totalFee;
    const totalDeduction = feeResult.totalDebit;

    console.log(
      `💰 Fee calc for user ${userId} (${tier}${
        feeResult.usedCustomRate ? " + custom rate" : ""
      }): amount=₦${amount}, fee=₦${serverFee}, total=₦${totalDeduction} [${
        feeResult.feeLabel
      }]`,
    );

    if (userData.wallet_balance < totalDeduction) {
      const response = NextResponse.json(
        {
          message: "Insufficient wallet balance (including fees)",
          walletBalance: userData.wallet_balance,
          required: totalDeduction,
          fee: serverFee,
        },
        { status: 400 },
      );
      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    const token = await getNombaToken();
    if (!token) {
      const response = NextResponse.json(
        { message: "Unable to process transfer at this time" },
        { status: 503 },
      );
      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    const merchantTxRef = `WD_${Date.now()}_${userId.slice(0, 8)}`;

    const pendingMetadata = {
      initiated_at: new Date().toISOString(),
      initiated_by: userId,
      merchant_tx_ref: merchantTxRef,
      recipient_name: accountName,
      recipient_account: accountNumber,
      recipient_bank: bankName,
      recipient_bank_code: bankCode,
      sender_name: senderName || userData.full_name || null,
      sender_account: senderAccountNumber || null,
      sender_bank: senderBankName || null,
      narration: narration || "N/A",
      requested_amount: Number(amount),
      requested_fee: serverFee,
      total_deduction: totalDeduction,
      category: category || null,
      category_id: categoryId || null,
      account_tier: tier,
      transfer_direction: "outflow",
      fee_label: feeResult.feeLabel,
      nomba_fee: feeResult.nombaFee,
      app_fee: feeResult.appFee,
      used_custom_rate: feeResult.usedCustomRate,
      custom_outflow_percent: userData.custom_outflow_percent ?? null,
      custom_outflow_min: userData.custom_outflow_min ?? null,
      daily_total_before: dailyTotalSoFar,
      daily_total_after: dailyTotalSoFar + Number(amount),
      daily_limit: limitCheck.dailyLimit,
      per_transfer_limit: limitCheck.perTransferLimit,
    };

    // ============================================================
    // BUG FIX #1: set `reference` on insert so it always exists
    // ============================================================
    const { data: pendingTx, error: txError } = await supabase
      .from("transactions")
      .insert({
        user_id: userId,
        type: "withdrawal",
        sender: {
          name: senderName,
          accountNumber: senderAccountNumber,
          bankName: senderBankName,
        },
        receiver: {
          name: accountName,
          accountNumber,
          bankName,
        },
        amount: Number(amount),
        fee: serverFee,
        total_deduction: totalDeduction,
        status: "pending",
        reference: merchantTxRef, // ✅ SET NOW
        narration: narration || "N/A",
        merchant_tx_ref: merchantTxRef,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        category: category || null,
        category_id: categoryId || null,
        metadata: pendingMetadata,
      })
      .select("*")
      .single();

    if (txError || !pendingTx) {
      console.error("Transaction creation error:", txError);
      const response = NextResponse.json(
        { error: "Could not create transaction record" },
        { status: 500 },
      );
      if (newTokens) return createAuthResponse(await response.json(), newTokens);
      return response;
    }

    console.log(
      `📝 Created pending transaction ${pendingTx.id} for user ${userId} (${tier})`,
    );

    const nombaResponse = await fetch(
      `${process.env.NOMBA_URL}/v1/transfers/bank`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          accountId: process.env.NOMBA_ACCOUNT_ID!,
        },
        body: JSON.stringify({
          amount: Number(amount),
          accountNumber,
          accountName,
          bankCode,
          senderName,
          merchantTxRef,
          narration,
        }),
      },
    );

    const nombaData = await nombaResponse.json();
    console.log("📤 Nomba response:", {
      status: nombaResponse.status,
      merchantTxRef,
      nombaId: nombaData?.data?.id,
      nombaStatus: nombaData?.data?.status,
    });

    // ============================================================
    // BUG FIX #2: Nomba sends UPPERCASE "SUCCESS" — normalize
    // ============================================================
    const nombaStatusUpper = String(
      nombaData?.data?.status || "",
    ).toUpperCase();
    const isSuccess =
      nombaResponse.ok && nombaStatusUpper === "SUCCESS";
    const finalStatus = isSuccess ? "success" : "processing";
    const nombaTransactionId = nombaData?.data?.id || null;

    // ============================================================
    // BUG FIX #3: Deduct wallet ATOMICALLY before/with status update
    //             so no retroactive-deduction path is needed
    // ============================================================
    let deductedNewBalance: number | null = null;

    if (isSuccess) {
      const { data: newBalance, error: deductError } = await supabase.rpc(
        "mutate_wallet_balance",
        {
          p_user_id: userId,
          p_amount: -totalDeduction,
          p_transaction_id: pendingTx.id,
          p_reason: "withdrawal_immediate_success",
          p_idempotency_key: `withdrawal_deduct_${pendingTx.id}`,
        },
      );

      if (deductError) {
        console.error(
          "❌ CRITICAL: Wallet deduction failed after Nomba succeeded:",
          deductError,
        );

        // Nomba already sent money — user MUST be debited or you lose funds.
        // Fall back to a direct balance update (still bounded by user's row).
        const { data: freshUser } = await supabase
          .from("users")
          .select("wallet_balance")
          .eq("id", userId)
          .single();

        if (freshUser) {
          const before = Number(freshUser.wallet_balance);
          const after = before - totalDeduction;

          await supabase
            .from("users")
            .update({
              wallet_balance: after,
              wallet_updated_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            })
            .eq("id", userId);

          await supabase
            .from("transactions")
            .update({
              balance_before: before,
              balance_after: after,
              deducted_at: new Date().toISOString(),
            })
            .eq("id", pendingTx.id);

          deductedNewBalance = after;
          console.log(
            `✅ Fallback deduction applied: ₦${before} → ₦${after}`,
          );
        }
      } else {
        deductedNewBalance = newBalance as number;
        console.log(
          `✅ Deducted ₦${totalDeduction} — new balance ₦${deductedNewBalance}`,
        );
      }
    }

    // ============================================================
    // Persist Nomba response, status, reference
    // ============================================================
    const externalResponse = {
      nomba_request: nombaData,
      requested_at: new Date().toISOString(),
      merchant_tx_ref: merchantTxRef,
      nomba_transaction_id: nombaTransactionId,
      nomba_fee: feeResult.nombaFee,
      finalized_at: isSuccess ? new Date().toISOString() : undefined,
    };

    await supabase
      .from("transactions")
      .update({
        status: finalStatus,
        description: `Transfer of ₦${amount} to ${accountName}`,
        reference: nombaTransactionId || merchantTxRef, // ✅ always set
        metadata: {
          ...pendingMetadata,
          nomba_status: nombaData?.data?.status || null,
          nomba_description: nombaData?.description || null,
          nomba_requested_at: new Date().toISOString(),
        },
        external_response: externalResponse,
        updated_at: new Date().toISOString(),
      })
      .eq("id", pendingTx.id);

    // ============================================================
    // Post-success side effects (email, receipt, saved account)
    // ============================================================
    if (isSuccess) {
      const receiptHtml = generateTransferReceipt({
        transactionId: pendingTx.id,
        amount: Number(amount),
        date: new Date().toISOString(),
        recipientName: accountName,
        recipientAccount: accountNumber,
        recipientBank: bankName,
        senderName: senderName || userData.full_name || "Zidwell User",
        senderAccount: senderAccountNumber,
        narration: narration || "N/A",
        fee: serverFee,
        type: "bank_transfer",
      });

      if (receiptHtml && receiptHtml.length > 0) {
        console.log(
          `📧 Sending withdrawal email with PDF receipt for transaction ${pendingTx.id}`,
        );
        await sendWithdrawalEmail(
          userId,
          "success",
          Number(amount),
          accountName,
          accountNumber,
          bankName,
          pendingTx.id,
          undefined,
          serverFee,
          receiptHtml,
        ).catch((err) =>
          console.error("Failed to send withdrawal email:", err),
        );
      } else {
        console.warn(
          `⚠️ No receipt HTML generated for transaction ${pendingTx.id}`,
        );
        await sendWithdrawalEmail(
          userId,
          "success",
          Number(amount),
          accountName,
          accountNumber,
          bankName,
          pendingTx.id,
          undefined,
          serverFee,
        ).catch((err) =>
          console.error("Failed to send withdrawal email:", err),
        );
      }

      try {
        await upsertSavedBankAccount(
          supabase,
          userId,
          {
            account_number: accountNumber,
            account_name: accountName,
            bank_code: bankCode,
            bank_name: bankName,
          },
          { autoSaved: true },
        );
        console.log(
          `💾 Auto-saved bank beneficiary ${accountNumber} for user ${userId}`,
        );
      } catch (saveErr) {
        console.error(
          "Auto-save bank beneficiary failed (non-fatal):",
          saveErr,
        );
      }
    }

    const responseData = {
      message: isSuccess
        ? "Transfer completed successfully."
        : "Transfer initiated. Processing...",
      transactionId: pendingTx.id,
      merchantTxRef,
      status: finalStatus,
      requiresPolling: !isSuccess,
      fee: serverFee,
      totalDeduction,
      tier,
      usedCustomRate: feeResult.usedCustomRate,
      category: category || null,
      ...(isSuccess &&
        nombaTransactionId && { reference: nombaTransactionId }),
    };

    if (newTokens) return createAuthResponse(responseData, newTokens);
    return NextResponse.json(responseData);
  } catch (error: any) {
    console.error("Withdraw API error:", error);

    const response = NextResponse.json(
      { error: "Server error: " + (error.message || error.description) },
      { status: 500 },
    );

    if ((error as any).newTokens) {
      return createAuthResponse(
        await response.json(),
        (error as any).newTokens,
      );
    }

    return response;
  }
}
