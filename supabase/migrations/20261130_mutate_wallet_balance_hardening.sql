-- Migration: harden mutate_wallet_balance idempotency in place
-- Date: 2026-11-30
--
-- The live function checks `p_idempotency_key IS NOT NULL`, then looks up
-- `transactions.balance_after` by `p_transaction_id`. It never compares the
-- stored idempotency key. This migration keeps the existing behavior and
-- only fixes that key comparison.
--
-- The exact live signature is discovered with pg_get_function_arguments() so
-- CREATE OR REPLACE cannot create an accidental overload.

DO $do$
DECLARE
  r record;
BEGIN
  SELECT
    pg_get_function_arguments(p.oid) AS args,
    pg_get_function_identity_arguments(p.oid) AS identity_args
  INTO r
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'mutate_wallet_balance'
  ORDER BY p.oid
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'public.mutate_wallet_balance was not found';
  END IF;

  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION public.mutate_wallet_balance(%s)
    RETURNS numeric
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public, pg_catalog
    AS $fn$
    DECLARE
      v_before NUMERIC;
      v_after NUMERIC;
      v_wallet_frozen BOOLEAN;
      v_cached_balance NUMERIC;
      v_cached_response JSONB;
      v_idempotency_key TEXT;
    BEGIN
      v_idempotency_key := nullif(btrim(COALESCE(p_idempotency_key, '')), '');

      -- 1. Correct idempotency: compare the stored key, not just the
      --    transaction id. Concurrent retries with the same key are
      --    serialized by the advisory lock.
      IF v_idempotency_key IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(
          hashtextextended(v_idempotency_key, 0::bigint)
        );

        SELECT response
        INTO v_cached_response
        FROM public.idempotency_keys
        WHERE key = v_idempotency_key
          AND user_id = p_user_id;

        IF FOUND THEN
          IF jsonb_typeof(v_cached_response) = 'number' THEN
            RETURN (v_cached_response #>> '{}')::numeric;
          ELSIF jsonb_typeof(v_cached_response) = 'object'
                AND v_cached_response ? 'new_balance' THEN
            RETURN (v_cached_response ->> 'new_balance')::numeric;
          END IF;

          RAISE EXCEPTION 'Invalid existing idempotency response';
        END IF;
      END IF;

      -- 2. Preserve the original transaction-level replay guard as a
      --    secondary check for rows written before this migration.
      IF v_idempotency_key IS NOT NULL THEN
        SELECT balance_after INTO v_cached_balance
        FROM public.transactions
        WHERE id = p_transaction_id
          AND balance_after IS NOT NULL;

        IF FOUND THEN
          RETURN v_cached_balance;
        END IF;
      END IF;

      -- 3. Lock user row
      SELECT wallet_balance, wallet_frozen
      INTO v_before, v_wallet_frozen
      FROM public.users
      WHERE id = p_user_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'User not found: %%', p_user_id;
      END IF;

      -- 4. Freeze check — only blocks debits, and only when bypass is not set.
      --    Credits always work. Forced debits (payout webhooks, reversals)
      --    pass p_bypass_freeze=true.
      IF p_amount < 0
         AND COALESCE(v_wallet_frozen, false)
         AND NOT COALESCE(p_bypass_freeze, false) THEN
        RAISE EXCEPTION 'Wallet is frozen. Debits are not allowed.';
      END IF;

      v_after := v_before + p_amount;

      -- 5. Prevent negative balance
      IF p_amount < 0 AND v_after < 0 THEN
        RAISE EXCEPTION 'Insufficient balance. Available: %%, Required: %%',
          v_before, ABS(p_amount);
      END IF;

      -- 6. Apply the mutation
      UPDATE public.users
      SET wallet_balance = v_after,
          wallet_updated_at = NOW(),
          updated_at = NOW()
      WHERE id = p_user_id;

      -- 7. Write audit fields to the transaction row
      UPDATE public.transactions
      SET balance_before = v_before,
          balance_after = v_after,
          deducted_at = CASE WHEN p_amount < 0 THEN NOW() ELSE deducted_at END,
          metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
            'mutation_reason', COALESCE(p_reason, 'unspecified'),
            'mutation_amount', p_amount,
            'mutated_at', NOW(),
            'bypassed_freeze', COALESCE(p_bypass_freeze, false)
          ),
          updated_at = NOW()
      WHERE id = p_transaction_id;

      -- 8. Store the real idempotency key with the resulting balance.
      IF v_idempotency_key IS NOT NULL THEN
        INSERT INTO public.idempotency_keys (key, user_id, response)
        VALUES (v_idempotency_key, p_user_id, to_jsonb(v_after))
        ON CONFLICT (key) DO NOTHING;
      END IF;

      RETURN v_after;
    END;
    $fn$;
  $sql$, r.args);

  EXECUTE format(
    'REVOKE ALL ON FUNCTION public.mutate_wallet_balance(%s) FROM PUBLIC, anon, authenticated',
    r.identity_args
  );

  EXECUTE format(
    'GRANT EXECUTE ON FUNCTION public.mutate_wallet_balance(%s) TO service_role',
    r.identity_args
  );
END
$do$;
