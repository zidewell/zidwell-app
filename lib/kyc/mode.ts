// lib/kyc/mode.ts
// ONE switch for how provider calls behave:
//   KYC_MODE unset / "live"  -> real Prembly + Nomba calls (production, and sandbox KEYS if you use them)
//   KYC_MODE=mock            -> no network: deterministic test fixtures (local dev, previews, CI)
//
// Safety: mock mode REFUSES to run in production. It throws, so verification fails closed
// instead of silently approving fake identities. Never set KYC_MODE in your production env.
export type KycMode = "live" | "mock";

export function kycMode(): KycMode {
  if ((process.env.KYC_MODE ?? "live").toLowerCase() !== "mock") return "live";

  const appEnv = (process.env.APP_ENV ?? "").toLowerCase();
  const vercelEnv = process.env.VERCEL_ENV; // "production" | "preview" | "development"

  const isProdLike =
    vercelEnv === "production" ||
    appEnv === "production" ||
    // self-hosted `next start`: only allowed if you explicitly say it is staging
    (process.env.NODE_ENV === "production" && !vercelEnv && appEnv !== "staging");

  if (isProdLike) {
    console.error("KYC_MODE=mock was set in a production-like environment. Refusing to run.");
    throw new Error("KYC_MODE=mock is not allowed in production. Remove KYC_MODE from this environment.");
  }
  return "mock";
}

/** Stored in users.verification_provider and kyc_attempts.provider so test data is always identifiable. */
export const providerName = () => (kycMode() === "mock" ? "prembly-mock" : "prembly");