-- =====================================================================
-- KYC verification schema — MINIMAL set
-- Date: 2026-11-18
--
-- Only what the verification code actually calls:
--   lib/kyc/status.ts                    -> users.kyc_cohort
--   app/api/verify/identity/route.ts     -> users.bvn_hash, kyc_attempts,
--                                           rate_limit_hit/refund
--   app/api/verify/provision-account     -> users.provision_status,
--                                           claim_provisioning()
--
-- Deliberately NOT here (not needed for verification to work):
--   * admin_role default change  (already NULL; main sets it explicitly)
--   * bvn_data / base64Image scrub (main never reads bvn_data)
--
-- Idempotent: safe to re-run. Additive: cannot change main's behaviour.
-- =====================================================================

-- 1) columns the verification flow reads/writes -------------------------
alter table public.users
  add column if not exists bvn_hash text,
  add column if not exists kyc_cohort text not null default 'new',
  add column if not exists provision_status text not null default 'none';

alter table public.users drop constraint if exists users_kyc_cohort_check;
alter table public.users add constraint users_kyc_cohort_check
  check (kyc_cohort in ('new', 'existing'));

alter table public.users drop constraint if exists users_provision_status_check;
alter table public.users add constraint users_provision_status_check
  check (provision_status in ('none', 'in_progress', 'done', 'failed'));

-- one BVN = one account (NULLs may repeat)
create unique index if not exists users_bvn_hash_uniq
  on public.users (bvn_hash) where bvn_hash is not null;

create index if not exists users_kyc_cohort_idx
  on public.users (kyc_cohort) where kyc_cohort = 'existing';

-- Existing wallet holders: mark them so they re-verify WITHOUT creating a
-- second account. Skipping this would send them through provisioning again.
update public.users
   set provision_status = 'done'
 where bank_account_number is not null
   and provision_status = 'none';

update public.users
   set kyc_cohort = 'existing'
 where bank_account_number is not null
   and coalesce(identity_verified, false) = false
   and kyc_cohort = 'new';

-- 2) verification attempt log (server-only) -----------------------------
create table if not exists public.kyc_attempts (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null references public.users(id) on delete cascade,
  step               text not null check (step in ('identity', 'cac')),
  provider           text not null,
  provider_reference text,
  outcome            text not null,
  face_score         numeric(10, 4),
  name_score         numeric(5, 3),
  created_at         timestamptz not null default now()
);
create index if not exists kyc_attempts_user_idx
  on public.kyc_attempts (user_id, step, created_at desc);
alter table public.kyc_attempts enable row level security;  -- no policies = service role only

-- 3) rate limiting (atomic across serverless instances) -----------------
create table if not exists public.verify_rate_limits (
  key      text primary key,
  count    integer not null default 0,
  reset_at timestamptz not null
);
alter table public.verify_rate_limits enable row level security;

create or replace function public.rate_limit_hit(
  p_key text, p_max int, p_window_seconds int
)
returns table (allowed boolean, remaining int, retry_after int)
language plpgsql security definer set search_path = public as $$
declare
  r public.verify_rate_limits%rowtype;
begin
  insert into public.verify_rate_limits as v (key, count, reset_at)
  values (p_key, 1, now() + make_interval(secs => p_window_seconds))
  on conflict (key) do update
    set count    = case when v.reset_at < now() then 1 else v.count + 1 end,
        reset_at = case when v.reset_at < now()
                        then now() + make_interval(secs => p_window_seconds)
                        else v.reset_at end
  returning v.* into r;

  allowed     := r.count <= p_max;
  remaining   := greatest(p_max - r.count, 0);
  retry_after := case when allowed then 0
                      else greatest(ceil(extract(epoch from (r.reset_at - now())))::int, 1) end;
  return next;
end $$;

create or replace function public.rate_limit_refund(p_key text)
returns void language sql security definer set search_path = public as $$
  update public.verify_rate_limits set count = greatest(count - 1, 0) where key = p_key;
$$;

create or replace function public.rate_limit_reset(p_key text)
returns void language sql security definer set search_path = public as $$
  delete from public.verify_rate_limits where key = p_key;
$$;

-- 4) wallet provisioning: only ONE request may create an account --------
create or replace function public.claim_provisioning(p_user_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.users
     set provision_status = 'in_progress', updated_at = now()
   where id = p_user_id
     and bank_account_number is null
     and (provision_status in ('none', 'failed')
          or (provision_status = 'in_progress' and updated_at < now() - interval '2 minutes'));
  get diagnostics n = row_count;
  return n = 1;
end $$;

revoke all on function public.rate_limit_hit(text, int, int)  from public, anon, authenticated;
revoke all on function public.rate_limit_refund(text)         from public, anon, authenticated;
revoke all on function public.rate_limit_reset(text)          from public, anon, authenticated;
revoke all on function public.claim_provisioning(uuid)        from public, anon, authenticated;

-- NOTE: no backfill of verification_step here on purpose. Existing users are
-- corrected one at a time with the manual script in supabase/one-off/.
-- New verifications write verification_step as each step completes.
