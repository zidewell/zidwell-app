# Corrected files

## lib\kyc\status.ts

```ts
// lib/kyc/status.ts
// Single source of truth for "where is this user in verification?".
// Computed from the database every time. The client never decides the next step.
//
// Two paths, one machine:
//   NEW user        profile -> identity -> PIN -> (CAC if registered business) -> account is created
//   EXISTING user   profile -> identity -> (CAC if business account)           -> done. NO account creation.
//   ("existing" = users.kyc_cohort = 'existing', set once by the migration)
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { kycMode } from "@/lib/kyc/mode";
import {
  activationRequired,
  ACTIVATION_FEE,
  ACTIVATION_MIN_FUNDING,
} from "@/lib/activation";

// Profile collection is split into real, individually-saved verification steps,
// exactly like identity / PIN / CAC. Each step is persisted as soon as the user
// answers it, and the server decides what comes next.
export type StepKey =
  | "profile_region"
  | "profile_purpose"
  | "profile_business"
  | "profile_preferences"
  | "identity"
  | "pin"
  | "business"
  | "account";
export type StepState = "done" | "todo" | "locked" | "skipped" | "review";

export async function getKycStatus(userId: string) {
  const db = getSupabaseAdmin() as any;

  const { data: u } = await db
    .from("users")
    .select(
      "identity_verified, verification_status, pin_set, bank_account_number, purpose, is_business_registered, has_business_account_pro, region, heard_from, attractions, kyc_cohort, activation_paid",
    )
    .eq("id", userId)
    .single();

  const { data: biz } = await db
    .from("businesses")
    .select(
      "cac_verified, verification_status, business_name, signup_business_name, business_type, team_size, is_registered",
    )
    .eq("user_id", userId)
    .maybeSingle();

  const existing = u?.kyc_cohort === "existing";
  const isBusinessAccount =
    u?.purpose === "business" || !!biz || u?.has_business_account_pro === true;
  const declaredUnregistered = biz?.verification_status === "unregistered";
  const cacDone = !!biz?.cac_verified;

  const needsCac =
    isBusinessAccount &&
    !declaredUnregistered &&
    (existing || (u?.purpose === "business" && u?.is_business_registered === true));

  // â”€â”€ Profile steps: each one is saved on its own â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  const regionDone = !!u?.region;
  const purposeDone = !!u?.purpose;
  const isBusinessPurpose = u?.purpose === "business";

  const businessProfileDone =
    !isBusinessPurpose ||
    (!!biz &&
      !!biz.business_type &&
      !!biz.team_size &&
      typeof biz.is_registered === "boolean" &&
      (!biz.is_registered || !!(biz.business_name || biz.signup_business_name)));

  // heard_from is the one required preference; attractions may be empty.
  const preferencesDone = !!u?.heard_from;

  const identityDone = !!u?.identity_verified;
  const pinDone = !!u?.pin_set;
  const businessDone = !needsCac || cacDone;

  // Existing users are re-verifying an account that already exists.
  // They must never be sent through PIN setup or account provisioning again,
  // even if their old row is missing pin_set / bank_account_number.
  const pinRequired = !existing;
  const pinReady = !pinRequired || pinDone;
  const accountDone = existing || !!u?.bank_account_number;

  const steps: Record<StepKey, StepState> = {
    profile_region: regionDone ? "done" : "todo",
    profile_purpose: purposeDone ? "done" : regionDone ? "todo" : "locked",
    profile_business: !isBusinessPurpose
      ? "skipped"
      : businessProfileDone
        ? "done"
        : purposeDone
          ? "todo"
          : "locked",
    profile_preferences: preferencesDone ? "done" : purposeDone ? "todo" : "locked",
    identity: identityDone
      ? "done"
      : u?.verification_status === "needs_review"
        ? "review"
        : "todo",
    pin: !pinRequired ? "skipped" : pinDone ? "done" : identityDone ? "todo" : "locked",
    business: !needsCac
      ? "skipped"
      : cacDone
        ? "done"
        : identityDone && pinReady
          ? "todo"
          : "locked",
    account: accountDone
      ? "done"
      : identityDone && pinReady && businessDone
        ? "todo"
        : "locked",
  };

  // BVN works for Nigerians only
  const blocked: "region" | null = u?.region === "outside" ? "region" : null;

  // Profile steps come first so API routes can gate on each one.
  const order: StepKey[] = [
    "profile_region",
    "profile_purpose",
    "profile_business",
    "profile_preferences",
    "identity",
    "pin",
    "business",
    "account",
  ];
  const next: StepKey | null = blocked
    ? null
    : (order.find((k) => steps[k] === "todo") ?? null);

  const complete = order.every((k) => steps[k] === "done" || steps[k] === "skipped");
  
  const actRequired = activationRequired(u);

  return {
    steps,
    next,
    blocked,
    complete,
    mode: kycMode(),
    legacy: existing,
    canDeclareUnregistered:
      existing && isBusinessAccount && !declaredUnregistered && !cacDone,
    // â”€â”€â”€ NEW â”€â”€â”€
    activationRequired: actRequired,
    activationPaid: u?.activation_paid === true,
    activationFee: ACTIVATION_FEE,
    activationMinDeposit: ACTIVATION_MIN_FUNDING,
  };
}

export type KycStatus = Awaited<ReturnType<typeof getKycStatus>>;
```

## lib\activation.ts

```ts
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
 * Predicate â€” is this user in scope for the â‚¦1,000 activation fee?
 * Only NEW registered business users. CAC completion is checked
 * separately in processActivation() before any debit happens.
 * Existing users (kyc_cohort='existing') are grandfathered in.
 * Unregistered businesses (is_business_registered=false) are exempt.
 */
export function activationRequired(user: {
  purpose?: string | null;
  is_business_registered?: boolean | null;
  kyc_cohort?: string | null;
  activation_paid?: boolean | null;
}): boolean {
  return (
    user?.purpose === "business" &&
    user?.is_business_registered === true &&
    user?.kyc_cohort === "new" &&
    user?.activation_paid !== true
  );
}

/**
 * Charge the â‚¦1,000 activation fee.
 *
 * Triggered when a qualifying deposit (â‰¥ ACTIVATION_MIN_FUNDING) lands.
 * Idempotent via an atomic claim on users.activation_reference:
 * the first caller flips it from NULL â†’ nombaTxId; every later caller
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

  // â”€â”€â”€ 1. Threshold on the DEPOSIT amount, not the balance â”€â”€â”€
  if (Number(params.depositAmount) < ACTIVATION_MIN_FUNDING) {
    debug("Deposit below activation minimum", {
      depositAmount: params.depositAmount,
      minimum: ACTIVATION_MIN_FUNDING,
    });
    return {
      ok: true,
      activated: false,
      reason: `Deposit was below the â‚¦${ACTIVATION_MIN_FUNDING.toLocaleString()} activation threshold.`,
    };
  }

  // â”€â”€â”€ 2. Load user + check predicate â”€â”€â”€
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
    debug("Already activated â€” no-op");
    return {
      ok: true,
      activated: true,
      reason: "Already activated",
      newBalance: Number(user.wallet_balance),
    };
  }

  if (!activationRequired(user)) {
    debug("Activation not required for this user", {
      purpose: user.purpose,
      is_business_registered: user.is_business_registered,
      kyc_cohort: user.kyc_cohort,
    });
    return {
      ok: true,
      activated: false,
      reason: "Activation is not required for this account.",
    };
  }

  // â”€â”€â”€ 2b. CAC must actually be verified before charging â”€â”€â”€
  const { data: business, error: businessErr } = await supabase
    .from("businesses")
    .select("cac_verified")
    .eq("user_id", params.userId)
    .maybeSingle();

  if (businessErr) {
    debug("CAC lookup failed", businessErr);
    return { ok: false, reason: "We couldn't verify your business record." };
  }

  if (!business?.cac_verified) {
    debug("CAC not verified â€” activation deferred");
    return {
      ok: true,
      activated: false,
      reason: "Complete CAC verification before activating your account.",
    };
  }

  // â”€â”€â”€ 3. Atomic claim â€” only one caller wins â”€â”€â”€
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
    debug("Claim lost â€” already claimed by another request");
    return {
      ok: true,
      activated: false,
      alreadyClaimed: true,
      reason: "Activation is already being processed.",
    };
  }

  // â”€â”€â”€ 4. Re-read balance AFTER the claim (another deposit may have landed) â”€â”€â”€
  const { data: fresh } = await supabase
    .from("users")
    .select("wallet_balance, wallet_frozen")
    .eq("id", params.userId)
    .single();

  const balanceNow = Number(fresh?.wallet_balance ?? 0);

  if (balanceNow < ACTIVATION_FEE) {
    // Can't charge â€” release the claim so a later deposit can retry
    await supabase
      .from("users")
      .update({ activation_reference: null })
      .eq("id", params.userId)
      .eq("activation_reference", claimToken);
    debug("Insufficient balance after inflow fee â€” released claim", {
      balanceNow,
      fee: ACTIVATION_FEE,
    });
    return {
      ok: true,
      activated: false,
      reason: `Your wallet balance after fees is â‚¦${balanceNow.toLocaleString()}, which is below the â‚¦${ACTIVATION_FEE.toLocaleString()} activation fee. Please deposit a bit more.`,
    };
  }

  // â”€â”€â”€ 5. Insert the activation_fee tx row (pending) â”€â”€â”€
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

  // â”€â”€â”€ 6. Debit via the 6-param RPC (row-locked + freeze-aware) â”€â”€â”€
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

  // â”€â”€â”€ 7. Flip activation_paid + activated_at â”€â”€â”€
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
    // Fee was debited â€” leave activation_reference set so support can reconcile.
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

  // â”€â”€â”€ 8. Mark the tx successful â”€â”€â”€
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
```

## app\api\activate-account\route.ts

```ts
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

    // â”€â”€â”€ 1. Load profile with the columns the predicate needs â”€â”€â”€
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

    // â”€â”€â”€ 2. Already activated â”€â”€â”€
    if (profile.activation_paid) {
      return respond({
        success: true,
        activation: { activated: true, reason: "Already activated" },
      });
    }

    // â”€â”€â”€ 3. Not required (personal, existing, or unregistered) â”€â”€â”€
    if (!activationRequired(profile)) {
      return respond({
        success: true,
        activation: {
          activated: false,
          reason: "Activation is not required for this account.",
        },
      });
    }

    // â”€â”€â”€ 4. No virtual account yet â”€â”€â”€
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

    // â”€â”€â”€ 5. Find the most recent qualifying deposit â”€â”€â”€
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
          reason: `Fund your wallet with â‚¦${ACTIVATION_MIN_FUNDING.toLocaleString()} or more first. We'll debit â‚¦${ACTIVATION_FEE.toLocaleString()} for activation.`,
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

    // â”€â”€â”€ 6. Run activation (idempotent) â”€â”€â”€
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

```

## app\api\webhook\services\virtual-account.service.ts

```ts
// app/api/webhook/services/virtual-account.service.ts
import { createClient } from "@supabase/supabase-js";
import { sendVirtualAccountDepositEmail } from "../helpers/email-helpers";
import { TIER_CONFIG, type AccountTier } from "@/lib/fee";

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

interface VirtualAccountParams {
  aliasAccountReference: string;
  nombaTransactionId: string;
  transactionAmount: number;
  nombaFee: number;
  customer: any;
  tx: any;
}

function extractInvoiceReference(narration: string): string | null {
  const patterns = [
    /INV[A-Za-z0-9]+/,
    /INV_[A-Za-z0-9]+/,
    /INV-[A-Za-z0-9]+/,
    /INVOICE[A-Za-z0-9]+/,
    /INVOICE_[A-Za-z0-9]+/,
    /INVOICE-[A-Za-z0-9]+/,
  ];

  for (const pattern of patterns) {
    const match = narration.match(pattern);
    if (match) {
      console.log(
        `âœ… Extracted invoice reference: ${match[0]} from pattern ${pattern}`,
      );
      return match[0];
    }
  }

  return null;
}

function getInflowFee(tier: AccountTier): number {
  const config = TIER_CONFIG[tier] ?? TIER_CONFIG.tier_3;
  return config.inflowFee;
}

