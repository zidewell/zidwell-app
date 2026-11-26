// lib/activation.ts
import { getSupabaseAdmin } from "@/lib/supabase-admin";

export const ACTIVATION_FEE_NEW = 1000;
export const ACTIVATION_MIN_FUNDING_NEW = 2000;
export const ACTIVATION_FEE_EXISTING = 500;
export const ACTIVATION_MIN_FUNDING_EXISTING = 1500;

// Backward-compatible defaults (new cohort).
export const ACTIVATION_FEE = ACTIVATION_FEE_NEW;
export const ACTIVATION_MIN_FUNDING = ACTIVATION_MIN_FUNDING_NEW;

export type ActivationTerms = {
  fee: number;
  minFunding: number;
  cohort: "new" | "existing";
};

export function getActivationTerms(user: {
  kyc_cohort?: string | null;
} | null | undefined): ActivationTerms {
  if (user?.kyc_cohort === "existing") {
    return {
      fee: ACTIVATION_FEE_EXISTING,
      minFunding: ACTIVATION_MIN_FUNDING_EXISTING,
      cohort: "existing",
    };
  }

  return {
    fee: ACTIVATION_FEE_NEW,
    minFunding: ACTIVATION_MIN_FUNDING_NEW,
    cohort: "new",
  };
}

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
 * Predicate — is this user in scope for a one-time business activation fee?
 * CAC-verified registered business users in new/existing cohorts who haven't paid.
 * New cohort: ₦1,000 (>= ₦2,000 deposit). Existing cohort: ₦500 (>= ₦1,500 deposit).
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
  const cohort = user?.kyc_cohort;
  const eligibleCohort = cohort === "new" || cohort === "existing";

  return (
    user?.purpose === "business" &&
    user?.is_business_registered === true &&
    eligibleCohort &&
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
  terms: ActivationTerms,
): Promise<ActivationResult | null> {
  if (!activationReference) return null;

  const feeReference = `ACT-${activationReference}`;
  const { data: feeTx, error: feeErr } = await supabase
    .from("transactions")
    .select("id, status, reference, amount")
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
  const feeAmount = Number(feeTx.amount) > 0 ? Number(feeTx.amount) : terms.fee;

  if (feeTx.status !== "success") {
    // Replay the idempotent debit against the same transaction id.
    const { data: replayBalance, error: replayErr } = await supabase.rpc(
      "mutate_wallet_balance",
      {
        p_user_id: userId,
        p_amount: -feeAmount,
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
    feeCharged: feeAmount,
    reason: "Activation fee was already charged; activation finalized.",
  };
}

/**
 * Charge the one-time business activation fee.
 *
 * Triggered when a qualifying deposit lands (>= cohort min funding).
 * Existing cohort: ₦500 / ₦1,500 min. New cohort: ₦1,000 / ₦2,000 min.
 * Idempotent via an atomic claim on users.activation_reference.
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

  const terms = getActivationTerms(user);

  // ─── 1. Threshold on the DEPOSIT amount, not the balance ───
  if (Number(params.depositAmount) < terms.minFunding) {
    debug("Deposit below activation minimum", {
      depositAmount: params.depositAmount,
      minimum: terms.minFunding,
      cohort: terms.cohort,
    });
    return {
      ok: true,
      activated: false,
      reason: `Deposit was below the ₦${terms.minFunding.toLocaleString()} activation threshold.`,
    };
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
    terms,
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

  if (balanceNow < terms.fee) {
    // Can't charge — release the claim so a later deposit can retry
    await supabase
      .from("users")
      .update({ activation_reference: null })
      .eq("id", params.userId)
      .eq("activation_reference", claimToken);
    debug("Insufficient balance after inflow fee — released claim", {
      balanceNow,
      fee: terms.fee,
      cohort: terms.cohort,
    });
    return {
      ok: true,
      activated: false,
      reason: `Your wallet balance after fees is ₦${balanceNow.toLocaleString()}, which is below the ₦${terms.fee.toLocaleString()} activation fee. Please deposit a bit more.`,
    };
  }

  // ─── 5. Insert the activation_fee tx row (pending) ───
  const activationRef = `ACT-${claimToken}`;

  const { data: actTx, error: txErr } = await supabase
    .from("transactions")
    .insert({
      user_id: params.userId,
      type: "activation_fee",
      amount: terms.fee,
      fee: 0,
      net_amount: terms.fee,
      gross_amount: terms.fee,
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
        activation_fee: terms.fee,
        activation_min_funding: terms.minFunding,
        activation_cohort: terms.cohort,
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
      p_amount: -terms.fee,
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
    fee: terms.fee,
    cohort: terms.cohort,
  });

  return {
    ok: true,
    activated: true,
    newBalance: Number(newBalance),
    feeCharged: terms.fee,
  };
}