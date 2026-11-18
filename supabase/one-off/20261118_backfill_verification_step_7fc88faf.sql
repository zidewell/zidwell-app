-- =====================================================================
-- ONE-OFF backfill (NOT a migration — do not put this in supabase/migrations)
--
-- User: 7fc88faf-7fd7-4055-9d4e-432e66e2c986
-- (ibrahimlawalabbalolo@gmail.com)
--
-- State from production row:
--   identity_verified     = true
--   bvn_verification      = verified
--   verification_status   = verified
--   pin_set               = false
--   bank_account_number   = null
--   verification_step     = 0   <-- only this is wrong
--
-- Meaning: identity (step 1) is done; the user is on the PIN step (2).
-- We set the marker to 1 so the UI resumes at "set your transaction PIN"
-- instead of pretending nothing was verified.
--
-- Safe to run more than once.
-- =====================================================================

update public.users
   set verification_step = 1
 where id = '7fc88faf-7fd7-4055-9d4e-432e66e2c986'
   and identity_verified is true
   and coalesce(pin_set, false) = false
   and bank_account_number is null;

-- Verify:
-- select id, identity_verified, pin_set, bank_account_number, verification_step
--   from public.users
--  where id = '7fc88faf-7fd7-4055-9d4e-432e66e2c986';
-- Expected: identity_verified=t, pin_set=f, bank_account_number=null, verification_step=1
