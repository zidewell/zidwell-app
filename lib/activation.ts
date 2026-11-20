// lib/activation.ts
import { getSupabaseAdmin } from "@/lib/supabase-admin";

export const ACTIVATION_FEE = 1000;
export const ACTIVATION_MIN_FUNDING = 2000;

export interface ActivationResult {
  ok: boolean;
  activated?: boolean;
  reason?: string;
  newBalance?: number;
  feeCharged?: number;
  alreadyClaimed?: boolean;
}

const debug = (label: string, data?: any) =>
  console.log(`[activation] ${label}`, data ?? "");

/**
 * Predicate — is this user in scope for the ₦1,000 activation fee?
 * Only NEW, CAC-verified registered business users. Existing users
 * (kyc_cohort='existing') are grandfathered in, and unregistered businesses
 * (is_business_registered=false) are exempt.
 */
export function activationRequired(
  user: {
    purpose?: string | null;
    is_business_registered?: boolean | null;
    kyc_cohort?: string | null;
    activation_paid?: boolean | null;
  },
  business?: { cac_verified?: boolean | null } | null,
): boolean {
  return (
    user?.purpose === "business" &&
    user?.is_business_registered === true &&
    user?.kyc_cohort === "new" &&
    user?.activation_paid !== true &&
    business?.cac_verified === true
  );
}

/**
 * If a previous attempt debited the fee but stopped before flipping
 * `activation_paid`, the claim is deliberately left in place. A retry must
 * finalise that activation instead of reporting "already being processed"
 * forever. A still-pending fee transaction is replayed with the same
 * idempotency key, so the wallet is never charged twice.
 */
async function reconcileStuckActivation(
  supabase: any,
  userId: string,
  activationReference: string | null | undefined,
  walletBalance: unknown,
): Promise<ActivationResult | null> {
  if (!activationReference) return null;

  const feeReference = `ACT-${activationReference}`;
  const { data: feeTx, error: feeErr } = await supabase
    .from("transactions")
    .select("id, status, reference")
    .eq("user_id", userId)
    .eq("type", "activation_fee")
    .eq("reference", feeReference)
    .maybeSingle();

  if (feeErr) {
    debug("Activation reconciliation lookup failed", feeErr);
    return null;
  }

  if (!feeTx) {
    // No fee row yet: another request may be between the claim and the insert.
    return {
      ok: true,
      activated: false,
      alreadyClaimed: true,
      reason: "Activation is already being processed.",
    };
  }

  if (feeTx.status === "failed") {
    // A failed debit must not hold the claim hostage.
    await supabase
      .from("users")
      .update({ activation_reference: null })
      .eq("id", userId)
      .eq("activation_reference", activationReference);
    return null;
  }

  let finalBalance = Number(walletBalance);

  if (feeTx.status !== "success") {
    // Replay the idempotent debit against the same transaction id.
    const { data: replayBalance, error: replayErr } = await supabase.rpc(
      "mutate_wallet_balance",
      {
        p_user_id: userId,
        p_amount: -ACTIVATION_FEE,
        p_transaction_id: feeTx.id,
        p_reason: "business_activation_fee",
        p_idempotency_key: `activation_fee_${userId}`,
        p_bypass_freeze: false,
      },
    );

    if (replayErr) {
      console.error("[activation] Reconciliation debit replay failed:", replayErr);
      return {
        ok: false,
        reason:
          "We couldn't finalize your activation fee. Contact support with reference " +
          feeReference,
      };
    }

    finalBalance = Number(replayBalance);
    await supabase
      .from("transactions")
      .update({ status: "success" })
      .eq("id", feeTx.id);
  }

  const { error: flipErr } = await supabase
    .from("users")
    .update({
      activation_paid: true,
      activated_at: new Date().toISOString(),
    })
    .eq("id", userId)
    .or("activation_paid.is.null,activation_paid.eq.false");

  if (flipErr) {
    console.error("[activation] Reconciliation flip failed:", flipErr);
    return {
      ok: false,
      reason:
        "Your activation fee was charged but we couldn't finalize activation. Contact support with reference " +
        feeReference,
    };
  }

  debug("Reconciled a previously debited activation", { feeReference });
  return {
    ok: true,
    activated: true,
    newBalance: finalBalance,
    feeCharged: ACTIVATION_FEE,
    reason: "Activation fee was already charged; activation finalized.",
  };
}