export async function processVirtualAccountDeposit(
  payload: any,
  params: VirtualAccountParams,
) {
  const {
    aliasAccountReference,
    nombaTransactionId,
    transactionAmount,
    nombaFee,
    customer,
    tx,
  } = params;

  console.log("ðŸ¦ Processing virtual account deposit...");
  console.log("ðŸ” Virtual Account Details:", {
    userId: aliasAccountReference,
    amount: transactionAmount,
    nombaFee,
    narration: tx.narration,
  });

  const userId = aliasAccountReference;
  const narration = tx.narration || "";
  const senderName = customer.senderName || customer.name || "Bank Transfer";

  // â”€â”€â”€ INVOICE DELEGATION â”€â”€â”€
  const invoiceMatch = extractInvoiceReference(narration);
  if (invoiceMatch) {
    console.log(
      "ðŸ§¾ Invoice payment detected, delegating to invoice service...",
    );
    const { processVirtualAccountInvoicePayment } = await import(
      "./invoice-payment.service"
    );
    return processVirtualAccountInvoicePayment(payload, {
      aliasAccountReference,
      nombaTransactionId,
      transactionAmount,
      nombaFee,
      customer,
      tx,
      invoiceRef: invoiceMatch,
    });
  }

  console.log("ðŸ’° Regular wallet deposit via virtual account");

  // â”€â”€â”€ DEDUP â”€â”€â”€
  const { data: existingTx } = await supabase
    .from("transactions")
    .select("*")
    .eq("merchant_tx_ref", nombaTransactionId)
    .maybeSingle();

  if (existingTx) {
    console.log("âš ï¸ Duplicate VA deposit detected, skipping");
    return {
      success: true,
      message: "Virtual account deposit already processed",
      gross_amount: transactionAmount,
      inflow_fee: Number(existingTx.metadata?.zidwell_fee ?? 0),
      net_credit: Number(existingTx.net_amount ?? 0),
    };
  }

  // â”€â”€â”€ USER LOOKUP â”€â”€â”€
  const { data: userRow, error: userLookupError } = await supabase
    .from("users")
    .select("id, account_tier, email")
    .eq("id", userId)
    .single();

  if (userLookupError || !userRow) {
    console.error("âŒ Cannot find user for ID:", userId, userLookupError);
    return { error: `User ${userId} not found â€” cannot process deposit` };
  }

  const tier: AccountTier = (userRow?.account_tier as AccountTier) || "tier_3";

  const inflowFee = getInflowFee(tier);
  const netAmount = transactionAmount - inflowFee;

  if (netAmount <= 0) {
    console.error("âŒ Inflow fee exceeds deposit â€” aborting credit", {
      transactionAmount,
      inflowFee,
    });
    return {
      error: "Inflow fee exceeds deposit amount",
      status: 400,
    };
  }

  console.log(
    `ðŸ’µ Tier ${tier} inflow: gross=â‚¦${transactionAmount}, inflow_fee=â‚¦${inflowFee}, net=â‚¦${netAmount}, nomba_absorbed=â‚¦${nombaFee}`,
  );

  const txMetadata = {
    deposit_source: "virtual_account",
    nomba_transaction_id: nombaTransactionId,

    gross_amount: transactionAmount,
    inflow_fee: inflowFee,
    zidwell_fee: inflowFee,
    nomba_fee: nombaFee,
    net_amount: netAmount,

    sender_name: senderName,
    sender_bank: customer.bankName || null,
    sender_bank_code: customer.bankCode || null,
    sender_account_number: customer.accountNumber || null,
    narration: narration || null,

    alias_account_reference: aliasAccountReference,
    alias_account_number: tx.aliasAccountNumber || null,
    alias_account_name: tx.aliasAccountName || null,

    account_tier: tier,
    transfer_direction: "inflow",
    fee_label: `Inflow â€” ${TIER_CONFIG[tier].label} (â‚¦${inflowFee} flat)`,

    received_at: new Date().toISOString(),
  };

  // â”€â”€â”€ TRANSACTION ROW (pending â†’ success by RPC) â”€â”€â”€
  const { data: newTx, error: txError } = await supabase
    .from("transactions")
    .insert({
      user_id: userId,
      type: "virtual_account_deposit",
      amount: transactionAmount,
      fee: inflowFee,
      net_amount: netAmount,
      gross_amount: transactionAmount,
      status: "pending",
      reference: nombaTransactionId,
      merchant_tx_ref: nombaTransactionId,
      description: "Virtual account deposit",
      narration: narration || "N/A",
      channel: "virtual_account",
      sender: {
        name: senderName,
        bank: customer.bankName || null,
        account_number: customer.accountNumber || null,
        bank_code: customer.bankCode || null,
      },
      receiver: {
        user_id: userId,
        account_number: tx.aliasAccountNumber || null,
        account_name: tx.aliasAccountName || null,
      },
      metadata: txMetadata,
      external_response: {
        nomba_transaction_id: nombaTransactionId,
        inflow_fee: inflowFee,
        nomba_fee: nombaFee,
        gross_amount: transactionAmount,
        net_amount: netAmount,
      },
    })
    .select("id")
    .single();

  if (txError || !newTx) {
    console.error("âŒ Failed to create VA transaction:", txError);
    return { error: "Failed to create transaction" };
  }

  // â”€â”€â”€ CREDIT WALLET (atomic + idempotent) â”€â”€â”€
  const { data: newBalance, error: creditError } = await supabase.rpc(
    "mutate_wallet_balance",
    {
      p_user_id: userId,
      p_amount: netAmount,
      p_transaction_id: newTx.id,
      p_reason: "virtual_account_deposit",
      p_idempotency_key: `va_deposit_${nombaTransactionId}`,
    },
  );

  if (creditError) {
    console.error("âŒ Failed to credit wallet:", creditError);

    // Fallback â€” also stamps balances
    const { data: user } = await supabase
      .from("users")
      .select("wallet_balance")
      .eq("id", userId)
      .single();

    if (user) {
      const before = Number(user.wallet_balance);
      const after = before + netAmount;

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
          updated_at: new Date().toISOString(),
        })
        .eq("id", newTx.id);
    }
  } else {
    // âœ… Insurance: fill balance_before/after if RPC left them NULL
    const { data: fresh } = await supabase
      .from("users")
      .select("wallet_balance")
      .eq("id", userId)
      .single();

    if (fresh) {
      const after = Number(fresh.wallet_balance);
      const before = after - netAmount;
      await supabase
        .from("transactions")
        .update({ balance_before: before, balance_after: after })
        .eq("id", newTx.id)
        .is("balance_after", null);
    }

    console.log(
      `âœ… Credited â‚¦${netAmount} (gross â‚¦${transactionAmount} âˆ’ inflow_fee â‚¦${inflowFee}) to wallet ${userId}. New balance: â‚¦${newBalance}`,
    );
  }

  // â”€â”€â”€ MARK SUCCESS â”€â”€â”€
  await supabase
    .from("transactions")
    .update({ status: "success", updated_at: new Date().toISOString() })
    .eq("id", newTx.id);

  // â”€â”€â”€ ACTIVATION HOOK (new business users only) â”€â”€â”€
  try {
    const { data: actU } = await supabase
      .from("users")
      .select("purpose, is_business_registered, kyc_cohort, activation_paid")
      .eq("id", userId)
      .single();

    const { activationRequired, processActivation } = await import("@/lib/activation");
    if (activationRequired(actU)) {
      const act = await processActivation({
        userId,
        depositAmount: transactionAmount,
        depositTxId: newTx.id,
        nombaTxId: nombaTransactionId,
        inflowReference: nombaTransactionId,
        inflowChannel: "virtual_account",
        inflowSender: {
          name: senderName,
          bank: customer.bankName || null,
          account_number: customer.accountNumber || null,
        },
      });
      console.log(`[activation] user=${userId}`, act);
    }
  } catch (actErr: any) {
    // Non-fatal â€” the deposit already succeeded. The dashboard's
    // "Check activation" button retries via /api/activate-account.
    console.error("[activation] non-fatal hook error:", actErr?.message);
  }

  // â”€â”€â”€ EMAIL â”€â”€â”€
  const { data: userExists, error: userError } = await supabase
    .from("users")
    .select("id, email")
    .eq("id", userId)
    .single();

  if (userError || !userExists) {
    console.error("âŒ Cannot find user for ID:", userId, userError);
  } else {
    console.log("âœ… Found user, sending deposit email to:", userExists.email);
    await sendVirtualAccountDepositEmail(
      userExists.id,
      transactionAmount,
      nombaTransactionId,
      customer.bankName || "N/A",
      tx.aliasAccountNumber || "N/A",
      tx.aliasAccountName || "N/A",
      senderName,
      narration,
      inflowFee,
    ).catch(console.error);
  }

  return {
    success: true,
    message: "Virtual account deposit processed",
    gross_amount: transactionAmount,
    inflow_fee: inflowFee,
    net_credit: netAmount,
    tier,
  };
}
```

## app\dashboard\page.tsx

```ts
// app/dashboard/page.tsx
"use client";

import { useState, useEffect, Suspense } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import DashboardSidebar from "../components/dashboard-component/DashboardSidebar";
import DashboardHeader from "../components/dashboard-component/DashboardHeader";
import AnnouncementSlider from "@/app/dashboard/_components/AnnouncementSlider";
import FeatureCards from "@/app/dashboard/_components/FeatureCards";
import DataOverviewCards from "@/app/dashboard/_components/DataOverviewCards";
import DashboardCharts from "@/app/dashboard/_components/DashboardCharts";
import RecentArticles from "../components/dashboard-component/RecentArticles";
import MobileBottomNav from "@/app/dashboard/_components/MobileBottomNav";
import BVNVerificationBadge from "../components/VerificationBadge";
import BalanceCard from "@/app/dashboard/_components/Balance-card";
import TransactionHistory from "../components/transaction-history";
import { useSubscription } from "../hooks/useSubscripion";
import { UpgradeBanner } from "@/app/dashboard/_components/UpgradeBanner";
import { SubscriptionModal } from "@/app/dashboard/_components/SubscriptionModal";
import { useUserContextData } from "../context/userData";
import { CheckCircle, Loader2, X, Sparkles } from "lucide-react";

interface UsageData {
  invoices_used: number;
  invoices_limit: number;
  receipts_used: number;
  receipts_limit: number;
  contracts_used: number;
  contracts_limit: number;
}

