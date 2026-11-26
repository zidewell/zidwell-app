# Zidwell

Zidwell is a Next.js 16 (App Router) financial operations platform for Nigerian individuals and businesses. It combines onboarding/KYC, wallet and virtual accounts, transfers and bill payments, invoicing/receipts/contracts, bookkeeping, tax tooling, subscriptions, and an online store/payment-page experience.

## Core capabilities

- **Auth & sessions**: email/password auth with httpOnly session cookies, refresh-token rotation, session heartbeat/idle timeout, single-session enforcement, and admin/user role checks.
- **Onboarding & KYC**: profile, BVN/NIN identity, face/liveness, CAC/business verification, PIN setup, activation gating, and admin/manual review flows.
- **Wallet & payments**: virtual account funding, wallet balance/inflow, P2P and external transfers, Nomba/Bank78/Paystack integrations, webhooks, and payment callbacks.
- **Bills & services**: airtime, data, cable TV, and electricity purchase/validation flows.
- **Business documents**: invoices, receipts, contracts, PDFs, statements, signatures, and email delivery.
- **Finance tools**: bookkeeping/journal, tax calculations/filings, transaction history, and exports.
- **Commerce**: online store, payment pages, subscriptions, pricing, and store activation.
- **Admin/support**: admin dashboards, user/wallet/transaction management, blog/admin content, support/contact flows.

## Tech stack

- **Framework**: Next.js `^16.3.6` (App Router), React 18, TypeScript.
- **Data/Auth**: Supabase (`@supabase/supabase-js`, auth helpers), service-role admin client for server routes.
- **Styling/UI**: Tailwind CSS v4, Radix UI, lucide-react, Framer Motion, Sonner/SweetAlert2.
- **Data fetching/caching**: SWR, server route handlers, `fetch(..., { cache: "no-store" })` for fresh financial data.
- **Payments/providers**: Nomba, Bank78, Paystack, Prembly/KYC providers.
- **Email/PDF/media**: Nodemailer, Puppeteer/Chromium, jsPDF/html generation utilities, file uploads.
- **Testing**: Vitest, Testing Library, Playwright.

## Project structure

```text
app/                    Next.js App Router pages, layouts, route handlers
  api/                  API routes; feature folders use route groups like (auth), (invoice)
  auth/                 Login/signup/password reset/verification pages
  dashboard/            Authenticated product UI
  admin/                Admin UI
  components/           Shared UI and feature components
  context/              React context providers (user/session/subscription)
  hooks/                Client hooks
lib/                    Server/client utilities, auth, Supabase, payments, KYC, email
supabase/               Migrations, local config, SQL helpers
tests/                  Vitest + Playwright tests
public/                 Static assets
proxy.ts                Next.js 16 request proxy/middleware replacement for auth/routing gates
```

## API organization

API route handlers live under `app/api`. Related flat endpoints are being organized into feature route groups, for example:

- `app/api/(auth)/login/route.ts` serves `/api/login`
- `app/api/(invoice)/send-invoice/route.ts` serves `/api/send-invoice`

Route groups keep public URLs stable while improving code organization. Do not move webhook/callback URLs without updating the external provider configuration.

## Local development

### Prerequisites

- Node.js 20+ recommended
- npm
- Supabase project or local Supabase CLI/Docker for local DB testing

### Install

```bash
npm install
```

### Run dev server

```bash
npm run dev
```

The app runs at `http://localhost:3000` by default.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Next.js dev server |
| `npm run build` | Production build (`next build --webpack`) |
| `npm run start` | Start production server |
| `npm run typecheck` | TypeScript check for app and tests |
| `npm test` | Run Vitest once |
| `npm run test:watch` | Vitest watch mode |
| `npm run test:coverage` | Vitest coverage |
| `npm run test:e2e` | Playwright E2E tests |
| `npm run test:e2e:ui` | Playwright UI mode |
| `npm run db:start` | Start local Supabase |
| `npm run db:stop` | Stop local Supabase |
| `npm run db:reset` | Reset local Supabase DB and apply migrations |
| `npm run db:push` | Push migrations to linked Supabase project |

## Environment variables

Create `.env.local` for local development. Never commit secrets. Use separate keys for production, preview/staging, and local environments.

### Core

- `NEXT_PUBLIC_BASE_URL` - canonical public app URL.
- `NEXT_PUBLIC_DEV_URL` - local/dev URL used by some email/link helpers.
- `NEXT_PUBLIC_ZIDSTORE_HOST` - store subdomain host, e.g. `store.zidwell.com`.

