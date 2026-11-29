-- Migration: wallet write hardening follow-up
-- Date: 2026-11-30
--
-- This migration is intentionally additive. It does not rewrite existing
-- money RPCs whose live signatures could differ from repository drafts.

-- ---------------------------------------------------------------------------
-- 1. Idempotent signup referral bonus
-- ---------------------------------------------------------------------------
-- The old onboarding route called a missing `add_zidcoin` function and then
-- applied a non-atomic `zidcoin_balance + 5` update. This function performs
-- both bonuses, writes both ZidCoin ledger rows, and records an idempotency
-- marker in one transaction.

CREATE UNIQUE INDEX IF NOT EXISTS referral_rewards_signup_reason_key
  ON public.referral_rewards (reason)
  WHERE reason LIKE 'signup_referral_%';

CREATE OR REPLACE FUNCTION public.award_signup_referral_bonus(
  p_new_user_id uuid,
  p_referrer_code text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_referrer_id uuid;
  v_referrer_bonus numeric := 10;
  v_new_user_bonus numeric := 5;
BEGIN
  IF p_new_user_id IS NULL
     OR p_referrer_code IS NULL
     OR btrim(COALESCE(p_idempotency_key, '')) = '' THEN
    RAISE EXCEPTION 'Invalid referral bonus arguments';
  END IF;

  -- Serialize replays that use the same onboarding idempotency key.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_idempotency_key, 0));

  IF EXISTS (
    SELECT 1
    FROM public.referral_rewards
    WHERE reason = p_idempotency_key
  ) THEN
    RETURN jsonb_build_object('ok', true, 'already_awarded', true);
  END IF;

  SELECT id
  INTO v_referrer_id
  FROM public.users
  WHERE referral_code = p_referrer_code
    AND id <> p_new_user_id
  ORDER BY created_at NULLS LAST
  LIMIT 1;

  IF v_referrer_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'referrer_not_found');
  END IF;

  UPDATE public.users
  SET zidcoin_balance = round(COALESCE(zidcoin_balance, 0) + v_referrer_bonus, 2)
  WHERE id = v_referrer_id;

  INSERT INTO public.zidcoin_transactions (user_id, amount, type, description)
  VALUES (v_referrer_id, v_referrer_bonus, 'referral', 'Referral signup bonus');

  UPDATE public.users
  SET zidcoin_balance = round(COALESCE(zidcoin_balance, 0) + v_new_user_bonus, 2)
  WHERE id = p_new_user_id;

  INSERT INTO public.zidcoin_transactions (user_id, amount, type, description)
  VALUES (p_new_user_id, v_new_user_bonus, 'referral', 'Signup referral bonus');

  INSERT INTO public.referral_rewards (
    referrer_id,
    referred_user_id,
    reward_amount,
    reason
  )
  VALUES (
    v_referrer_id,
    p_new_user_id,
    v_referrer_bonus,
    p_idempotency_key
  );

  RETURN jsonb_build_object(
    'ok', true,
    'referrer_id', v_referrer_id,
    'referrer_bonus', v_referrer_bonus,
    'new_user_bonus', v_new_user_bonus
  );
END;
$$;

REVOKE ALL ON FUNCTION public.award_signup_referral_bonus(uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.award_signup_referral_bonus(uuid, text, text)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Correct transaction -> journal entry links
-- ---------------------------------------------------------------------------
-- The existing auto_populate_journal_entry() trigger links a transaction to
-- the newest journal entry in the table instead of the row it just inserted.
-- This lightweight BEFORE UPDATE trigger corrects the link without replacing
-- the existing journal-population function.

CREATE OR REPLACE FUNCTION public.correct_transaction_journal_entry_link()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_correct_journal_entry_id uuid;
BEGIN
  IF NEW.journal_entry_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT je.id
  INTO v_correct_journal_entry_id
  FROM public.journal_entries je
  WHERE je.user_id = NEW.user_id
    AND je.date = NEW.created_at::date
    AND abs(je.amount) = abs(COALESCE(NEW.net_amount, NEW.amount))
    AND je.created_at >= now() - interval '10 seconds'
  ORDER BY je.created_at DESC
  LIMIT 1;

  IF v_correct_journal_entry_id IS NOT NULL
     AND v_correct_journal_entry_id IS DISTINCT FROM NEW.journal_entry_id THEN
    NEW.journal_entry_id := v_correct_journal_entry_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_correct_transaction_journal_entry_link
  ON public.transactions;

CREATE TRIGGER trg_correct_transaction_journal_entry_link
  BEFORE UPDATE OF journal_entry_id
  ON public.transactions
  FOR EACH ROW
  EXECUTE FUNCTION public.correct_transaction_journal_entry_link();

-- ---------------------------------------------------------------------------
-- 3. Webhook replay table
-- ---------------------------------------------------------------------------
-- Verified live schema already matches app/api/webhook/route.ts:
--   id, nomba_transaction_id, event_type, payload
-- No DDL change is needed here. The stale `provider/external_id` definition in
-- 20261110_security_fixes.sql must not be applied to this project.