function DashboardPage() {
  const router = useRouter();
  const { userData, refreshUserProfile } = useUserContextData();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showSuccess, setShowSuccess] = useState(false);
  const [successPlan, setSuccessPlan] = useState("");
  const [showSubscriptionModal, setShowSubscriptionModal] = useState(false);
  const { userTier, userId, loading: subscriptionLoading } = useSubscription();
  const [usage, setUsage] = useState<UsageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  const [showVerifiedToast, setShowVerifiedToast] = useState(false);
  const [activationChecking, setActivationChecking] = useState(false);
  const [activationState, setActivationState] = useState({
    required: false,
    paid: false,
  });

  const searchParams = useSearchParams();

  const refreshActivationState = async () => {
    try {
      const res = await fetch("/api/verify/status", {
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) return;

      const status = await res.json();
      setActivationState({
        required: status?.activationRequired === true,
        paid: status?.activationPaid === true,
      });
    } catch (error) {
      console.error("Failed to refresh activation status:", error);
    }
  };

  // â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
  // Refresh profile + activation state on mount â€” ensures the
  // dashboard always has the freshest server state.
  // â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
  useEffect(() => {
    if (userData?.id) {
      refreshUserProfile();
      refreshActivationState();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // once on mount

  useEffect(() => {
    const subscriptionSuccess = searchParams?.get("subscription");
    const plan = searchParams?.get("plan");

    if (subscriptionSuccess === "success") {
      setSuccessPlan(plan || userTier || "");
      setShowSuccess(true);

      const timer = setTimeout(() => setShowSuccess(false), 5000);

      const url = new URL(window.location.href);
      url.searchParams.delete("subscription");
      url.searchParams.delete("plan");
      window.history.replaceState({}, "", url.toString());

      return () => clearTimeout(timer);
    }
  }, [searchParams, userTier]);

  useEffect(() => {
    if (typeof document === "undefined") return;

    const cookies = document.cookie.split("; ");
    const hasFlag = cookies.some((c) =>
      c.trim().startsWith("already_verified="),
    );

    if (hasFlag) {
      document.cookie =
        "already_verified=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax";
      document.cookie =
        "already_verified=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT";

      setShowVerifiedToast(true);
      const timer = setTimeout(() => setShowVerifiedToast(false), 5000);
      return () => clearTimeout(timer);
    }
  }, []);

  useEffect(() => {
    if (userTier === "free" && usage) {
      const invoiceUsage = (usage.invoices_used / 5) * 100;
      if (invoiceUsage >= 80) setShowSubscriptionModal(true);
    }
  }, [userTier, usage]);

  const fetchUsage = async () => {
    try {
      const res = await fetch("/api/user/usage");
      if (res.ok) {
        const data = await res.json();
        setUsage(data);
      }
    } catch (error) {
      console.error("Failed to fetch usage:", error);
    } finally {
      setLoading(false);
    }
  };

  const refreshUsage = () => {
    setRefreshKey((prev) => prev + 1);
  };

  useEffect(() => {
    if (userTier === "free") fetchUsage();
  }, [userTier, refreshKey]);

  useEffect(() => {
    const handleFocus = () => {
      if (userTier === "free") fetchUsage();
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [userTier]);

  // Format plan name for display
  const formatPlanName = (plan: string) => {
    if (!plan) return "";
    const planMap: Record<string, string> = {
      free: "Free",
      starter: "Starter",
      sme: "SME",
      enterprise: "Enterprise"
    };
    return planMap[plan] || plan.charAt(0).toUpperCase() + plan.slice(1);
  };


  const handleCheckActivation = async () => {
    if (activationChecking) return;
    setActivationChecking(true);

    try {
      const res = await fetch("/api/activate-account", {
        method: "POST",
        credentials: "include",
      });
      const data = await res.json();

      if (data?.activation?.activated) {
        await refreshActivationState();
        await refreshUserProfile();
        window.location.reload();
      } else {
        alert(
          data?.activation?.reason ||
            data?.error ||
            "Not enough funds yet. Fund â‚¦2,000 or more to activate your account.",
        );
      }
    } catch (err) {
      console.error("Activation check failed:", err);
      alert("Could not check activation status. Please try again.");
    } finally {
      setActivationChecking(false);
    }
  };

  return (
    <div className="flex min-h-screen w-full bg-[#f7f7f7] dark:bg-[#0e0e0e]">
      <SubscriptionModal
        isOpen={showSubscriptionModal}
        onClose={() => setShowSubscriptionModal(false)}
      />

      {showSuccess && (
        <div className="fixed top-20 right-4 z-50 animate-slideIn">
          <div className="bg-green-500 text-white px-6 py-4 rounded-lg shadow-lg border-l-4 border-green-700 max-w-md">
            <div className="flex items-start gap-3">
              <div className="shrink-0">
                <CheckCircle className="w-6 h-6" />
              </div>
              <div className="flex-1">
                <div className="flex items-center justify-between">
                  <p className="font-bold text-lg">
                    ðŸŽ‰ Subscription Activated!
                  </p>
                  <button
                    onClick={() => setShowSuccess(false)}
                    className="text-white/80 hover:text-white"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <p className="text-sm text-green-100 mt-1">
                  {successPlan ? (
                    <>
                      Your{" "}
                      <span className="font-bold">
                        {formatPlanName(successPlan)}
                      </span>{" "}
                      plan is now active. Welcome to the new features!
                    </>
                  ) : (
                    <>
                      Your account has been upgraded. Welcome to the new
                      features!
                    </>
                  )}
                </p>
                <div className="mt-3 flex gap-2">
                  <button
                    onClick={() => setShowSuccess(false)}
                    className="text-xs bg-green-600 hover:bg-green-700 text-white px-3 py-1 rounded-full transition-colors"
                  >
                    Got it
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {showVerifiedToast && (
        <div className="fixed top-20 right-4 z-50 animate-slideIn">
          <div className="bg-(--color-accent-yellow) text-(--color-ink) px-6 py-4 rounded-lg shadow-lg border-l-4 border-yellow-600 max-w-md">
            <div className="flex items-start gap-3">
              <div className="shrink-0">
                <CheckCircle className="w-6 h-6" />
              </div>
              <div className="flex-1">
                <div className="flex items-center justify-between">
                  <p className="font-bold text-lg">Welcome back!</p>
                  <button
                    onClick={() => setShowVerifiedToast(false)}
                    className="text-(--color-ink)/80 hover:text-(--color-ink)"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <p className="text-sm text-(--color-ink)/80 mt-1">
                  You&apos;re already verified â€” nothing more to do. Enjoy
                  Zidwell!
                </p>
                <div className="mt-3">
                  <button
                    onClick={() => setShowVerifiedToast(false)}
                    className="text-xs bg-(--color-ink)/10 hover:bg-(--color-ink)/20 text-(--color-ink) px-3 py-1 rounded-full transition-colors"
                  >
                    Got it
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <DashboardSidebar
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0 lg:pl-[var(--sidebar-width,288px)] transition-[padding] duration-300 ease-in-out">
        <DashboardHeader onMenuClick={() => setSidebarOpen(true)} />

        <UpgradeBanner />

        <main className="flex-1 px-4 md:px-6 py-6 md:py-8 pb-28 lg:pb-10 overflow-y-auto">
          <div className="max-w-7xl mx-auto space-y-6 md:space-y-8">
            <BVNVerificationBadge />

            {activationState.required && !activationState.paid && (
              <div className="rounded-2xl bg-(--color-accent-yellow)/10 border border-(--color-accent-yellow)/30 p-5 space-y-4">
                <div className="flex items-start gap-3">
                  <Sparkles className="h-5 w-5 text-(--color-accent-yellow) flex-shrink-0 mt-0.5" />
                  <div className="flex-1">
                    <h3 className="font-semibold text-(--text-primary) text-lg">
                      Activate your account
                    </h3>
                    <p className="text-sm text-(--text-secondary) mt-1 leading-relaxed">
                      Fund your wallet with <strong>â‚¦2,000 or more</strong>.
                      We&apos;ll debit <strong>â‚¦1,000</strong> for activation;
                      the rest stays in your wallet.
                    </p>
                  </div>
                </div>

                <div className="rounded-xl bg-(--bg-secondary) border border-(--border-color) p-4 flex items-center justify-between gap-3 flex-wrap">
                  <div>
                    <p className="text-xs text-(--text-secondary) font-medium">
                      Your account number
                    </p>
                    <p className="font-semibold tracking-widest text-(--text-primary) text-lg">
                      {userData?.bankAccountNumber || "â€”"}
                    </p>
                  </div>
                  <button
                    onClick={() => router.push("/dashboard/fund-account")}
                    className="h-11 px-5 rounded-2xl text-sm font-semibold bg-(--color-accent-yellow) text-(--color-ink) hover:opacity-90 cursor-pointer"
                  >
                    Fund Wallet
                  </button>
                </div>

                <button
                  onClick={handleCheckActivation}
                  disabled={activationChecking}
                  className="text-xs underline text-(--text-secondary) hover:text-(--text-primary) cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5"
                >
                  {activationChecking ? (
                    <>
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Checking...
                    </>
                  ) : (
                    "Already funded? Check activation status"
                  )}
                </button>
              </div>
            )}

            <div className="text-left">
              <h1 className="text-2xl md:text-3xl lg:text-4xl font-bold text-[#141414] dark:text-[#f5f5f5] tracking-tight uppercase">
                OneApp to Rule Your Money
              </h1>
              <p className="text-sm md:text-base text-[#6b6b6b] dark:text-[#a6a6a6] mt-2">
                Everything you need to control your finances is here.
              </p>
            </div>

            {/* Announcement Slider */}
            {/*<section>
              <AnnouncementSlider />
            </section>*/}

            <section className="mt-16">
              <h3 className="text-sm font-bold text-[#6b6b6b] dark:text-[#a6a6a6] uppercase tracking-widest mb-4">
                Quick Actions
              </h3>
              <FeatureCards onActionComplete={refreshUsage} usage={usage} />
            </section>

            <section className="mt-20">
              <RecentArticles />
            </section>
          </div>
        </main>
      </div>

      {process.env.NODE_ENV === "development" && (
        <button
          onClick={() => setShowSubscriptionModal(true)}
          className="fixed bottom-4 left-4 z-50 bg-blue-500 text-white px-4 py-2 rounded-lg shadow-lg"
        >
          Test Modal
        </button>
      )}
    </div>
  );
}

export default function Dashboard() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-[#f7f7f5] dark:bg-[#0e0e0e]">
          <Loader2 className="w-8 h-8 animate-spin text-(--color-accent-yellow)" />
        </div>
      }
    >
      <DashboardPage />
    </Suspense>
  );
}
```

## app\verification\_components\IdentityVerificationFlow.tsx

```ts
// app/components/IdentityVerificationFlow.tsx
"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import confetti from "canvas-confetti";
import {
  Check,
  Building2,
  Lock,
  Copy,
  Loader2,
  AlertCircle,
  Info,
  WifiOff,
  BadgeCheck,
  Clock,
  Globe2,
} from "lucide-react";
import { Button } from "@/app/components/ui/button";
import { Input } from "@/app/components/ui/input";
import { Label } from "@/app/components/ui/label";
import ProfileVerificationFlow, {
  PROFILE_STEPS,
  type ProfileStep,
} from "@/app/verification/_components/ProfileVerificationFlow";
import SelfieCapture from "@/app/verification/_components/SelfieCapture";
import { useUserContextData } from "@/app/context/userData";
import Swal from "sweetalert2";
import { cn } from "@/lib/utils";
import { api, ApiError, fetchKycStatus } from "@/lib/kyc/api-client"; 
import { compressSelfie } from "@/lib/image-compress";
import type { KycStatus } from "@/lib/kyc/status";

// The SERVER decides which step is next (GET /api/verify/status).
// This component only renders it and never infers progress from client state.
type Step =
  | "loading"
  | ProfileStep
  | 1
  | 2
  | 3
  | "provisioning"
  | "success"
  | "review"
  | "region";

interface AccountDetails {
  accountNumber: string;
  accountName: string;
  bankName: string;
  provider: string;
  accountType: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const IdentityVerificationFlow = () => {
  const router = useRouter();
  const { userData, setUserData } = useUserContextData();

  const [step, setStep] = useState<Step>("loading");
  const [kyc, setKyc] = useState<KycStatus | null>(null);
  // Steps this user actually has to do, fixed on first load. An existing customer sees "Step 1 of 1".
  type PlanKey = "identity" | "pin" | "business";
  const [plan, setPlan] = useState<PlanKey[] | null>(null);
  const legacyRef = useRef(false); // existing customer: verify only, no PIN / account creation
  const totalSteps = plan?.length || 2;
  const stepKey: Record<number, PlanKey> = { 1: "identity", 2: "pin", 3: "business" };

  // Step 1: identity (BVN only)
  const [idNumber, setIdNumber] = useState("");
  const [selfie, setSelfie] = useState<string | null>(null);
  const [identityLoading, setIdentityLoading] = useState(false);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [verifiedName, setVerifiedName] = useState<string | null>(null);
  const [nameMatched, setNameMatched] = useState<boolean | null>(null);
  const [showNameConfirmation, setShowNameConfirmation] = useState(false);

  // Step 2: PIN
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinLoading, setPinLoading] = useState(false);

  // Step 3: CAC
  const [rcNumber, setRcNumber] = useState("");
  const [cacLoading, setCacLoading] = useState(false);
  const [cacError, setCacError] = useState<string | null>(null);
  const [verifiedBusinessName, setVerifiedBusinessName] = useState<string | null>(null);
  const [showBusinessConfirmation, setShowBusinessConfirmation] = useState(false);

  // Provisioning / success
  const [account, setAccount] = useState<AccountDetails | null>(null);
  const [copied, setCopied] = useState(false);
  const [activationChecking, setActivationChecking] = useState(false);

  // Network / retry
  const [networkError, setNetworkError] = useState<string | null>(null);
  const [retryAction, setRetryAction] = useState<(() => void) | null>(null);

  const refreshProfile = async () => {
    try {
      const res = await fetch("/api/user/me", {
        credentials: "include",
        headers: { "Cache-Control": "no-cache" },
      });
      if (res.ok) {
        const fresh = await res.json();
        if (fresh?.id) setUserData(fresh);
      }
    } catch {
      /* non-fatal */
    }
  };

  const applyStatus = (s: KycStatus) => {
    setKyc(s);
    if (s.legacy) legacyRef.current = true;
    setPlan(
      (p) =>
        p ??
        (["identity", "pin", "business"] as PlanKey[]).filter(
          (k) => s.steps[k] === "todo" || s.steps[k] === "locked",
        ),
    );
    if (s.complete && s.steps.identity === "done") {
      // Legacy users have no wallet-creation step; show the toast once and
      // keep them on the page. They leave via "Go now instead".
      if (legacyRef.current) {
        Swal.fire({
          icon: "success",
          title: "Identity verified",
          text: "Your account is all set.",
          timer: 1800,
          showConfirmButton: false,
        });
      }
      // If we're already on the success card, do nothing â€” the card stays.
      if (step === "success") return;
      // For legacy users (and anyone who lands here without seeing the card),
      // show a minimal confirmation instead of auto-navigating away.
      setStep("success");
      return;
    }
    if (s.blocked === "region") return setStep("region");
    if (s.steps.identity === "review") return setStep("review");
    if (s.next && (PROFILE_STEPS as readonly string[]).includes(s.next)) {
      return setStep(s.next as ProfileStep);
    }
    if (s.next === "identity") return setStep(1);
    if (s.next === "pin") return setStep(2);
    if (s.next === "business") return setStep(3);
    if (s.next === "account") {
      // Safety net: existing users must never be provisioned again.
      if (s.legacy) return setStep("success");
      return void runProvisioning();
    }
    // Unknown state â€” surface an error instead of falsely claiming success.
    setNetworkError(
      "We couldn't determine your next verification step. Please refresh and try again.",
    );
  };
  const loadStatus = async () => {
    setNetworkError(null);
    try {
      applyStatus(await fetchKycStatus());
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "SESSION_EXPIRED") {
        router.replace("/auth/login");
        return;
      }
      setNetworkError(err.message);
      setRetryAction(() => loadStatus);
    }
  };

  // Runs ONCE on mount. (Not on userData changes: that caused the skipped confirmation screen.)
  useEffect(() => {
    void loadStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Refresh the profile after success, but NEVER navigate away.
  // The user leaves only through an explicit button.
  useEffect(() => {
    if (step !== "success") return;
    void refreshProfile();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);
  
  const retryable = (err: ApiError, again: () => void) => {
    if (err.code === "NETWORK" || err.retryable) {
      setNetworkError(err.message);
      setRetryAction(() => again);
      return true;
    }
    return false;
  };

  // â”€â”€â”€ Step 1: identity â”€â”€â”€
  const handleVerifyIdentity = async () => {
    setIdentityError(null);
    setNetworkError(null);
    if (!/^\d{11}$/.test(idNumber)) {
      setIdentityError("BVN must be exactly 11 digits.");
      return;
    }
    if (!selfie) {
      setIdentityError("Please take a selfie first.");
      return;
    }

    setIdentityLoading(true);
    try {
      const data = await api("/api/verify/identity", {
        method: "POST",
        body: JSON.stringify({ idType: "bvn", idNumber, imageBase64: selfie }),
        timeoutMs: 60_000, // no automatic retry: the server charges per provider call
      });
      setVerifiedName(data.verifiedName);
      setNameMatched(data.nameMatched ?? true);
      setShowNameConfirmation(true);
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "UNDER_REVIEW" || err.code === "NEEDS_REVIEW") {
        setStep("review");
      } else if (err.code === "REGION_UNSUPPORTED") {
        setStep("region");
      } else if (!retryable(err, handleVerifyIdentity)) {
        setIdentityError(err.message);
        if (err.code === "LIVENESS_FAILED" || err.code === "FACE_MISMATCH") setSelfie(null); // force a retake
      }
    } finally {
      setIdentityLoading(false);
    }
  };

  const handleNameConfirmed = async () => {
    setShowNameConfirmation(false);
    setUserData({
      ...userData,
      bvnVerification: "verified",
      identityVerified: true,
      ...(legacyRef.current ? { verificationCompleted: true } : { fullName: verifiedName }),
    });
    try {
      applyStatus(await fetchKycStatus());
    } catch {
      setStep(2); // identity is done on the server; PIN is always next
    }
  };

  // â”€â”€â”€ Step 2: PIN â”€â”€â”€
  const handleSavePin = async () => {
    setPinError(null);
    setNetworkError(null);
    if (!/^\d{4}$/.test(pin)) return setPinError("PIN must be exactly 4 digits");
    if (pin !== confirmPin) return setPinError("PINs do not match");

    setPinLoading(true);
    try {
      await api("/api/verify/pin", { method: "POST", body: JSON.stringify({ pin, confirmPin }) });
      setUserData({ ...userData, pinSet: true });
      applyStatus(await fetchKycStatus());
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "PIN_ALREADY_SET") {
        void loadStatus();
      } else if (!retryable(err, handleSavePin)) {
        setPinError(err.message);
      }
    } finally {
      setPinLoading(false);
    }
  };

  // â”€â”€â”€ Step 3: CAC â”€â”€â”€
  const handleVerifyCAC = async () => {
    setCacError(null);
    setNetworkError(null);
    if (!rcNumber.trim()) return setCacError("Enter your CAC number");

    setCacLoading(true);
    try {
      const data = await api("/api/verify/business-cac", {
        method: "POST",
        body: JSON.stringify({ rcNumber: rcNumber.trim() }),
        timeoutMs: 60_000,
      });
      setVerifiedBusinessName(data.verifiedBusinessName || null);
      setShowBusinessConfirmation(true);
    } catch (e) {
      const err = e as ApiError;
      if (!retryable(err, handleVerifyCAC)) {
        setCacError(err.message);
        if (err.code === "RATE_LIMITED") {
          Swal.fire({
            icon: "warning",
            title: "Too many attempts",
            text: err.message,
            confirmButtonColor: "#FDC020",
          });
        }
      }
    } finally {
      setCacLoading(false);
    }
  };

  // Existing business account without a CAC number
  const handleNotRegistered = async () => {
    const ok = await Swal.fire({
      icon: "question",
      title: "Not CAC-registered?",
      text: "Your account stays active as a standard business account, with extra review on large transactions. You can add a CAC number later.",
      showCancelButton: true,
      confirmButtonText: "Yes, not registered",
      cancelButtonText: "Cancel",
      confirmButtonColor: "#FDC020",
    });
    if (!ok.isConfirmed) return;
    setCacError(null);
    setCacLoading(true);
    try {
      await api("/api/verify/business-cac", {
        method: "POST",
        body: JSON.stringify({ notRegistered: true }),
      });
      applyStatus(await fetchKycStatus());
    } catch (e) {
      const err = e as ApiError;
      if (!retryable(err, handleNotRegistered)) setCacError(err.message);
    } finally {
      setCacLoading(false);
    }
  };

  const handleBusinessConfirmed = async () => {
    setShowBusinessConfirmation(false);
    try {
      applyStatus(await fetchKycStatus());
    } catch {
      // Existing users already have an account â€” never provision again.
      if (legacyRef.current) void loadStatus();
      else void runProvisioning();
    }
  };

  // â”€â”€â”€ Provisioning (polls while another request is creating the account) â”€â”€â”€
  const runProvisioning = async () => {
    setStep("provisioning");
    setNetworkError(null);
    try {
      let data: any = null;
      for (let i = 0; i < 15 && !data; i++) {
        try {
          data = await api("/api/verify/provision-account", {
            method: "POST",
            body: "{}",
            timeoutMs: 60_000,
          });
        } catch (e) {
          if (e instanceof ApiError && e.code === "IN_PROGRESS") {
            await sleep(2000);
            continue;
          }
          throw e;
        }
      }
      if (!data) {
        throw new ApiError(0, "TIMEOUT", "This is taking longer than usual. Tap retry.", true);
      }

      setAccount({
        accountNumber: data.account.accountNumber,
        accountName: data.account.accountName,
        bankName: data.account.bankName,
        provider: data.provider,
        accountType: data.accountType,
      });
      setUserData({ ...userData, ...(data.updates || {}) });
      triggerConfetti();
      setStep("success");
    } catch (e) {
      const err = e as ApiError;
      if (err.step === "identity") return setStep(1);
      if (err.step === "pin") return setStep(2);
      if (err.step === "business") return setStep(3);
      if (err.code === "ACCOUNT_EXISTS") return void loadStatus();
      if (retryable(err, runProvisioning)) return;
      Swal.fire({
        icon: "error",
        title: "Account Creation Failed",
        text: err.message,
        confirmButtonColor: "#FDC020",
      });
      void loadStatus();
    }
  };

  const triggerConfetti = () => {
    const end = Date.now() + 1500;
    const colors = ["#00B64F", "#FDC020", "#191919", "#FFFFFF"];
    const frame = () => {
      confetti({ particleCount: 3, angle: 60, spread: 55, origin: { x: 0 }, colors });
      confetti({ particleCount: 3, angle: 120, spread: 55, origin: { x: 1 }, colors });
      if (Date.now() < end) requestAnimationFrame(frame);
    };
    frame();
  };

  const handleCopy = async () => {
    if (!account) return;
    try {
      await navigator.clipboard.writeText(account.accountNumber);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* ignore */
    }
  };

  const handleActivationCheck = async () => {
    if (activationChecking) return;
    setActivationChecking(true);
    try {
      const res = await fetch("/api/activate-account", {
        method: "POST",
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));

      const status = await fetchKycStatus();
      setKyc(status);

      if (status.activationPaid || data?.activation?.activated) {
        await refreshProfile();
        await Swal.fire({
          icon: "success",
          title: "Account activated",
          text: "Your business account is now active.",
          timer: 1800,
          showConfirmButton: false,
        });
        return;
      }

      await Swal.fire({
        icon: "info",
        title: "Not yet",
        text:
          data?.activation?.reason ||
          data?.error ||
          "We haven't seen your deposit yet. If you just paid, wait a minute and try again.",
        confirmButtonColor: "#FDC020",
      });
    } catch {
      await Swal.fire({
        icon: "warning",
        title: "Couldn't check",
        text: "Please try again in a moment.",
        confirmButtonColor: "#FDC020",
      });
    } finally {
      setActivationChecking(false);
    }
  };

  const stepNumber =
    typeof step === "number"
      ? Math.max(1, (plan?.indexOf(stepKey[step]) ?? step - 1) + 1)
      : totalSteps;

  const moreAfterPin = kyc?.steps.business === "todo" || kyc?.steps.business === "locked";
  const pinLabel = moreAfterPin
    ? "Continue"
    : kyc?.steps.account === "done"
      ? "Finish"
      : "Finish & Create Account";
  const pct = (stepNumber / totalSteps) * 100;

  const errorBox = (msg: string) => (
    <div className="flex items-start gap-2 p-3 rounded-lg bg-red-500/10 border border-red-500/30">
      <AlertCircle className="h-4 w-4 text-red-500 flex-shrink-0 mt-0.5" />
      <p className="text-sm text-red-600 dark:text-red-400">{msg}</p>
    </div>
  );

  const primaryBtn =
    "w-full h-14 squircle-md text-base font-semibold bg-(--color-accent-yellow) text-(--color-ink) hover:opacity-90 disabled:opacity-50 cursor-pointer";

  return (
    <div className="space-y-10">
      {typeof step === "number" && (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-sm">
            <span className="font-semibold text-(--color-accent-yellow) uppercase tracking-widest text-xs">
              Step {stepNumber} of {totalSteps}
            </span>
            <span className="text-(--text-secondary) tabular-nums">
              {stepNumber} / {totalSteps}
            </span>
          </div>
          <div className="h-2 w-full bg-(--bg-secondary) rounded-full overflow-hidden">
            <div
              className="h-full bg-(--color-accent-yellow) rounded-full transition-all duration-500"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}

      {networkError && (
        <div className="flex items-start gap-3 p-4 rounded-lg bg-(--color-accent-yellow)/10 border border-(--color-accent-yellow)/30">
          <WifiOff className="h-5 w-5 text-(--color-accent-yellow) flex-shrink-0 mt-0.5" />
          <div className="flex-1">
            <p className="text-sm text-(--text-primary) font-medium mb-2">{networkError}</p>
            {retryAction && (
              <button
                onClick={() => {
                  const fn = retryAction;
                  setNetworkError(null);
                  setRetryAction(null);
                  fn();
                }}
                className="text-sm font-semibold text-(--color-accent-yellow) hover:underline cursor-pointer"
              >
                Try again
              </button>
            )}
          </div>
        </div>
      )}

      {kyc?.mode === "mock" && step === 1 && (
        <div className="p-4 rounded-lg bg-purple-500/10 border border-purple-500/30 text-sm text-(--text-primary) space-y-1">
          <p className="font-semibold">TEST MODE: no real verification happens.</p>
          <p>
            Success: <code>22222222222</code> Â· Name mismatch: <code>22222222223</code> Â· Face mismatch:{" "}
            <code>22222222224</code> Â· Invalid BVN: <code>22222222225</code> Â· Provider down:{" "}
            <code>22222222226</code> Â· Liveness fail: <code>22222222227</code>
          </p>
        </div>
      )}

      {/* LOADING */}
      {step === "loading" && !networkError && (
        <div className="flex justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-(--color-accent-yellow)" />
        </div>
      )}

      {/* PROFILE STEPS â€” each answer saved on its own, then status refetched */}
      {(PROFILE_STEPS as readonly string[]).includes(step as string) && (
        <ProfileVerificationFlow
          step={step as ProfileStep}
          skipBusiness={kyc?.steps.profile_business === "skipped"}
          onSaved={() => void loadStatus()}
        />
      )}

      {/* REGION (BVN is Nigeria-only) */}
      {step === "region" && (
        <div className="text-center space-y-4 py-12">
          <div className="mx-auto h-16 w-16 rounded-full bg-(--color-accent-yellow)/20 flex items-center justify-center">
            <Globe2 className="h-8 w-8 text-(--color-accent-yellow)" />
          </div>
          <h1 className="text-3xl font-bold text-(--text-primary)">Coming soon to your region</h1>
          <p className="text-(--text-secondary) max-w-md mx-auto">
            Account verification currently needs a Nigerian BVN. Invoicing, bookkeeping and the other
            business tools are available to you now.
          </p>
          <Button onClick={() => router.push("/dashboard")} className={primaryBtn}>
            Go to dashboard
          </Button>
        </div>
      )}

      {/* UNDER REVIEW */}
      {step === "review" && (
        <div className="text-center space-y-4 py-12">
          <div className="mx-auto h-16 w-16 rounded-full bg-(--color-accent-yellow)/20 flex items-center justify-center">
            <Clock className="h-8 w-8 text-(--color-accent-yellow)" />
          </div>
          <h1 className="text-3xl font-bold text-(--text-primary)">We&apos;re reviewing your details</h1>
          <p className="text-(--text-secondary) max-w-md mx-auto">
            The name on your BVN differs a lot from the name you signed up with, so our team is taking a
            quick look. We&apos;ll email you as soon as it&apos;s done.
          </p>
          <Button
            onClick={() => router.push("/dashboard")}
            variant="outline"
            className="w-full h-12 squircle-md text-sm font-medium border-(--border-color) text-(--text-primary) hover:bg-(--bg-secondary) cursor-pointer"
          >
            Back to dashboard
          </Button>
        </div>
      )}

      {/* STEP 1: IDENTITY */}
      {step === 1 && !showNameConfirmation && (
        <div className="space-y-8">
          <div className="space-y-3">
            <h1 className="text-4xl sm:text-5xl font-bold leading-[1.05] text-(--text-primary)">
              {legacyRef.current ? "Re-verify your identity" : "Verify your identity"}
            </h1>
            <p className="text-lg text-(--text-secondary) max-w-xl">
              {legacyRef.current
                ? "We're upgrading account security. Your account, balance and history stay exactly as they are. Enter your BVN and take a live selfie to re-verify."
                : "Enter your BVN and take a live selfie. We'll match your face to the photo on file."}
            </p>
          </div>

          <div className="squircle-lg bg-(--bg-primary) border border-(--border-color) p-6 sm:p-8 shadow-[var(--shadow-soft)] space-y-6">
            <div className="space-y-2">
              <Label htmlFor="idNumber" className="text-(--text-primary)">
                BVN Number
              </Label>
              <Input
                id="idNumber"
                inputMode="numeric"
                maxLength={11}
                value={idNumber}
                onChange={(e) => {
                  setIdNumber(e.target.value.replace(/\D/g, ""));
                  setIdentityError(null);
                }}
                placeholder="Enter 11 digits"
                disabled={identityLoading}
                className="h-14 squircle-md px-5 text-base tracking-widest border-(--border-color) bg-(--bg-secondary) text-(--text-primary)"
              />
              <p className="text-xs text-(--text-secondary)">Dial *565*0# on your registered phone to see your BVN.</p>
            </div>

            <div className="space-y-2">
              <Label className="text-(--text-primary)">Selfie</Label>
              <SelfieCapture
                onCapture={async (d: string) => setSelfie(await compressSelfie(d).catch(() => d))}
                onClear={() => setSelfie(null)}
                disabled={identityLoading}
                cameraEnabled={idNumber.length === 11}
                disabledHint="Enter your 11-digit BVN above to enable the camera."
              />
            </div>

            <div className="flex items-start gap-2 p-3 rounded-lg bg-(--color-accent-yellow)/10 border border-(--color-accent-yellow)/30">
              <Info className="h-4 w-4 text-(--color-accent-yellow) flex-shrink-0 mt-0.5" />
              <p className="text-sm text-(--text-primary)">
                Use good lighting, face the camera and take the selfie live. Photos of screens or printed
                photos are rejected.
              </p>
            </div>

            {identityError && errorBox(identityError)}

            <Button
              onClick={handleVerifyIdentity}
              disabled={identityLoading || idNumber.length !== 11 || !selfie}
              className={primaryBtn}
            >
              {identityLoading ? (
                <>
                  <Loader2 className="h-5 w-5 mr-2 animate-spin" />
                  Verifying your identity...
                </>
              ) : (
                "Verify Identity"
              )}
            </Button>
          </div>
        </div>
      )}

      {/* STEP 1: NAME CONFIRMATION */}
      {step === 1 && showNameConfirmation && (
        <div className="space-y-8">
          <div className="space-y-3 text-center">
            <div className="mx-auto h-20 w-20 rounded-full bg-(--color-lemon-green)/20 flex items-center justify-center">
              <BadgeCheck className="h-10 w-10 text-(--color-lemon-green)" strokeWidth={3} />
            </div>
            <h1 className="text-4xl sm:text-5xl font-bold leading-[1.05] text-(--text-primary)">
              Identity verified
            </h1>
            <p className="text-lg text-(--text-secondary) max-w-xl mx-auto">
              Here&apos;s the name on record. This is how your name will appear across Zidwell.
            </p>
          </div>

          <div className="squircle-lg bg-(--bg-primary) border-2 border-(--color-lemon-green)/40 p-6 sm:p-8 space-y-5">
            <div className="space-y-1">
              <p className="text-sm font-medium text-(--text-secondary)">Verified Name</p>
              <p className="text-2xl font-bold text-(--text-primary) tracking-tight">{verifiedName}</p>
            </div>
            {nameMatched === false && (
              <div className="flex items-start gap-2 p-3 rounded-lg bg-(--color-accent-yellow)/10 border border-(--color-accent-yellow)/30">
                <AlertCircle className="h-4 w-4 text-(--color-accent-yellow) flex-shrink-0 mt-0.5" />
                <p className="text-sm text-(--text-primary)">
                  The name on your BVN is slightly different from the name on your account.{" "}
                  {legacyRef.current
                    ? "Your account name will not change."
                    : "Your account will use the BVN-verified name above."}
                </p>
              </div>
            )}
          </div>

          <Button onClick={handleNameConfirmed} className={primaryBtn}>
            Continue
          </Button>
        </div>
      )}

      {/* STEP 2: PIN */}
      {step === 2 && (
        <div className="space-y-8">
          <div className="space-y-3">
            <h1 className="text-4xl sm:text-5xl font-bold leading-[1.05] text-(--text-primary)">
              Create your transaction PIN
            </h1>
            <p className="text-lg text-(--text-secondary) max-w-xl">
              You&apos;ll use this 4-digit PIN to authorize withdrawals and payments. Don&apos;t share it
              with anyone.
            </p>
          </div>

          <div className="squircle-lg bg-(--bg-primary) border border-(--border-color) p-6 sm:p-8 shadow-[var(--shadow-soft)] space-y-5">
            <div className="flex items-start gap-4">
              <div className="h-12 w-12 squircle-md bg-(--color-accent-yellow)/20 flex items-center justify-center flex-shrink-0">
                <Lock className="h-6 w-6 text-(--color-accent-yellow)" />
              </div>
              <div>
                <h3 className="font-semibold text-(--text-primary)">Keep it memorable but private</h3>
                <p className="text-sm text-(--text-secondary) mt-1">Avoid 1234, 0000, or your birth year.</p>
              </div>
            </div>

            <div className="space-y-4">
              {[
                { label: "Transaction PIN", value: pin, set: setPin },
                { label: "Confirm PIN", value: confirmPin, set: setConfirmPin },
              ].map((f) => (
                <div key={f.label} className="space-y-2">
                  <Label className="text-(--text-primary)">{f.label}</Label>
                  <Input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    placeholder="â€¢â€¢â€¢â€¢"
                    value={f.value}
                    onChange={(e) => f.set(e.target.value.replace(/\D/g, ""))}
                    disabled={pinLoading}
                    className="h-14 squircle-md px-5 text-base tracking-[0.5em] text-center border-(--border-color) bg-(--bg-secondary) text-(--text-primary)"
                  />
                </div>
              ))}
            </div>

            {pinError && errorBox(pinError)}

            <Button
              onClick={handleSavePin}
              disabled={pinLoading || pin.length !== 4 || confirmPin.length !== 4}
              className={primaryBtn}
            >
              {pinLoading ? (
                <>
                  <Loader2 className="h-5 w-5 mr-2 animate-spin" />
                  Saving...
                </>
              ) : (
                pinLabel
              )}
            </Button>
          </div>
        </div>
      )}

      {/* STEP 3: CAC */}
      {step === 3 && !showBusinessConfirmation && (
        <div className="space-y-8">
          <div className="space-y-3">
            <h1 className="text-4xl sm:text-5xl font-bold leading-[1.05] text-(--text-primary)">
              Verify your business
            </h1>
            <p className="text-lg text-(--text-secondary) max-w-xl">
              Enter your CAC registration number to verify your business.
            </p>
          </div>

          <div className="squircle-lg bg-(--bg-primary) border border-(--border-color) p-6 sm:p-8 shadow-[var(--shadow-soft)] space-y-5">
            <div className="flex items-start gap-4">
              <div className="h-12 w-12 squircle-md bg-(--color-accent-yellow)/20 flex items-center justify-center flex-shrink-0">
                <Building2 className="h-6 w-6 text-(--color-accent-yellow)" />
              </div>
              <div>
                <h3 className="font-semibold text-(--text-primary)">CAC number</h3>
                <p className="text-sm text-(--text-secondary) mt-1">
                  Found on your CAC certificate, e.g. RC1234567 or BN1234567.
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <Label className="text-(--text-primary)">CAC Number</Label>
              <Input
                placeholder="RC1234567"
                value={rcNumber}
                onChange={(e) => setRcNumber(e.target.value.toUpperCase())}
                disabled={cacLoading}
                className="h-14 squircle-md px-5 text-base border-(--border-color) bg-(--bg-secondary) text-(--text-primary)"
              />
            </div>

            {cacError && errorBox(cacError)}

            <Button onClick={handleVerifyCAC} disabled={cacLoading || !rcNumber.trim()} className={primaryBtn}>
              {cacLoading ? (
                <>
                  <Loader2 className="h-5 w-5 mr-2 animate-spin" />
                  Verifying CAC...
                </>
              ) : (
                "Verify Business"
              )}
            </Button>

            {kyc?.canDeclareUnregistered && (
              <button
                type="button"
                onClick={handleNotRegistered}
                disabled={cacLoading}
                className="w-full text-sm font-medium text-(--text-secondary) hover:text-(--text-primary) underline underline-offset-2 cursor-pointer disabled:opacity-50"
              >
                My business is not CAC-registered
              </button>
            )}
          </div>
        </div>
      )}

      {/* STEP 3: BUSINESS CONFIRMATION */}
      {step === 3 && showBusinessConfirmation && (
        <div className="space-y-8">
          <div className="space-y-3 text-center">
            <div className="mx-auto h-20 w-20 rounded-full bg-(--color-lemon-green)/20 flex items-center justify-center">
              <BadgeCheck className="h-10 w-10 text-(--color-lemon-green)" strokeWidth={3} />
            </div>
            <h1 className="text-4xl sm:text-5xl font-bold leading-[1.05] text-(--text-primary)">
              Business verified
            </h1>
            <p className="text-lg text-(--text-secondary) max-w-xl mx-auto">
              Here&apos;s the company name on record. This is how your business name will appear across
              Zidwell.
            </p>
          </div>
          <div className="squircle-lg bg-(--bg-primary) border-2 border-(--color-lemon-green)/40 p-6 sm:p-8 space-y-5">
            <div className="space-y-1">
              <p className="text-sm font-medium text-(--text-secondary)">Verified Company Name</p>
              <p className="text-2xl font-bold text-(--text-primary) tracking-tight">
                {verifiedBusinessName}
              </p>
            </div>
          </div>
          <Button onClick={handleBusinessConfirmed} className={primaryBtn}>
            Continue
          </Button>
        </div>
      )}

      {/* PROVISIONING */}
      {step === "provisioning" && (
        <div className="text-center space-y-6 py-16">
          <div className="mx-auto h-16 w-16 rounded-full bg-(--color-accent-yellow)/20 flex items-center justify-center">
            <Loader2 className="h-8 w-8 animate-spin text-(--color-accent-yellow)" />
          </div>
          <div className="space-y-2">
            <h2 className="text-2xl font-bold text-(--text-primary)">Creating your account...</h2>
            <p className="text-(--text-secondary)">
              This takes a few seconds. Don&apos;t close this page.
            </p>
          </div>
        </div>
      )}

      {/* SUCCESS â€” NEW BUSINESS USER AWAITING ACTIVATION */}
      {step === "success" && account && kyc?.activationRequired && !kyc?.activationPaid && (
        <div className="space-y-8 text-center">
          <div className="mx-auto h-20 w-20 rounded-full bg-(--color-accent-yellow)/20 flex items-center justify-center">
            <BadgeCheck className="h-10 w-10 text-(--color-accent-yellow)" strokeWidth={3} />
          </div>
          <div className="space-y-2">
            <h1 className="text-4xl font-bold text-(--text-primary)">
              Almost there â€” activate your account
            </h1>
            <p className="text-lg text-(--text-secondary) max-w-xl mx-auto">
              Deposit <strong>â‚¦2,000 or more</strong> into the account below. We&apos;ll debit a one-time{" "}
              <strong>â‚¦1,000</strong> activation fee; the rest stays in your wallet.
            </p>
          </div>

          <div className="squircle-lg bg-(--bg-primary) border border-(--border-color) p-6 sm:p-8 shadow-[var(--shadow-soft)] space-y-5 text-left">
            <div className="space-y-1">
              <p className="text-sm text-(--text-secondary) font-medium">Bank Name</p>
              <p className="text-lg font-semibold text-(--text-primary)">{account.bankName}</p>
            </div>
            <div className="space-y-1">
              <p className="text-sm text-(--text-secondary) font-medium">Account Name</p>
              <p className="text-lg font-semibold text-(--text-primary)">{account.accountName}</p>
            </div>
            <div className="space-y-2">
              <p className="text-sm text-(--text-secondary) font-medium">Account Number</p>
              <div className="flex items-center gap-3 flex-wrap">
                <p className="text-2xl font-bold tracking-widest text-(--text-primary)">
                  {account.accountNumber}
                </p>
                <button
                  onClick={handleCopy}
                  className={cn(
                    "h-10 px-4 squircle-md text-sm font-semibold flex items-center gap-2 transition-colors cursor-pointer",
                    copied
                      ? "bg-(--color-lemon-green) text-white"
                      : "bg-(--bg-secondary) text-(--text-primary) border border-(--border-color)",
                  )}
                >
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <Button
              onClick={handleActivationCheck}
              disabled={activationChecking}
              className={primaryBtn}
            >
              {activationChecking ? (
                <>
                  <Loader2 className="h-5 w-5 mr-2 animate-spin" />
                  Checkingâ€¦
                </>
              ) : (
                "I've made the deposit"
              )}
            </Button>
            <Button
              onClick={() => router.push("/dashboard")}
              variant="outline"
              className="w-full h-12 squircle-md text-sm font-medium border-(--border-color) text-(--text-primary) hover:bg-(--bg-secondary) cursor-pointer"
            >
              Go to dashboard instead
            </Button>
          </div>
        </div>
      )}

      {/* SUCCESS â€” ACCOUNT READY */}
      {step === "success" && account && (!kyc?.activationRequired || kyc?.activationPaid) && (
        <div className="space-y-8 text-center">
          <div className="mx-auto h-20 w-20 rounded-full bg-(--color-lemon-green)/20 flex items-center justify-center">
            <Check className="h-10 w-10 text-(--color-lemon-green)" strokeWidth={3} />
          </div>
          <div className="space-y-2">
            <h1 className="text-4xl font-bold text-(--text-primary)">You&apos;re verified!</h1>
            <p className="text-(--text-secondary)">Your Zidwell account is ready to use.</p>
          </div>

          <div className="squircle-lg bg-(--bg-primary) border border-(--border-color) p-6 sm:p-8 shadow-[var(--shadow-soft)] space-y-5 text-left">
            <div className="space-y-1">
              <p className="text-sm text-(--text-secondary) font-medium">Bank Name</p>
              <p className="text-lg font-semibold text-(--text-primary)">{account.bankName}</p>
            </div>
            <div className="space-y-1">
              <p className="text-sm text-(--text-secondary) font-medium">Account Name</p>
              <p className="text-lg font-semibold text-(--text-primary)">{account.accountName}</p>
            </div>
            <div className="space-y-2">
              <p className="text-sm text-(--text-secondary) font-medium">Account Number</p>
              <div className="flex items-center gap-3 flex-wrap">
                <p className="text-2xl font-bold tracking-widest text-(--text-primary)">
                  {account.accountNumber}
                </p>
                <button
                  onClick={handleCopy}
                  className={cn(
                    "h-10 px-4 squircle-md text-sm font-semibold flex items-center gap-2 transition-colors cursor-pointer",
                    copied
                      ? "bg-(--color-lemon-green) text-white"
                      : "bg-(--bg-secondary) text-(--text-primary) border border-(--border-color)",
                  )}
                >
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
            <div className="text-xs text-(--text-secondary) pt-2 border-t border-(--border-color)">
              Provider: <span className="font-semibold uppercase">{account.provider}</span>
              {" Â· "}Type:{" "}
              <span className="font-semibold capitalize">{account.accountType.replace(/_/g, " ")}</span>
            </div>
          </div>

          <Button
            onClick={() => router.push("/dashboard")}
            className={primaryBtn}
          >
            Go to dashboard
          </Button>
        </div>
      )}

      {/* SUCCESS â€” LEGACY USER / NO NEW ACCOUNT. Never show this unless the
          server confirms identity is actually verified. */}
      {step === "success" && !account && kyc?.complete && kyc.steps.identity === "done" && (
        <div className="text-center space-y-6 py-12">
          <div className="mx-auto h-20 w-20 rounded-full bg-(--color-lemon-green)/20 flex items-center justify-center">
            <BadgeCheck className="h-10 w-10 text-(--color-lemon-green)" strokeWidth={3} />
          </div>
          <div className="space-y-2">
            <h1 className="text-4xl font-bold text-(--text-primary)">You&apos;re verified!</h1>
            <p className="text-(--text-secondary) max-w-md mx-auto">
              Your identity has been re-verified. Your account, balance and history are unchanged.
            </p>
          </div>
          <Button
            onClick={() => router.push("/dashboard")}
            className={primaryBtn}
          >
            Go to dashboard
          </Button>
        </div>
      )}

      {/* Safety net: never render a blank success screen for an unfinished flow. */}
      {step === "success" &&
        !account &&
        (!kyc?.complete || kyc.steps.identity !== "done") &&
        !networkError && (
          <div className="text-center space-y-6 py-12">
            {errorBox("Verification isn't complete yet. Let's continue.")}
            <Button onClick={() => void loadStatus()} className={primaryBtn}>
              Check status again
            </Button>
          </div>
        )}
    </div>
  );
};

export default IdentityVerificationFlow;

```

## app\verification\_components\ProfileVerificationFlow.tsx

```ts
// app/verification/_components/ProfileVerificationFlow.tsx
// The onboarding questions old accounts never answered, implemented as real
// verification steps. Every step is saved on its own through
// POST /api/verify/profile with a `section`, then the parent re-reads
// GET /api/verify/status â€” exactly how identity / PIN / CAC work.

"use client";

import { useState, type ReactNode } from "react";
import {
  AlertCircle,
  Loader2,
} from "lucide-react";
import { Button } from "@/app/components/ui/button";
import { Input } from "@/app/components/ui/input";
import { Label } from "@/app/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/app/components/ui/select";
import { api, ApiError } from "@/lib/kyc/api-client";
import { cn } from "@/lib/utils";
import {
  PURPOSES,
  BUSINESS_TYPES,
  TEAM_SIZES,
  HEARD_FROM,
  ATTRACTIONS,
} from "@/lib/kyc/profile-options";

export const PROFILE_STEPS = [
  "profile_region",
  "profile_purpose",
  "profile_business",
  "profile_preferences",
] as const;
export type ProfileStep = (typeof PROFILE_STEPS)[number];

interface ProfileVerificationFlowProps {
  step: ProfileStep;
  // Server says the business step doesn't apply (personal account).
  skipBusiness?: boolean;
  // Called after a successful save so the server can choose the next step.
  onSaved: () => void;
}

const ProfileVerificationFlow = ({
  step,
  skipBusiness = false,
  onSaved,
}: ProfileVerificationFlowProps) => {
  const [form, setForm] = useState({
    region: "nigeria" as "nigeria" | "outside",
    purpose: "" as "" | "personal" | "business",
    heardFrom: "",
    attractions: [] as string[],
    isBusinessRegistered: null as boolean | null,
    businessName: "",
    businessType: "",
    teamSize: "",
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeSteps = PROFILE_STEPS.filter(
    (s) => s !== "profile_business" || (!skipBusiness && form.purpose !== "personal"),
  );
  const stepNumber = Math.max(1, activeSteps.indexOf(step) + 1);

  const primaryBtn =
    "w-full h-14 squircle-md text-base font-semibold bg-(--color-accent-yellow) text-(--color-ink) hover:opacity-90 disabled:opacity-50 cursor-pointer";

  const errorBox = (msg: string) => (
    <div className="flex items-start gap-2 p-3 rounded-lg bg-red-500/10 border border-red-500/30">
      <AlertCircle className="h-4 w-4 text-red-500 flex-shrink-0 mt-0.5" />
      <p className="text-sm text-red-600 dark:text-red-400">{msg}</p>
    </div>
  );

  const toggleAttraction = (value: string) =>
    setForm((p) => ({
      ...p,
      attractions: p.attractions.includes(value)
        ? p.attractions.filter((a) => a !== value)
        : [...p.attractions, value],
    }));

  const canSaveBusiness =
    form.isBusinessRegistered !== null &&
    form.businessType !== "" &&
    form.teamSize !== "" &&
    (form.isBusinessRegistered !== true || form.businessName.trim().length > 1);

  const payloadFor = (): Record<string, unknown> | null => {
    if (step === "profile_region") return { region: form.region };
    if (step === "profile_purpose") {
      return form.purpose ? { purpose: form.purpose } : null;
    }
    if (step === "profile_business") {
      if (!canSaveBusiness) return null;
      return {
        isBusinessRegistered: form.isBusinessRegistered,
        businessName: form.businessName,
        businessType: form.businessType,
        teamSize: form.teamSize,
      };
    }
    if (!form.heardFrom) return null;
    return { heardFrom: form.heardFrom, attractions: form.attractions };
  };

  const save = async () => {
    if (loading) return;
    const payload = payloadFor();
    if (!payload) {
      setError(
        step === "profile_purpose"
          ? "Choose personal or business."
          : step === "profile_business"
            ? "Complete your business details."
            : "Tell us how you heard about us.",
      );
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await api("/api/verify/profile", {
        method: "POST",
        body: JSON.stringify({ section: step.replace("profile_", ""), ...payload }),
      });
      onSaved();
    } catch (e) {
      const err = e as ApiError;
      setError(err.message);
      if (err.code === "NETWORK" || err.retryable) {
        setError(`${err.message} Tap â€œSave & continueâ€ to try again.`);
      }
    } finally {
      setLoading(false);
    }
  };

  const shell = (title: string, description: string, body: ReactNode) => (
    <div className="space-y-8">
      <div className="space-y-4">
        <div className="flex items-center justify-between text-sm">
          <span className="font-semibold text-(--color-accent-yellow) uppercase tracking-widest text-xs">
            Profile setup Â· Step {stepNumber} of {activeSteps.length}
          </span>
          <span className="text-(--text-secondary) tabular-nums">
            {stepNumber} / {activeSteps.length}
          </span>
        </div>
        <div className="h-2 w-full bg-(--bg-secondary) rounded-full overflow-hidden">
          <div
            className="h-full bg-(--color-accent-yellow) rounded-full transition-all duration-500"
            style={{ width: `${(stepNumber / activeSteps.length) * 100}%` }}
          />
        </div>
        <div className="space-y-3 pt-2">
          <h1 className="text-4xl sm:text-5xl font-bold leading-[1.05] text-(--text-primary)">
            {title}
          </h1>
          <p className="text-lg text-(--text-secondary) max-w-xl">{description}</p>
        </div>
      </div>

      <div className="squircle-lg bg-(--bg-primary) border border-(--border-color) p-6 sm:p-8 shadow-[var(--shadow-soft)] space-y-6">
        {body}
        {error && errorBox(error)}
        <Button onClick={() => void save()} disabled={loading || !payloadFor()} className={primaryBtn}>
          {loading ? (
            <>
              <Loader2 className="h-5 w-5 mr-2 animate-spin" />
              Saving...
            </>
          ) : (
            "Save & continue"
          )}
        </Button>
      </div>
    </div>
  );

  if (step === "profile_region") {
    return shell(
      "Where are you based?",
      "This helps us show the right verification options for you.",
      <div className="space-y-3">
        <Label className="text-(--text-primary)">Region</Label>
        <div className="grid grid-cols-2 gap-3">
          {(["nigeria", "outside"] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setForm((p) => ({ ...p, region: r }))}
              className={cn(
                "h-12 squircle-md text-sm font-semibold border transition-colors cursor-pointer",
                form.region === r
                  ? "border-(--color-accent-yellow) bg-(--color-accent-yellow)/10 text-(--text-primary)"
                  : "border-(--border-color) bg-(--bg-secondary) text-(--text-secondary) hover:text-(--text-primary)",
              )}
            >
              {r === "nigeria" ? "Nigeria" : "Outside Nigeria"}
            </button>
          ))}
        </div>
        {form.region === "outside" && (
          <p className="text-xs text-(--text-secondary)">
            BVN verification is currently available in Nigeria only. You can still use the other
            business tools.
          </p>
        )}
      </div>,
    );
  }

  if (step === "profile_purpose") {
    return shell(
      "What do you use Zidwell for?",
      "Your answer decides which verification steps you'll see.",
      <div className="space-y-3">
        <Label className="text-(--text-primary)">Purpose</Label>
        <div className="grid grid-cols-2 gap-3">
          {PURPOSES.map((purpose) => (
            <button
              key={purpose}
              type="button"
              onClick={() =>
                setForm((p) => ({
                  ...p,
                  purpose,
                  ...(purpose === "personal"
                    ? {
                        isBusinessRegistered: null,
                        businessName: "",
                        businessType: "",
                        teamSize: "",
                      }
                    : {}),
                }))
              }
              className={cn(
                "h-12 squircle-md text-sm font-semibold border transition-colors cursor-pointer capitalize",
                form.purpose === purpose
                  ? "border-(--color-accent-yellow) bg-(--color-accent-yellow)/10 text-(--text-primary)"
                  : "border-(--border-color) bg-(--bg-secondary) text-(--text-secondary) hover:text-(--text-primary)",
              )}
            >
              {purpose}
            </button>
          ))}
        </div>
      </div>,
    );
  }

  if (step === "profile_business") {
    return shell(
      "Tell us about your business",
      "These details are saved before we continue with identity verification.",
      <div className="space-y-6">
        <div className="space-y-3">
          <Label className="text-(--text-primary)">Is your business CAC-registered?</Label>
          <div className="grid grid-cols-2 gap-3">
            {([true, false] as const).map((val) => (
              <button
                key={String(val)}
                type="button"
                onClick={() => setForm((p) => ({ ...p, isBusinessRegistered: val }))}
                className={cn(
                  "h-12 squircle-md text-sm font-semibold border transition-colors cursor-pointer",
                  form.isBusinessRegistered === val
                    ? "border-(--color-accent-yellow) bg-(--color-accent-yellow)/10 text-(--text-primary)"
                    : "border-(--border-color) bg-(--bg-secondary) text-(--text-secondary) hover:text-(--text-primary)",
                )}
              >
                {val ? "Yes" : "No"}
              </button>
            ))}
          </div>
        </div>

        {form.isBusinessRegistered === true && (
          <div className="space-y-2">
            <Label htmlFor="profileBusinessName" className="text-(--text-primary)">
              Business name (as on CAC certificate)
            </Label>
            <Input
              id="profileBusinessName"
              value={form.businessName}
              onChange={(e) => setForm((p) => ({ ...p, businessName: e.target.value }))}
              placeholder="e.g. Abbalolo Ventures"
              className="h-14 squircle-md px-5 text-base border-(--border-color) bg-(--bg-secondary) text-(--text-primary)"
            />
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label className="text-(--text-primary)">Business type</Label>
            <Select
              value={form.businessType}
              onValueChange={(v) => setForm((p) => ({ ...p, businessType: v }))}
            >
              <SelectTrigger className="h-14 squircle-md border-(--border-color) bg-(--bg-secondary) text-(--text-primary)">
                <SelectValue placeholder="Select type" />
              </SelectTrigger>
              <SelectContent>
                {BUSINESS_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {t}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label className="text-(--text-primary)">Team size</Label>
            <Select
              value={form.teamSize}
              onValueChange={(v) => setForm((p) => ({ ...p, teamSize: v }))}
            >
              <SelectTrigger className="h-14 squircle-md border-(--border-color) bg-(--bg-secondary) text-(--text-primary)">
                <SelectValue placeholder="Select size" />
              </SelectTrigger>
              <SelectContent>
                {TEAM_SIZES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {t}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>,
    );
  }

  return shell(
    "A couple of quick preferences",
    "This helps us understand how people find Zidwell.",
    <div className="space-y-6">
      <div className="space-y-2">
        <Label className="text-(--text-primary)">How did you hear about us?</Label>
        <Select
          value={form.heardFrom}
          onValueChange={(v) => setForm((p) => ({ ...p, heardFrom: v }))}
        >
          <SelectTrigger className="h-14 squircle-md border-(--border-color) bg-(--bg-secondary) text-(--text-primary)">
            <SelectValue placeholder="Select an option" />
          </SelectTrigger>
          <SelectContent>
            {HEARD_FROM.map((h) => (
              <SelectItem key={h} value={h}>
                {h}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-3">
        <Label className="text-(--text-primary)">What attracted you to Zidwell?</Label>
        <div className="flex flex-wrap gap-2">
          {ATTRACTIONS.map((a) => (
            <button
              key={a}
              type="button"
              onClick={() => toggleAttraction(a)}
              className={cn(
                "px-4 h-10 squircle-md text-sm font-medium border transition-colors cursor-pointer",
                form.attractions.includes(a)
                  ? "border-(--color-accent-yellow) bg-(--color-accent-yellow)/10 text-(--text-primary)"
                  : "border-(--border-color) bg-(--bg-secondary) text-(--text-secondary) hover:text-(--text-primary)",
              )}
            >
              {a}
            </button>
          ))}
        </div>
      </div>
    </div>,
  );
};

export default ProfileVerificationFlow;

```

## app\verification\page.tsx

```ts
// app/verification/page.tsx
"use client";

import { Suspense } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import IdentityVerificationFlow from "@/app/verification/_components/IdentityVerificationFlow";

function VerificationPageInner() {
  const router = useRouter();

  return (
    <div className="min-h-screen bg-(--bg-primary)">
      <header className="sticky top-0 z-40 bg-(--bg-primary)/85 backdrop-blur-md border-b border-(--border-color)">
        <div className="mx-auto max-w-2xl px-5 py-3 flex items-center gap-3">
          <button
            onClick={() => router.push("/dashboard")}
            className="h-10 w-10 -ml-2 rounded-full flex items-center justify-center hover:bg-(--bg-secondary) transition-colors cursor-pointer"
            aria-label="Back to dashboard"
          >
            <ArrowLeft className="h-5 w-5 text-(--text-primary)" />
          </button>
          <span className="text-sm font-medium text-(--text-secondary)">
            Back to dashboard
          </span>
        </div>
      </header>

      <main className="mx-auto w-full max-w-2xl px-5 pt-10 pb-16 sm:pt-16">
        <IdentityVerificationFlow />
      </main>
    </div>
  );
}

export default function VerificationPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-(--bg-primary)">
          <div className="animate-spin rounded-full h-12 w-12 border-4 border-(--border-color) border-t-(--color-accent-yellow) rounded-full" />
        </div>
      }
    >
      <VerificationPageInner />
    </Suspense>
  );
}

```

## app\api\verify\profile\route.tsx

```ts
// app/api/verify/profile/route.ts
// Collects what the NEW signup asks and old accounts never provided â€” but as
// real verification steps. Each section is saved on its own and the client
// re-reads /api/verify/status after every save, exactly like identity/PIN/CAC.
//
// Sections: region -> purpose -> business -> preferences
import { verifyRoute } from "@/lib/api/verify-route";
import { getKycStatus } from "@/lib/kyc/status";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import {
  PURPOSES,
  BUSINESS_TYPES,
  TEAM_SIZES,
  HEARD_FROM,
  ATTRACTIONS,
} from "@/lib/kyc/profile-options";

const has = (list: readonly string[], v: unknown) => typeof v === "string" && list.includes(v);
const nowIso = () => new Date().toISOString();

export const POST = verifyRoute(async ({ user, req, respond }) => {
  const db = getSupabaseAdmin() as any;
  const b = await req.json().catch(() => ({}) as any);

  const section = b.section;
  if (!["region", "purpose", "business", "preferences"].includes(section)) {
    return respond(
      { error: "Unknown profile step.", code: "INVALID_SECTION" },
      400,
    );
  }

  // Region comes first. It can be outside Nigeria, in which case verification
  // is blocked â€” but the answer must still be saved.
  if (section === "region") {
    if (b.region !== "nigeria" && b.region !== "outside") {
      return respond(
        { error: "Select where you're based.", code: "INVALID_REGION" },
        400,
      );
    }
    const { error } = await db
      .from("users")
      .update({ region: b.region, updated_at: nowIso() })
      .eq("id", user.id);
    if (error) {
      return respond(
        { error: "We couldn't save that. Please try again.", code: "DB_UPDATE_FAILED", retryable: true },
        500,
      );
    }
    return respond({ success: true, section });
  }

  const st = await getKycStatus(user.id);
  if (st.blocked) {
    return respond(
      { error: "Verification isn't available in your region yet.", code: "REGION_UNSUPPORTED" },
      403,
    );
  }

  const { data: me } = await db
    .from("users")
    .select("purpose")
    .eq("id", user.id)
    .single();

  // â”€â”€ STEP 2: purpose â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if (section === "purpose") {
    if (!has(PURPOSES, b.purpose)) {
      return respond(
        { error: "Tell us if you use Zidwell for personal or business.", code: "INVALID_PURPOSE" },
        400,
      );
    }
    const { error } = await db
      .from("users")
      .update({
        purpose: b.purpose,
        // Business details are saved in the next step. Default false so the
        // column stays valid until the business step sets the real answer.
        is_business_registered: false,
        updated_at: nowIso(),
      })
      .eq("id", user.id);
    if (error) {
      return respond(
        { error: "We couldn't save that. Please try again.", code: "DB_UPDATE_FAILED", retryable: true },
        500,
      );
    }
    // A business that was previously marked unregistered must be re-checked.
    if (b.purpose === "business") {
      await db
        .from("businesses")
        .update({ verification_status: "pending", updated_at: nowIso() })
        .eq("user_id", user.id)
        .eq("verification_status", "unregistered");
    }
    return respond({ success: true, section });
  }

  // â”€â”€ STEP 3: business details â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if (section === "business") {
    if (me?.purpose !== "business") {
      return respond(
        { error: "Finish the previous step first.", code: "WRONG_STEP" },
        409,
      );
    }
    if (typeof b.isBusinessRegistered !== "boolean") {
      return respond(
        { error: "Tell us whether your business is CAC-registered.", code: "INVALID_REGISTERED" },
        400,
      );
    }
    if (!has(BUSINESS_TYPES, b.businessType) || !has(TEAM_SIZES, b.teamSize)) {
      return respond(
        { error: "Choose your business type and team size.", code: "INVALID_BUSINESS" },
        400,
      );
    }
    const name = String(b.businessName ?? "").trim().slice(0, 150);
    if (b.isBusinessRegistered && name.length < 2) {
      return respond(
        { error: "Enter your business name as it appears on your CAC certificate.", code: "NAME_REQUIRED" },
        400,
      );
    }

    const { data: existing } = await db
      .from("businesses")
      .select("id, business_name, signup_business_name, cac_verified, verification_status")
      .eq("user_id", user.id)
      .maybeSingle();

    const verificationStatus = b.isBusinessRegistered
      ? existing?.cac_verified
        ? existing.verification_status
        : "pending"
      : "unregistered";

    const fields = {
      business_type: b.businessType,
      team_size: b.teamSize,
      is_registered: b.isBusinessRegistered,
      verification_status: verificationStatus,
      updated_at: nowIso(),
    };

    let saveError: any = null;
    if (existing) {
      ({ error: saveError } = await db
        .from("businesses")
        .update({
          ...fields,
          ...(name ? { business_name: name } : {}),
          signup_business_name: existing.signup_business_name || name || null,
        })
        .eq("id", existing.id));
    } else {
      ({ error: saveError } = await db.from("businesses").insert({
        user_id: user.id,
        business_name: name || "Unnamed business",
        signup_business_name: name || null,
        ...fields,
        business_kyc_completed: false,
      }));
    }
    if (saveError) {
      return respond(
        { error: "We couldn't save your business details. Please try again.", code: "DB_UPDATE_FAILED", retryable: true },
        500,
      );
    }

    const { error: userError } = await db
      .from("users")
      .update({
        is_business_registered: b.isBusinessRegistered,
        updated_at: nowIso(),
      })
      .eq("id", user.id);
    if (userError) {
      return respond(
        { error: "We couldn't save that. Please try again.", code: "DB_UPDATE_FAILED", retryable: true },
        500,
      );
    }
    return respond({ success: true, section });
  }

  // â”€â”€ STEP 4: preferences â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if (!has(HEARD_FROM, b.heardFrom)) {
    return respond(
      { error: "Tell us how you heard about us.", code: "INVALID_HEARD_FROM" },
      400,
    );
  }
  const attractions = Array.isArray(b.attractions)
    ? (b.attractions as unknown[]).filter((a) => has(ATTRACTIONS, a)).slice(0, 10)
    : [];

  const { error } = await db
    .from("users")
    .update({
      heard_from: b.heardFrom,
      attractions: attractions.length ? attractions : null,
      updated_at: nowIso(),
    })
    .eq("id", user.id);
  if (error) {
    return respond(
      { error: "We couldn't save that. Please try again.", code: "DB_UPDATE_FAILED", retryable: true },
      500,
    );
  }
  return respond({ success: true, section });
});

```

## app\api\transfer-balance\route.ts

```ts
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
} from "../webhook/helpers/email-helpers";
import {
  calculateFees,
  checkTransferLimits,
  type AccountTier,
} from "@/lib/fee";
import { upsertSavedBankAccount } from "@/lib/saved-accounts";
import { getKycStatus } from "@/lib/kyc/status";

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

    // ─── New-business activation gate ───
    const activationStatus = await getKycStatus(userId);
    if (activationStatus.activationRequired && !activationStatus.activationPaid) {
      const response = NextResponse.json(
        {
          message:
            "Activate your business account first. Deposit ₦2,000 or more to your virtual account — ₦1,000 is deducted as a one-time activation fee.",
          code: "ACTIVATION_REQUIRED",
          activationRequired: true,
          activationFee: activationStatus.activationFee,
          activationMinDeposit: activationStatus.activationMinDeposit,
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

```

## app\api\p2p-transfer\route.ts

```ts
// app/api/p2p-transfer/route.ts
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getKycStatus } from "@/lib/kyc/status";

const supabaseAdmin = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Compensating refund helper
//
// Creates a NEW refund transaction row and credits the wallet back via
// mutate_wallet_balance. This is deliberately separate from the original
// debit tx so the debit row's balance_before / balance_after / deducted_at
// are NOT overwritten by the rollback (the bug in the old code).
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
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
      description: `Compensating refund â€” ${reason}`,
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

export async function POST(req: NextRequest) {
  try {
    const cookieHeader = req.headers.get("cookie") || "";
    if (!cookieHeader.includes("sb-access-token")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const {
      sender_id,
      receiver_email,
      amount,
      pin,                 // âœ… NEW â€” required, same as transfer-balance
      narration,
      invoice_reference,
      invoicePaymentData,
      invoiceTxRef,
    } = body;

    // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // VALIDATION
    // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    if (!sender_id || !receiver_email || !amount) {
      return NextResponse.json(
        { error: "sender_id, receiver_email, and amount are required" },
        { status: 400 },
      );
    }

    if (!pin || !/^\d{4,6}$/.test(String(pin))) {
      return NextResponse.json(
        { error: "Valid transaction PIN is required" },
        { status: 400 },
      );
    }

    const parsedAmount = Number(amount);
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      return NextResponse.json({ error: "Invalid amount" }, { status: 400 });
    }

    // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // SENDER LOOKUP + FREEZE CHECK
    // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const { data: sender, error: senderError } = await supabaseAdmin
      .from("users")
      .select("id, email, wallet_balance, wallet_frozen, wallet_freeze_reason")
      .eq("id", sender_id)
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

    // â”€â”€â”€ New-business activation gate â”€â”€â”€
    const activationStatus = await getKycStatus(sender_id);
    if (activationStatus.activationRequired && !activationStatus.activationPaid) {
      return NextResponse.json(
        {
          error:
            "Activate your business account first. Deposit â‚¦2,000 or more to your virtual account â€” â‚¦1,000 is deducted as a one-time activation fee.",
          code: "ACTIVATION_REQUIRED",
          activationRequired: true,
          activationFee: activationStatus.activationFee,
          activationMinDeposit: activationStatus.activationMinDeposit,
        },
        { status: 409 },
      );
    }

    // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // RECEIVER LOOKUP + FREEZE CHECK
    // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const { data: receiver, error: receiverError } = await supabaseAdmin
      .from("users")
      .select("id, email, wallet_balance, wallet_frozen")
      .eq("email", receiver_email)
      .single();

    if (receiverError || !receiver) {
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

    // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // FEE CALCULATION
    // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const isInvoicePayment = !!invoicePaymentData;
    const platformFee = isInvoicePayment ? parsedAmount * 0.02 : 0;
    const transferRef =
      invoiceTxRef || `P2P_${Date.now()}_${sender.id.slice(0, 8)}`;

    // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // 1ï¸âƒ£ DEBIT SENDER â€” atomic, PIN-checked, freeze-checked, idempotent
    // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const { data: debitResult, error: debitError } = await supabaseAdmin.rpc(
      "deduct_wallet_balance",
      {
        p_user_id: sender.id,
        p_amount: parsedAmount,
        p_transaction_type: "p2p_transfer",
        p_reference: transferRef,
        p_description: narration || `Transfer to ${receiver_email}`,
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
      const httpStatus =
        debitResult?.status === "PIN_LOCKED" ? 429 : 400;
      return NextResponse.json(
        {
          error: statusMap[debitResult?.status] || "Transfer failed",
          status: debitResult?.status,
        },
        { status: httpStatus },
      );
    }

    // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // 2ï¸âƒ£ CREATE RECEIVER TX (pending) + CREDIT VIA mutate
    // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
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

      // ðŸ” Compensating refund â€” separate row, original debit untouched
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

      // ðŸ” Compensating refund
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

    // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // 3ï¸âƒ£ PLATFORM FEE (invoice payments only)
    // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    if (platformFee > 0) {
      const { error: feeError } = await supabaseAdmin.rpc(
        "deduct_wallet_balance",
        {
          p_user_id: receiver.id,
          p_amount: platformFee,
          p_transaction_type: "platform_fee",
          p_reference: `PLATFORM_FEE_${transferRef}`,
          p_description: `2% platform fee for invoice ${
            invoicePaymentData.invoice_reference || invoiceTxRef
          }`,
          p_pin: null, // platform fee is forced â€” no user PIN required
          p_idempotency_key: `platform_fee_${transferRef}`,
        },
      );

      if (feeError) {
        // Non-fatal: money already moved. Log for ops reconciliation.
        console.error("[p2p] platform fee deduction failed:", feeError);
      }
    }

    // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // 4ï¸âƒ£ RESPONSE
    // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    return NextResponse.json({
      success: true,
      transfer_reference: transferRef,
      sender_transaction_id: debitResult.tx_id,
      receiver_transaction_id: receiverTx.id,
      amount_sent: parsedAmount,
      platform_fee: platformFee,
      amount_received: receiverCreditAmount,
      sender_new_balance: debitResult.new_balance,
      receiver_new_balance: creditResult,
    });
  } catch (err: any) {
    console.error("[p2p] transfer error:", err);
    return NextResponse.json(
      { error: "Internal server error", detail: err?.message },
      { status: 500 },
    );
  }
}
```

## Supabase SQL - keep only the 6-parameter mutate_wallet_balance

```sql
DROP FUNCTION IF EXISTS public.mutate_wallet_balance(uuid, numeric, uuid, text);
DROP FUNCTION IF EXISTS public.mutate_wallet_balance(uuid, numeric, uuid, text, text);

SELECT p.proname, pg_get_function_arguments(p.oid) AS args
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'mutate_wallet_balance';
```

## Verified-only access protection (final pass)

### New shared definitions
- `lib/kyc/routes.ts` — single list of KYC-required pages, prefix/child matching, and safe root-relative `redirect` parsing.
- `lib/kyc/access.ts` — the only verified predicate: `kyc.complete && kyc.steps.identity === "done" && !kyc.blocked`. Carries activation state separately so the fee never becomes a KYC gate.
- `lib/api/require-kyc.ts` — route-handler guard used by money/service APIs; authenticates the session, checks body `userId` ownership, then applies `getKycAccess()`.

### Server and client wiring
- `proxy.ts` now uses the shared route list, matches nested child routes, and redirects direct visits to `/verification?redirect=<original-path+query>` with a short-lived message cookie.
- `/api/user/me` and `/api/login` expose `kycVerified`, `kycComplete`, `kycNextStep`, `kycCohort`, and `reverificationRequired`; legacy `bvnVerification` remains for display only.
- `app/context/userData.tsx`, `ProtectedLink.tsx`, `DashboardSidebar.tsx`, `FeatureCards.tsx`, `Balance-card.tsx`, `VerificationBadge.tsx`, store wallet/PIN UI, and `/verification` all use `kycVerified`.
- `verificationModalContext.tsx` accepts a safe redirect target and carries it into the verification page; the page uses it only for manual exit buttons (no auto-redirect).
- Existing users (`kyc_cohort = "existing"`) with legacy `bvn_verification = "verified"` are still blocked until profile questions + Prembly identity are done; PIN/provisioning/activation remain skipped.

### API gates added
- Transfers: `/api/transfer-balance`, `/api/p2p-transfer`.
- Services: `/api/buy-airtime`, `/api/buy-data-bundle`, `/api/buy-cable-tv`, `/api/buy-electricity`, `/api/deduct-funds`, `/api/generate-virtual-account`, `/api/find-user-wallet-id`.
- Store money actions: `/api/store/create`, `/api/store/wallet/withdraw`, `/api/store/wallet/debit`.
- PIN actions: update, request reset, request OTP, verify OTP, reset.
- Activation is still enforced separately in `lib/activation.ts` via the six-parameter `mutate_wallet_balance` RPC and manual retry at `/api/activate-account`.

### Activation final fixes
- `activationRequired(user, business)` now includes `businesses.cac_verified`, so the fee is never advertised before CAC verification. `processActivation()` keeps the same check as defense in depth.
- The success card and dashboard banner use the exact required copy: `₦1,000 will be deducted; the rest stays in your wallet.`
- Reloading after provisioning rehydrates account details from `/api/user/me` or the `alreadyProvisioned` response, so a new registered business still sees the ₦2,000 deposit card and manual activation button.
- A retry after a failed `activation_paid` write now reconciles the successful fee transaction and flips the flag without a second debit. A still-pending fee transaction is replayed with the same idempotency key before finalizing.

### Font fix
- `app/fonts.ts` uses `next/font/local` with self-hosted `app/fonts/*.woff2`; removed `next/font/google` imports and Google preconnects.

### Regression tests
- `tests/lib/kyc/routes.test.ts`, `tests/lib/kyc/access.test.ts`, `tests/lib/kyc/access-server.test.ts`, `tests/lib/api/require-kyc.test.ts`, `tests/proxy.test.ts`, `tests/lib/activation.test.ts`.
- Updated `tests/lib/kyc/status.test.ts` and `tests/app/components/VerificationBadge.test.tsx` for the split profile steps and safe redirect param.
- Result: `npm run typecheck`, `npm test` (407 tests), and `npm run build` all pass.

