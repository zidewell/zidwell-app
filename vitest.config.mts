import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Resolve the "@/*" alias the same way tsconfig.json does.
const rootDir = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": rootDir,
    },
  },
  test: {
    // Node by default: most tests are pure logic. DOM tests opt in with a
    // `// @vitest-environment jsdom` docblock, which keeps the suite fast.
    environment: "node",
    // Worker threads instead of child processes: faster startup, and it
    // works in sandboxed/CI environments where spawning is restricted.
    pool: "threads",
    setupFiles: ["./tests/setup.ts"],
    // Cold-starting jsdom for a component test can exceed the default 5s
    // on slower machines, so allow a little headroom.
    testTimeout: 15_000,
    // All tests live under tests/ and mirror the source tree.
    include: ["tests/**/*.{test,spec}.{ts,tsx}"],
    // tests/e2e/ holds Playwright specs, which Vitest must not try to run.
    exclude: ["node_modules/**", ".next/**", "tests/e2e/**", "backup/**", ".tmp-diag/**"],
    // Every test file gets a fresh module registry, so import-time
    // reads of process.env can't leak between files.
    isolate: true,
    restoreMocks: true,
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "lcov"],
      reportsDirectory: "./coverage",
      include: [
        "lib/**/*.{ts,tsx}",
        "app/lib/**/*.{ts,tsx}",
        "app/utils/**/*.{ts,tsx}",
        "constants/**/*.ts",
      ],
      exclude: ["**/*.d.ts", "**/*.test.*", "**/*.spec.*"],
    },
  },
});
