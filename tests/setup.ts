import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Some modules (e.g. app/lib/store-tier.ts) build a Supabase client at
// import time. Give them plausible values so a component that happens to
// pull one in transitively does not explode with "supabaseUrl is required".
// Real network calls are never made in unit tests — mock the module instead.
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://localhost:54321";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";

afterEach(() => {
  // Only DOM tests (jsdom environment) have anything to clean up.
  if (typeof document !== "undefined") cleanup();
});