### Supabase

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`

### Auth/session/security

- `KYC_HASH_KEY` - base64 key for KYC hashing/crypto utilities.
- `KYC_ENC_KEY` - base64 key for encrypted KYC data.
- `JWT_*` / token secrets as required by specific auth flows (check `lib/` before adding new ones).
- `NEXT_PUBLIC_SESSION_TEST_MODE=true` - enables short session timeout for local testing.

### Payments/KYC providers

- `NOMBA_*` - Nomba credentials and webhook/signing config.
- `BANK78_*` - Bank78 credentials and webhook secret.
- `PAYSTACK_*` - Paystack keys/webhook secret.
- `PREMBLY_SECRET_KEY` / `PREMBLY_*` - Prembly KYC API config.
- `PREMBLY_WEBHOOK_SECRET` - verify Prembly webhooks when configured.

### Email/notifications

- `EMAIL_USER`, `EMAIL_PASS`, `EMAIL_HOST`, `EMAIL_PORT` (and related SMTP vars used by Nodemailer helpers).
- Any provider-specific notification keys used by `lib/email*` and notification routes.

### Cron/internal

- `CRON_SECRET` or equivalent secret for scheduled endpoints.
- Any internal service tokens required by admin/webhook jobs.

> Source of truth: search `process.env` in `lib/`, `app/api/`, and `proxy.ts` before deploying. Some routes have legacy/optional env names.

## Authentication and session behavior

- Login sets host-only httpOnly cookies for access/refresh/session tokens through a shared cookie helper.
- Legacy `.zidwell.com` domain cookies are cleared to prevent host/domain cookie conflicts.
- Token refresh is deduped to avoid refresh-token rotation races during parallel requests.
- `proxy.ts` validates sessions, refreshes when needed, attaches refreshed cookies to redirects/responses, and enforces route gates.
- `/api/auth/validate-session` is refresh-aware; it should not log users out just because the access token expired if refresh is valid.
- Session timeout/idle warning behavior is controlled by `lib/session-config.ts`.

## KYC and activation

- **KYC verified** means: `kyc.complete && kyc.steps.identity === "done" && !kyc.blocked`.
- **Activation is separate from KYC**. A user can be KYC verified but still require product/account activation.
- Activation copy must remain exact where used: `₦1,000 will be deducted; the rest stays in your wallet.`
- KYC/access gates should preserve full destination redirect and avoid stale status after reload by hydrating account state from server responses.

## Testing

```bash
npm run typecheck
npm test
npm run test:e2e
```

Useful docs:
- `TESTING.md` - test setup and commands.
- `ENVIRONMENTS.md` - environment/branch/database migration workflow.

## Deployment notes

- Use route groups for API organization; they do not change public URLs.
- Do not change webhook/callback paths without coordinating provider dashboard updates.
- `NEXT_PUBLIC_*` variables are build-time inlined; redeploy after changing them.
- Apply additive DB migrations before deploying code that depends on new columns/tables/functions.
- Verify auth cookies on the real deployment domain; cookie domain/path/secure/samesite mismatches can cause “login succeeded but dashboard redirects to login”.

## Manual developer checklist

- **Confirm tier model naming**: there is a known mismatch between tier names in some auth/subscription helpers (`free/starter/sme/enterprise/console`) and others (`zidlite/growth/premium/elite`). Decide the canonical tier enum and align DB, `proxy.ts`, `lib/auth-check-api.ts`, subscription UI, and feature gates.
- **Audit provider webhook URLs**: keep `/api/webhook`, `/api/webhook-back78`, `/api/paystack/webhook`, `/api/webhook/prembly`, and callback routes stable unless provider dashboards are updated.
- **Review env var completeness**: compare deployment env vars against `process.env` usage; add missing keys in Vercel/hosting and keep staging/prod secrets separate.
- **Run DB migrations in order**: apply Supabase migrations to staging first, then production before merging code that depends on them.
- **Check session behavior in production**: validate login, refresh, logout, session timeout, and parallel API calls on the deployed domain.
- **Clean generated Next type artifacts when moving routes**: after route moves, run `npx next typegen` or rebuild if stale `.next/types` cause module-not-found errors.
- **Review dead/broken API call sites** identified during audit before deleting old endpoints.

## Contributing / working conventions

- Prefer route groups for organization without URL changes.
- Keep changes consistent with existing naming and feature boundaries.
- Avoid unnecessary client fetch waterfalls; dedupe shared data (user, subscription, usage) through context/SWR where safe.
- For auth/session changes, test with parallel requests and expired access tokens to catch refresh races.
- For KYC/payment changes, preserve auditability, idempotency, and provider webhook signature checks.
