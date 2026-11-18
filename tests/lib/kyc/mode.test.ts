// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kycMode, providerName } from "@/lib/kyc/mode";

const ENV_KEYS = ["KYC_MODE", "APP_ENV", "VERCEL_ENV", "NODE_ENV"] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else (process.env as Record<string, string | undefined>)[k] = saved[k];
  }
  vi.restoreAllMocks();
});

function setEnv(vars: Partial<Record<(typeof ENV_KEYS)[number], string>>) {
  for (const k of ENV_KEYS) delete process.env[k];
  for (const [k, v] of Object.entries(vars)) {
    (process.env as Record<string, string | undefined>)[k] = v;
  }
}

describe("kycMode", () => {
  it("defaults to live when KYC_MODE is unset", () => {
    setEnv({ NODE_ENV: "development" });
    expect(kycMode()).toBe("live");
  });

  it("is case-insensitive and returns mock when allowed", () => {
    setEnv({ KYC_MODE: "MOCK", NODE_ENV: "development" });
    expect(kycMode()).toBe("mock");
  });

  it("never mocks on Vercel production", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    setEnv({ KYC_MODE: "mock", VERCEL_ENV: "production", NODE_ENV: "production" });

    expect(() => kycMode()).toThrow(/not allowed in production/);
  });

  it("never mocks when APP_ENV is production", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    setEnv({ KYC_MODE: "mock", APP_ENV: "production", NODE_ENV: "production" });

    expect(() => kycMode()).toThrow();
  });

  it("never mocks on a self-hosted next start", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    setEnv({ KYC_MODE: "mock", NODE_ENV: "production" });

    expect(() => kycMode()).toThrow();
  });

  it("allows mock on an explicitly staging self-hosted deploy", () => {
    setEnv({ KYC_MODE: "mock", NODE_ENV: "production", APP_ENV: "staging" });
    expect(kycMode()).toBe("mock");
  });

  it("allows mock in Vercel preview", () => {
    setEnv({ KYC_MODE: "mock", VERCEL_ENV: "preview", NODE_ENV: "production" });
    expect(kycMode()).toBe("mock");
  });
});

describe("providerName", () => {
  it("labels mock attempts so test data is identifiable", () => {
    setEnv({ KYC_MODE: "mock", NODE_ENV: "test" });
    expect(providerName()).toBe("prembly-mock");
  });

  it("uses the real provider name in live mode", () => {
    setEnv({ NODE_ENV: "production", APP_ENV: "production" });
    expect(providerName()).toBe("prembly");
  });
});
