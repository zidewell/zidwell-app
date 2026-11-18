import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 3000);
const BASE_URL = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${PORT}`;

/**
 * End-to-end smoke tests.
 *
 * Run against the local dev server:
 *   npm run test:e2e
 *
 * By default Playwright drives the Chrome/Edge already installed on the
 * machine (`channel: "chrome"`), so no Chromium download is required.
 * Override with E2E_CHANNEL=msedge, or delete the channel to use Playwright's
 * bundled browser after `npx playwright install chromium`.
 */
export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  // Dev-server route compilation can take a while on a cold cache.
  timeout: 120_000,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : [["list"]],

  use: {
    baseURL: BASE_URL,
    channel: process.env.E2E_CHANNEL ?? "chrome",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    // Video is intentionally off: it requires Playwright's ffmpeg binary,
    // which is a separate download from the browser itself.
    actionTimeout: 15_000,
    navigationTimeout: 60_000,
  },

  expect: { timeout: 15_000 },

  projects: [
    {
      name: "desktop-chrome",
      use: { ...devices["Desktop Chrome"] },
    },
  ],

  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `npm run dev -- --port ${PORT}`,
        url: BASE_URL,
        reuseExistingServer: !process.env.CI,
        timeout: 180_000,
        stdout: "pipe",
        stderr: "pipe",
      },
});