/**
 * Charge the ₦1,000 activation fee.
 *
 * Triggered when a qualifying deposit (≥ ACTIVATION_MIN_FUNDING) lands.
 * Idempotent via an atomic claim on users.activation_reference:
 * the first caller flips it from NULL → nombaTxId; every later caller
 * sees a non-NULL value and exits without touching the wallet.
 *
 * Uses mutate_wallet_balance (6-param, freeze-aware, row-locked) so:
 *   - concurrent calls can't double-debit
 *   - wallet_frozen blocks the debit (admin can halt a user mid-flow)
 *   - balance_before/after are written atomically on the tx row
 */
export async function processActivation(params: {
  userId: string;
  depositAmount: number;
  depositTxId?: string;
  nombaTxId?: string;
  inflowReference?: string;
  inflowChannel?: string;
  inflowSender?: Record<string, any>;
}): Promise<ActivationResult> {
  const supabase = getSupabaseAdmin() as any;

  debug("Processing activation for", {
    userId: params.userId,
    depositAmount: params.depositAmount,
    nombaTxId: params.nombaTxId,
  });

  // ─── 1. Threshold on the DEPOSIT amount, not the balance ───
  if (Number(params.depositAmount) < ACTIVATION_MIN_FUNDING) {
    debug("Deposit below activation minimum", {
      depositAmount: params.depositAmount,
      minimum: ACTIVATION_MIN_FUNDING,
    });
    return {
      ok: true,
      activated: false,
      reason: `Deposit was below the ₦${ACTIVATION_MIN_FUNDING.toLocaleString()} activation threshold.`,
    };
  }

  // ─── 2. Load user + check predicate ───
  const { data: user, error: userErr } = await supabase
    .from("users")
    .select(
      "id, wallet_balance, activation_paid, activation_reference, purpose, is_business_registered, kyc_cohort",
    )
    .eq("id", params.userId)
    .single();

  if (userErr || !user) {
    debug("User not found", userErr);
    return { ok: false, reason: "User not found" };
  }

  if (user.activation_paid) {
    debug("Already activated — no-op");
    return {
      ok: true,
      activated: true,
      reason: "Already activated",
      newBalance: Number(user.wallet_balance),
    };
  }

  // A previous attempt may have debited successfully but failed to flip the
  // activation flag. Finalise it before deciding the claim is still in flight.
  const reconciled = await reconcileStuckActivation(
    supabase,
    params.userId,
    user.activation_reference,
    user.wallet_balance,
  );
  if (reconciled) return reconciled;

  // ─── 2b. CAC must actually be verified before charging ───
  const { data: business, error: businessErr } = await supabase
    .from("businesses")
    .select("cac_verified")
    .eq("user_id", params.userId)
    .maybeSingle();

  if (businessErr) {
    debug("CAC lookup failed", businessErr);
    return { ok: false, reason: "We couldn't verify your business record." };
  }

  if (!activationRequired(user, business)) {
    debug("Activation not required for this user", {
      purpose: user.purpose,
      is_business_registered: user.is_business_registered,
      kyc_cohort: user.kyc_cohort,
      cac_verified: business?.cac_verified,
    });
    return {
      ok: true,
      activated: false,
      reason: !business?.cac_verified
        ? "Complete CAC verification before activating your account."
        : "Activation is not required for this account.",
    };
  }

  // ─── 3. Atomic claim — only one caller wins ───
  const claimToken =
    params.nombaTxId || `act_${params.userId}_${Date.now()}`;

  const { data: claimed, error: claimErr } = await supabase
    .from("users")
    .update({ activation_reference: claimToken })
    .eq("id", params.userId)
    .is("activation_reference", null)
    .or("activation_paid.is.null,activation_paid.eq.false")
    .select("id")
    .maybeSingle();

  if (claimErr) {
    debug("Claim failed", claimErr);
    return { ok: false, reason: "Failed to claim activation" };
  }
  if (!claimed) {
    debug("Claim lost — already claimed by another request");
    return {
      ok: true,
      activated: false,
      alreadyClaimed: true,
      reason: "Activation is already being processed.",
    };
  }

  // ─── 4. Re-read balance AFTER the claim (another deposit may have landed) ───
  const { data: fresh } = await supabase
    .from("users")
    .select("wallet_balance, wallet_frozen")
    .eq("id", params.userId)
    .single();

  const balanceNow = Number(fresh?.wallet_balance ?? 0);

  if (balanceNow < ACTIVATION_FEE) {
    // Can't charge — release the claim so a later deposit can retry
    await supabase
      .from("users")
      .update({ activation_reference: null })
      .eq("id", params.userId)
      .eq("activation_reference", claimToken);
    debug("Insufficient balance after inflow fee — released claim", {
      balanceNow,
      fee: ACTIVATION_FEE,
    });
    return {
      ok: true,
      activated: false,
      reason: `Your wallet balance after fees is ₦${balanceNow.toLocaleString()}, which is below the ₦${ACTIVATION_FEE.toLocaleString()} activation fee. Please deposit a bit more.`,
    };
  }

  // ─── 5. Insert the activation_fee tx row (pending) ───
  const activationRef = `ACT-${claimToken}`;

  const { data: actTx, error: txErr } = await supabase
    .from("transactions")
    .insert({
      user_id: params.userId,
      type: "activation_fee",
      amount: ACTIVATION_FEE,
      fee: 0,
      net_amount: ACTIVATION_FEE,
      gross_amount: ACTIVATION_FEE,
      status: "pending",
      reference: activationRef,
      narration: "Account activation fee",
      description: "One-time fee to activate your Zidwell business account",
      provider: "nomba",
      category: "fee",
      channel: "activation",
      metadata: {
        nomba_transaction_id: params.nombaTxId || null,
        deposit_tx_id: params.depositTxId || null,
        deposit_amount: params.depositAmount,
        inflow_reference: params.inflowReference || null,
        inflow_channel: params.inflowChannel || "virtual_account",
        inflow_sender: params.inflowSender || null,
      },
    })
    .select("id")
    .single();

  if (txErr || !actTx) {
    console.error("[activation] Tx insert failed:", txErr);
    await supabase
      .from("users")
      .update({ activation_reference: null })
      .eq("id", params.userId)
      .eq("activation_reference", claimToken);
    return { ok: false, reason: "Failed to record activation fee" };
  }

  // ─── 6. Debit via the 6-param RPC (row-locked + freeze-aware) ───
  const { data: newBalance, error: debitErr } = await supabase.rpc(
    "mutate_wallet_balance",
    {
      p_user_id: params.userId,
      p_amount: -ACTIVATION_FEE,
      p_transaction_id: actTx.id,
      p_reason: "business_activation_fee",
      p_idempotency_key: `activation_fee_${params.userId}`,
      p_bypass_freeze: false,
    },
  );

  if (debitErr) {
    console.error("[activation] Debit failed:", debitErr);
    await supabase
      .from("transactions")
      .update({
        status: "failed",
        metadata: {
          error: debitErr.message,
          failed_at: new Date().toISOString(),
        },
      })
      .eq("id", actTx.id);
    // Release the claim so a retry can happen later
    await supabase
      .from("users")
      .update({ activation_reference: null })
      .eq("id", params.userId)
      .eq("activation_reference", claimToken);
    return { ok: false, reason: `Failed to debit activation fee: ${debitErr.message}` };
  }

  // ─── 7. Flip activation_paid + activated_at ───
  const { error: flipErr } = await supabase
    .from("users")
    .update({
      activation_paid: true,
      activated_at: new Date().toISOString(),
    })
    .eq("id", params.userId);

  if (flipErr) {
    console.error(
      "[activation] CRITICAL: fee debited but activation_paid flip failed:",
      flipErr,
    );
    // Fee was debited — leave activation_reference set so support can reconcile.
    // Mark tx success so accounting is consistent.
    await supabase
      .from("transactions")
      .update({ status: "success" })
      .eq("id", actTx.id);
    return {
      ok: false,
      reason:
        "Your activation fee was charged but we couldn't finalize activation. Contact support with reference " +
        activationRef,
    };
  }

  // ─── 8. Mark the tx successful ───
  await supabase
    .from("transactions")
    .update({ status: "success" })
    .eq("id", actTx.id);

  debug("Activation successful", {
    newBalance,
    activationRef,
  });

  return {
    ok: true,
    activated: true,
    newBalance: Number(newBalance),
    feeCharged: ACTIVATION_FEE,
  };
}