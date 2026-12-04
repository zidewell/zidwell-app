// app/api/buy-airtime/route.ts
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import bcrypt from "bcryptjs";

const supabaseAdmin = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export async function POST(req: NextRequest) {
  try {
    const cookieHeader = req.headers.get("cookie") || "";
    if (!cookieHeader.includes("sb-access-token")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const {
      userId,
      network,
      phoneNumber,
      amount,
      pin,
      merchantTxRef: providedRef,
    } = body;

    // Validation
    if (!userId || !network || !phoneNumber || !amount) {
      return NextResponse.json(
        {
          error:
            "userId, network, phoneNumber, and amount are required",
        },
        { status: 400 }
      );
    }

    if (!pin || !/^\d{4}$/.test(String(pin))) {
      return NextResponse.json(
        { error: "Valid 4-digit transaction PIN is required" },
        { status: 400 }
      );
    }

    const parsedAmount = Number(amount);
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      return NextResponse.json({ error: "Invalid amount" }, { status: 400 });
    }

    // Get user with PIN hash for bcrypt validation
    const { data: userData, error: userError } = await supabaseAdmin
      .from("users")
      .select("transaction_pin, pin_attempts, pin_locked_until, wallet_balance")
      .eq("id", userId)
      .single();

    if (userError || !userData) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    // Check if PIN is locked
    if (userData.pin_locked_until && new Date(userData.pin_locked_until) > new Date()) {
      const lockedUntil = new Date(userData.pin_locked_until);
      const minutesLeft = Math.ceil((lockedUntil.getTime() - Date.now()) / 60000);
      return NextResponse.json(
        {
          error: `PIN is locked. Try again in ${minutesLeft} minutes.`,
          locked: true,
        },
        { status: 429 }
      );
    }

    // Validate PIN with bcrypt
    const plainPin = Array.isArray(pin) ? pin.join("") : pin;
    const isValidPin = userData.transaction_pin 
      ? await bcrypt.compare(plainPin, userData.transaction_pin)
      : false;

    if (!isValidPin) {
      const newAttempts = (userData.pin_attempts || 0) + 1;
      const updateData = { pin_attempts: newAttempts };
      
      if (newAttempts >= 3) {
        const lockDuration = 30 * 60 * 1000; // 30 minutes
        updateData.pin_locked_until = new Date(Date.now() + lockDuration);
        
        await supabaseAdmin
          .from("users")
          .update(updateData)
          .eq("id", userId);

        return NextResponse.json(
          {
            error: `PIN locked due to ${newAttempts} failed attempts. Reset your PIN via email.`,
            locked: true,
          },
          { status: 429 }
        );
      }

      await supabaseAdmin
        .from("users")
        .update({ pin_attempts: newAttempts })
        .eq("id", userId);

      return NextResponse.json(
        {
          error: `Invalid transaction PIN. ${3 - newAttempts} attempt${3 - newAttempts !== 1 ? "s" : ""} remaining.`,
          remainingAttempts: 3 - newAttempts,
        },
        { status: 401 }
      );
    }

    // Reset PIN attempts on success
    await supabaseAdmin
      .from("users")
      .update({ pin_attempts: 0, pin_locked_until: null })
      .eq("id", userId);

    // Generate a deterministic, globally-unique merchant ref
    const finalMerchantTxRef =
      providedRef ||
      `AIRTIME_${Date.now()}_${userId.slice(0, 8)}_${Math.random()
        .toString(36)
        .slice(2, 10)}`;

    // 1️⃣ Create pending transaction with balance_before/balance_after
    const balanceBefore = Number(userData.wallet_balance);
    
    const { data: pendingTx, error: txError } = await supabaseAdmin
      .from("transactions")
      .insert({
        user_id: userId,
        type: "airtime",
        amount: parsedAmount,
        status: "pending",
        reference: finalMerchantTxRef,
        description: `Airtime on ${network} for ${phoneNumber}`,
        balance_before: balanceBefore,
        balance_after: balanceBefore - parsedAmount,
      })
      .select("id, balance_before, balance_after")
      .single();

    if (txError || !pendingTx) {
      return NextResponse.json(
        { error: "Failed to create transaction" },
        { status: 500 }
      );
    }

    // 2️⃣ Deduct wallet balance
    const { data: debitResult, error: debitError } = await supabaseAdmin.rpc(
      "mutate_wallet_balance",
      {
        p_user_id: userId,
        p_amount: -parsedAmount,
        p_transaction_id: pendingTx.id,
        p_reason: "airtime_purchase",
        p_idempotency_key: `airtime_${finalMerchantTxRef}`,
      }
    );

    if (debitError || debitResult === null) {
      console.error("Airtime deduction error:", debitError);
      // Mark transaction as failed
      await supabaseAdmin
        .from("transactions")
        .update({ status: "failed", updated_at: new Date().toISOString() })
        .eq("id", pendingTx.id);
      
      return NextResponse.json(
        {
          error: "Transaction failed during processing",
          detail: debitError?.message || "Deduction failed",
        },
        { status: 500 }
      );
    }

    const transactionId = pendingTx.id;

    // 3️⃣ Call Nomba airtime API (pseudocode — replace with your real call)
    try {
      // const nombaResult = await callNombaAirtime({ network, phoneNumber, amount });
      // if (!nombaResult.success) throw new Error(nombaResult.message);

      // 4️⃣ Mark tx success
      await supabaseAdmin
        .from("transactions")
        .update({
          status: "success",
          updated_at: new Date().toISOString(),
        })
        .eq("id", transactionId);

      return NextResponse.json({
        success: true,
        transaction_id: transactionId,
        reference: finalMerchantTxRef,
        new_balance: debitResult,
        balance_before: pendingTx.balance_before,
        balance_after: pendingTx.balance_after,
        message: "Airtime purchase successful",
      });
    } catch (apiError: any) {
      console.error("Airtime provider error:", apiError);

      // 🔁 Refund the user
      const refundBefore = debitResult;
      const refundAfter = refundBefore + parsedAmount;

      const { data: refundTx } = await supabaseAdmin
        .from("transactions")
        .insert({
          user_id: userId,
          type: "refund",
          amount: parsedAmount,
          status: "success",
          reference: `REFUND_${finalMerchantTxRef}`,
          description: `Refund for failed airtime purchase ${finalMerchantTxRef}`,
          balance_before: refundBefore,
          balance_after: refundAfter,
        })
        .select()
        .single();

      if (refundTx) {
        await supabaseAdmin.rpc("mutate_wallet_balance", {
          p_user_id: userId,
          p_amount: parsedAmount,
          p_transaction_id: refundTx.id,
          p_reason: "airtime_provider_failure_refund",
          p_idempotency_key: `airtime_refund_${finalMerchantTxRef}`,
        });
      }

      await supabaseAdmin
        .from("transactions")
        .update({
          status: "failed",
          external_response: { error: apiError.message },
          updated_at: new Date().toISOString(),
        })
        .eq("id", transactionId);

      return NextResponse.json(
        { error: "Airtime provider failed. Refunded.", detail: apiError.message },
        { status: 502 }
      );
    }
  } catch (err: any) {
    console.error("Airtime route error:", err);
    return NextResponse.json(
      { error: "Internal server error", detail: err?.message },
      { status: 500 }
    );
  }
}