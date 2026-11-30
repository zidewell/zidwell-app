// lib/wallet-ledger.ts
// Server-only helper for audited main-wallet credits.
//
// Directly updating users.wallet_balance from API routes bypasses the ledger
// and the database-level money rules. This helper always creates a
// transaction row first, then calls the service-role RPC that owns the
// balance mutation and idempotency check.

import { createClient } from "@supabase/supabase-js";

const supabaseAdmin = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  },
);

const MAX_WALLET_BALANCE = 1_000_000_000;

function normalizeAmount(value: unknown): number | null {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (amount > MAX_WALLET_BALANCE) return null;
  if (Math.round(amount * 100) !== amount * 100) return null;
  return amount;
}

export interface LedgerCreditResult {
  ok: boolean;
  txId?: string | null;
  newBalance?: number | null;
  error?: string;
}

/**
 * Credit a user's main wallet with an audited transaction row.
 *
 * The reference is used as both the ledger reference and the RPC
 * idempotency key, so retries cannot double-credit.
 */
export async function creditWalletWithLedger({
  userId,
  amount,
  reference,
  reason,
  description,
  type = "refund",
  metadata,
}: {
  userId: string;
  amount: unknown;
  reference: string;
  reason: string;
  description?: string;
  type?: string;
  metadata?: Record<string, unknown>;
}): Promise<LedgerCreditResult> {
  const normalizedAmount = normalizeAmount(amount);
  if (!normalizedAmount) {
    return { ok: false, error: "Invalid credit amount" };
  }

  if (!userId || !reference || !reason) {
    return { ok: false, error: "Missing ledger credit fields" };
  }

  // If this reference already produced a successful ledger row, do not
  // create a second one. Pending/failed rows are left for investigation.
  const { data: existingTx, error: existingError } = await supabaseAdmin
    .from("transactions")
    .select("id, status")
    .eq("reference", reference)
    .maybeSingle();

  if (existingError) {
    return {
      ok: false,
      error: existingError.message || "Could not check existing ledger row",
    };
  }

  if (existingTx) {
    if (existingTx.status === "success") {
      return {
        ok: true,
        txId: existingTx.id,
        newBalance: null,
      };
    }

    return {
      ok: false,
      txId: existingTx.id,
      error: `Ledger reference already exists with status ${existingTx.status}`,
    };
  }

  const { data: txRow, error: txError } = await supabaseAdmin
    .from("transactions")
    .insert({
      user_id: userId,
      type,
      amount: normalizedAmount,
      net_amount: normalizedAmount,
      status: "pending",
      reference,
      description: description || reason,
      metadata: metadata || {},
    })
    .select("id")
    .single();

  if (txError || !txRow) {
    if (txError?.code === "23505") {
      // Another request won the race. Treat it as a replay, not a failure.
      return { ok: true, txId: null, newBalance: null };
    }

    return {
      ok: false,
      error: txError?.message || "Failed to create ledger row",
    };
  }

  const { data: newBalance, error: rpcError } = await supabaseAdmin.rpc(
    "mutate_wallet_balance",
    {
      p_user_id: userId,
      p_amount: normalizedAmount,
      p_transaction_id: txRow.id,
      p_reason: reason,
      p_idempotency_key: reference,
    },
  );

  if (rpcError || newBalance === null) {
    console.error("[wallet-ledger] Credit RPC failed:", rpcError);

    await supabaseAdmin
      .from("transactions")
      .update({
        status: "failed",
        updated_at: new Date().toISOString(),
      })
      .eq("id", txRow.id);

    return {
      ok: false,
      txId: txRow.id,
      error: rpcError?.message || "Wallet credit failed",
    };
  }

  await supabaseAdmin
    .from("transactions")
    .update({
      status: "success",
      updated_at: new Date().toISOString(),
    })
    .eq("id", txRow.id);

  return {
    ok: true,
    txId: txRow.id,
    newBalance: Number(newBalance),
  };
}
