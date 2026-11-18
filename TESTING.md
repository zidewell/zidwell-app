# Testing

This project uses [Vitest](https://vitest.dev) for unit and component tests and
[Playwright](https://playwright.dev) for end-to-end smoke tests. The unit suite
never touches a browser, database or network, so it stays fast and runs
anywhere.

## Quick start

```bash
npm install
npm test          # unit + component suite
npm run test:e2e  # browser smoke tests (starts the dev server)
```

## Commands

| Command                 | What it does                                              |
| ----------------------- | --------------------------------------------------------- |
| `npm test`              | Run the whole unit/component suite once (CI mode)         |
| `npm run test:watch`    | Re-run changed tests on save                              |
| `npm run test:coverage` | Run once and write an HTML report to `coverage/`          |
| `npm run test:e2e`      | Playwright smoke tests against the dev server             |
| `npm run test:e2e:ui`   | Playwright UI mode for debugging                          |
| `npm run typecheck`     | `tsc --noEmit` over the project                           |

Run a single file or pattern:

```bash
npx vitest run lib/fee.test.ts
npx vitest run -t "checkout"
npx vitest                      # watch mode
```

## What is installed

| Package                      | Purpose                                  |
| ---------------------------- | ---------------------------------------- |
| `vitest`                     | Test runner + assertions                 |
| `jsdom`                      | Browser-like DOM for component tests     |
| `@testing-library/react`     | Render and query React components        |
| `@testing-library/user-event`| Realistic clicks, typing, focus          |
| `@testing-library/jest-dom`  | DOM matchers (`toBeInTheDocument`, …)    |
| `@vitejs/plugin-react`       | JSX/TSX transform                        |
| `@vitest/coverage-v8`        | Coverage via V8                          |
| `@playwright/test`           | End-to-end browser tests                 |

Configuration lives in `vitest.config.mts`:

- `@/` is aliased to the project root, matching `tsconfig.json`.
- The `threads` pool is used instead of child processes, so the suite also
  works in sandboxes and containers where spawning is restricted.
- The default environment is **node**; files that need a DOM opt in with
  `// @vitest-environment jsdom`. This keeps cold starts cheap.
- `tests/setup.ts` registers the jest-dom matchers, cleans up the DOM after
  DOM tests, and gives Supabase a dummy URL/key so importing a module that
  builds a client at import time does not throw.

## Where tests live

Every test lives under `tests/` and mirrors the source tree, so
`lib/fee.ts` is covered by `tests/lib/fee.test.ts` and
`app/api/verify/pin/route.ts` by `tests/app/api/verify/pin/route.test.ts`.

```
tests/
  setup.ts            # shared setup: jest-dom, cleanup, Supabase env stubs
  lib/                # unit tests for lib/**
  app/                # unit/component tests for app/**
  e2e/                # Playwright specs
```

Tests import production code through the `@/` alias, so they never depend on
their own location. Pure-logic tests run in the **node** environment; files
that need a DOM start with:

```ts
// @vitest-environment jsdom
```

Current suite:

| File                              | Covers                                     |
| --------------------------------- | ------------------------------------------ |
| `tests/lib/fee.test.ts`                 | Tier fees, limits, currency formatting     |
| `tests/lib/installment-utils.test.ts`   | Installment math, entity extraction        |
| `tests/lib/name-match.test.ts`          | KYC name comparison                        |
| `tests/lib/kyc/phone.test.ts`           | Phone number normalization                 |
| `tests/lib/kyc/crypto.test.ts`          | BVN/NIN hashing and AES-GCM round-trip     |
| `tests/lib/rate-limit.test.ts`          | Rate-limit window and client IP extraction |
| `tests/lib/pin-cooldown.test.ts`        | PIN change cooldown                        |
| `tests/lib/delivery-utils.test.ts`      | Delivery zones, pickup, address validation |
| `tests/lib/payment-page/normalize.test.ts` | Variant stock/price normalization      |
| `tests/lib/security.test.ts`            | Login risk, rate limiting, alert emails    |
| `tests/lib/dashboard-utils.test.ts`     | Currency/number formatting, growth, safe reads |
| `tests/lib/resolve-name.test.ts`        | Display-name resolution                    |
| `tests/lib/face-validation.test.ts`     | Selfie size/format validation              |
| `tests/lib/delivery-email-block.test.ts`| Fulfillment email blocks                   |
| `tests/lib/buyer-identity.test.ts`      | Cookie/localStorage buyer identity         |
| `tests/lib/kyc/status.test.ts`          | Verification step machine                  |
| `tests/lib/prembly.test.ts`             | Prembly face-match/name parsing            |
| `tests/lib/kyc/mode.test.ts`            | Mock/live switch and production guard      |
| `tests/lib/api/verify-route.test.ts`    | Auth wrapper: 401/503/500/refresh          |
| `tests/app/api/verify/pin/route.test.ts`| PIN setup: weak PINs, KYC gate, races      |
| `tests/app/api/check-remaning-free-invoice/route.test.ts` | Free-invoice quota |
| `tests/app/api/cron/reset-usage/route.test.ts` | Cron auth + monthly reset           |
| `.../_components/*.test.tsx`      | Tabs, invoice line item, seller badge      |
| `tests/app/utils/tax-calculation.test.ts`  | CIT, VAT, WHT, progressive PIT         |
| `tests/app/components/ui/button.test.tsx`  | Button variants, `asChild`, a11y       |
| `tests/app/components/VerificationBadge.test.tsx` | KYC badge follows the next step |

## End-to-end tests

`tests/e2e/smoke.spec.ts` drives the real app in Chrome via Playwright:

```bash
npm run test:e2e
```

- The config starts `next dev` automatically (or reuses a running server).
- It uses the **Chrome already installed on the machine** (`channel: "chrome"`)
  so no Chromium download is needed. Set `E2E_CHANNEL=msedge` for Edge, or
  remove the channel and run `npx playwright install chromium` to use the
  bundled browser.
- `E2E_BASE_URL=http://127.0.0.1:3000` skips the managed server and tests an
  already-running instance (useful for staging).
- Video recording is off because it needs Playwright's ffmpeg download.
- The suite is intentionally hermetic: public pages only, no login or database
  writes. Add authenticated flows with `storageState` once a test user exists.

## Conventions

- **Import from `vitest` explicitly** (`import { describe, it, expect } from "vitest"`).
  Globals are off on purpose so editors and `tsc` understand test files without
  extra `types` configuration.
- **One `describe` per exported function**, with names that read as behaviour:
  `it("caps the Nomba fee at ₦100 for large transfers")`.
- **Test behaviour, not implementation**: assert what a caller sees, not how
  many times an internal helper ran.
- **No network, no Supabase, no `fetch`.** Unit tests must pass offline.

### Mocking a Supabase client

Prefer a tiny hand-rolled chain over `vi.mock` when the module only awaits a
query. `lib/rate-limit.test.ts` shows the pattern:

```ts
const gte = vi.fn().mockResolvedValue({ count: 1, error: null });
const eq = vi.fn().mockReturnValue({ gte });
const select = vi.fn().mockReturnValue({ eq });
const from = vi.fn().mockReturnValue({ select });
```

For modules that create the client at import time, mock the package:

```ts
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ from: vi.fn() }),
}));
```

### Component tests

```tsx
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

it("submits", async () => {
  const user = userEvent.setup();
  render(<Button onClick={onClick}>Pay</Button>);
  await user.click(screen.getByRole("button", { name: "Pay" }));
  expect(onClick).toHaveBeenCalled();
});
```

Prefer role/label queries (`getByRole`, `getByLabelText`) over `getByTestId`,
matching how a screen reader sees the page.

## Coverage

`npm run test:coverage` writes `coverage/index.html` (already git-ignored).
Coverage is reported for `lib/`, `app/lib/` and `app/utils/`. It is
intentionally **not** enforced by a threshold yet — the current suite targets
pure logic, not the ~200 API routes. Add a threshold once route handlers and
hooks are covered.

## Project structure

Components are colocated with the route that uses them:

- `app/<route>/_components/` holds components used by exactly one route's
  page. The `_` prefix keeps the folder non-routable in the App Router.
- `app/components/` holds only components shared by more than one route
  (headers, sidebars, providers, `AdminTable`, `KPICard`, …).
- `app/components/ui/` is the shared shadcn design system and always stays
  global.
- Business logic stays in `lib/` (server) and `app/lib/` (app helpers), even
  when only one route uses it.

When adding a component, default to `<route>/_components/` and only promote it
to `app/components/` once a second route needs it.

## Debugging KYC / Prembly

Two switches make provider behaviour visible without changing code:

| Env var | Effect |
| --- | --- |
| `KYC_DEBUG=true` | Dumps the full Prembly response (images stripped) to the server log for every `bvn_w_face` call |
| `PREMBLY_WEBHOOK_SECRET` | Optional shared secret for the webhook debug endpoint (`x-webhook-secret` header or `?secret=`) |

A mismatch always logs the response **shape** — top-level keys, `data`/`bvn_data`
keys, which `face_data` location was found, and the raw face message — even
without `KYC_DEBUG`, so a failure is diagnosable from production logs.

### Prembly webhook receiver

Point Prembly's webhook URL at `/api/webhook/prembly` (GET it in a browser for a
health check). It logs the event summary, all non-sensitive headers and the
redacted payload, then always answers `200` so provider retries don't pile up
while you debug. Images and base64 blobs are replaced with placeholders before
logging.

## Testing gotchas in this repo

- **Fake timers**: `lib/pin-cooldown.ts` and `computeNextDueDate` read
  `Date.now()`. Use `vi.useFakeTimers()` + `vi.setSystemTime()` and always
  restore with `vi.useRealTimers()` in `afterEach`.
- **`process.env` at import time**: `lib/pin-cooldown.ts` computes
  `PIN_CHANGE_COOLDOWN_MS` when imported. Pass an explicit `cooldownMs`
  instead of mutating the env var.
- **`lib/kyc/crypto.ts` throws without keys**: set 32-byte base64
  `KYC_HASH_KEY` / `KYC_ENC_KEY` in `beforeAll` (see its test).

## Known issues found while adding tests

1. **Fixed — NaN installment counts.** `extractEntitiesForPage` used
   `Number(meta.installmentCount) ?? installmentCount ?? 1`. Because
   `Number(undefined)` is `NaN` (not `null`), the fallback never ran, so any
   page whose metadata lacked `installmentCount` got `installmentCount: NaN`
   and therefore `NaN` installment amounts. Now validated with
   `Number.isFinite`; regression tests cover the numeric-string and
   missing-value cases.
2. **Open — apostrophes break name matching.** `lib/name-match.ts` replaces
   `'` with a space, so `O'Brien` becomes two tokens and will not match an ID
   showing `OBRIEN` (score 0.5, below the 0.6 threshold). This affects KYC
   false negatives. Left as-is because loosening KYC matching is a product
   decision; the behaviour is pinned by a test.
3. **Fixed — 127 TypeScript errors** in `framer-motion` components were caused
   by a truncated `motion-dom` install (its `dist/index.d.ts` was missing, so
   `MotionProps` degraded to an empty type). Reinstalling the package restored
   the types; `npm run typecheck` is now clean. 17 packages were repaired in
   total after that install left them incomplete.
4. **Fixed — `formatCurrency("abc")` rendered `₦NaN`.** Non-numeric input now
   falls back to `₦0` (`lib/dashboard-utils.ts`).
5. **Fixed — `SellerBadge` crashed on an unknown tier.** `badgeConfig[tier]`
   was dereferenced without a guard; it now returns `null`.
6. **Fixed — every BVN+face verification failed as `FACE_MISMATCH`.**
   `verifyBVNWithFace` read `data.face_data`, but Prembly returns `face_data`
   as a **sibling** of `status` (with bio data under `data`/`bvn_data`), so the
   face block was always `{}` → `status !== true` → mismatch, even though the
   provider said success. The parser now checks both locations, accepts
   string booleans and string confidences, and logs the response shape on
   failure. Covered by `tests/lib/prembly.test.ts`.

## Suggested next steps

- **More API route tests**: money movement (`transfer-balance`, `deduct-funds`,
  `p2p-transfer`), payment callbacks and webhooks. Mock `@/lib/supabase-admin`,
  `@/lib/nomba`, `@/lib/paystack` and `resend`.
- **Authenticated E2E**: add a `storageState` fixture created from a seeded
  test Supabase user, then cover create-invoice → pay → receipt.
- **CI**: run `npm test`, `npm run typecheck` and `npm run test:e2e` on push.
  The unit suite finishes in ~90s; the E2E suite needs a browser on the runner.
