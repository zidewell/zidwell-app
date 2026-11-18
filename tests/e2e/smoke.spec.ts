import { expect, test } from "@playwright/test";

/**
 * Public smoke tests. These pages must render without authentication, so the
 * suite stays hermetic: no login, no database writes, no seeded fixtures.
 */

test.describe("public pages", () => {
  test("home page renders the hero", async ({ page }) => {
    const response = await page.goto("/", { waitUntil: "domcontentloaded" });

    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(/business/i);
    await expect(page).toHaveTitle(/zidwell/i);
  });

  test("login page renders the email and password fields", async ({ page }) => {
    await page.goto("/auth/login", { waitUntil: "domcontentloaded" });

    await expect(page.getByPlaceholder(/enter your email/i)).toBeVisible();
    await expect(page.getByPlaceholder(/enter your password/i)).toBeVisible();
    await expect(page.getByRole("button", { name: /sign in/i })).toBeVisible();
  });

  test("login page links to signup and password reset", async ({ page }) => {
    await page.goto("/auth/login", { waitUntil: "domcontentloaded" });

    await expect(page.getByRole("link", { name: /forgot password/i })).toBeVisible();
    await expect(page.getByRole("link", { name: /sign up|create account|register/i }).first()).toBeVisible();
  });

  test("pricing page renders", async ({ page }) => {
    const response = await page.goto("/pricing", { waitUntil: "domcontentloaded" });

    expect(response?.status()).toBe(200);
    await expect(page.locator("h1, h2").first()).toBeVisible();
  });

  test("privacy page renders", async ({ page }) => {
    const response = await page.goto("/privacy", { waitUntil: "domcontentloaded" });

    expect(response?.status()).toBe(200);
    await expect(page.locator("h1").first()).toBeVisible();
  });

  test("unknown routes show the styled 404 page", async ({ page }) => {
    const response = await page.goto("/this-page-does-not-exist", { waitUntil: "domcontentloaded" });

    expect(response?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
    await expect(page.getByText(/page not found/i)).toBeVisible();
  });
});
