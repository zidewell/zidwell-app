# Environments, branches and database migrations

## The mental model (read this first)

A Git branch isolates **code**. It does **not** isolate the database.

```
branch new-onboarding ──► Vercel preview deploy ──► NEXT_PUBLIC_SUPABASE_URL ──► one Postgres instance
branch main           ──► Vercel production deploy ──► NEXT_PUBLIC_SUPABASE_URL ──► same instance
```

If both environments share the same Supabase project, the SQL is shared too.
"Running the migration on the branch" only becomes possible when the branch
points at a **different database**.

Two things follow:

1. To test the new verification flow safely, give the branch its own database.
2. The KYC hardening migration is additive and idempotent, so applying it to
   production does **not** break the old code — but it does apply data changes
   (`kyc_cohort`, `provision_status` backfills, `admin_role` default) that you
   may want to test first.

## Recommended setup: a staging database

Free, and it matches how you already deploy (Vercel previews per branch).

### 1. Create a second Supabase project

Name it something obvious, e.g. `zidwell-staging`. Use the same region.

### 2. Apply the migration there

Either paste `supabase/migrations/20261118120000_kyc_verification.sql` into the
staging project's SQL editor, or link the CLI:

```bash
npx supabase link --project-ref <staging-project-ref>
npx supabase db push          # applies every file in supabase/migrations
```

### 3. Scope the Vercel environment variables

Vercel → Project → Settings → Environment Variables. Each variable has a scope
(**Production**, **Preview**, **Development**).

| Variable | Production | Preview |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | prod project URL | **staging** project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | prod anon key | **staging** anon key |
| `SUPABASE_URL` | prod project URL | **staging** project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | prod service role key | **staging** service role key |
| `KYC_HASH_KEY` / `KYC_ENC_KEY` | prod keys | separate staging keys (`openssl rand -base64 32`) |
| `PREMBLY_SECRET_KEY` | prod key | test/sandbox key if Prembly gave you one |
| `PREMBLY_WEBHOOK_SECRET` | set it | optional |

Two gotchas:

- **`NEXT_PUBLIC_*` are inlined at build time.** After changing them, trigger a
  new preview deployment — the old build still contains the previous URL.
- The service-role key bypasses RLS. A staging key in production (or the reverse)
  is the most dangerous possible mix-up, so copy/paste carefully and never put
  production keys in Preview.

### 4. Test the branch end to end

Push the branch → the preview URL now writes to staging. Run verification with a
test BVN, check `kyc_attempts`, and confirm `/api/webhook/prembly` receives
events.

## Alternative: Supabase Branching (Pro plan)

Supabase's **Branching** feature creates a real database branch per Git branch
and applies `supabase/migrations/` automatically on push. That is the only way
to get literal "SQL per branch" and it requires the Pro plan. If you upgrade
later, this repo is already prepared: migrations are versioned and idempotent.

## Local development (no cloud changes at all)

The Supabase CLI is already a devDependency.

```bash
npx supabase init        # once: creates supabase/config.toml
npx supabase start       # needs Docker; starts Postgres + Auth + Storage
npx supabase db reset    # applies supabase/migrations/* from scratch
```

`supabase start` prints the local API URL, anon key and service-role key. Put
them in `.env.local` (never `.env`) so local dev never talks to a cloud project:

```
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
NEXT_PUBLIC_SUPABASE_ANON_KEY=<local anon key>
SUPABASE_URL=http://127.0.0.1:54321
SUPABASE_SERVICE_ROLE_KEY=<local service role key>
```

This is the fastest way to test the verification schema before touching any
cloud database.

## Safe rollout order

Because the migration is backward compatible, this order has no downtime:

1. **Staging database** (optional): apply the migration.
2. **Preview deploy**: point at staging, test verification, webhooks, PIN setup.
3. **Production database**: apply the migration (old code keeps working — it
   only adds columns, tables and functions the old code never references).
4. **Merge + deploy** the new code to production.
5. Optionally run the hardening block from your original script (REVOKE on
   `public.users`) once the diagnostics below look clean.

Do not merge before step 3: the new code writes `bvn_hash`, `kyc_attempts` and
calls `rate_limit_hit()`, so it fails at the final save without the schema.

## Diagnostics to run on production before/after

```sql
-- duplicate BVN hashes would make the unique index fail
select bvn_hash, count(*) from public.users
 where bvn_hash is not null group by bvn_hash having count(*) > 1;

-- the old default created support admins; verify nobody unexpected has a role
select id, email, admin_role, created_at from public.users
 where admin_role is not null order by created_at;

-- RLS must be on for sensitive tables
select relname, relrowsecurity from pg_class
 where relname in ('users','businesses','transactions','kyc_attempts','verify_rate_limits');

-- browser roles must not be able to write money/KYC columns
select grantee, privilege_type from information_schema.role_table_grants
 where table_schema = 'public' and table_name = 'users'
   and grantee in ('anon','authenticated');
```

Only run the **REVOKE block** (PART 3 of your original script) after confirming
nothing in the browser writes to
`public.users` directly — every write in this codebase goes through `/api`
routes using the service-role key, which is unaffected by those revokes.

## What not to do

- Don't run the migration against production just to "see if it works" — test it
  on staging first; production is for the verified version.
- Don't put production Supabase keys in the Preview scope.
- Don't commit `.env` files; only the variable names belong in the repo.
- Don't include the diagnostics or the REVOKE block in a migration file that
  `db push` applies automatically.
