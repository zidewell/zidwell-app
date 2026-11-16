// lib/kyc/mock-providers.ts
// Deterministic fixtures used ONLY when KYC_MODE=mock (see lib/kyc/mode.ts, which blocks production).
// No network, no cost, no dependence on what the Prembly / Nomba sandboxes feel like returning today.
import crypto from "crypto";

/** Test BVNs. Anything else in mock mode behaves like "BVN not found" so tests are explicit. */
export const TEST_BVNS = {
  SUCCESS: "22222222222",        // verified, face matches, name = the user's own signup name
  NAME_MISMATCH: "22222222223",  // verified + face matches, but a completely different name -> manual review
  FACE_MISMATCH: "22222222224",  // BVN found, face does NOT match
  BVN_NOT_FOUND: "22222222225",  // provider says invalid BVN
  PROVIDER_DOWN: "22222222226",  // provider outage -> 503, attempt refunded
  LIVENESS_FAIL: "22222222227",  // selfie fails the liveness check
} as const;

export const TEST_CAC = {
  SUCCESS: "1234567",
  NOT_FOUND: "0000000",
  PROVIDER_DOWN: "9999999",
} as const;

export function mockLiveness(bvn?: string) {
  if (bvn === TEST_BVNS.PROVIDER_DOWN) {
    return { ok: false, down: true as const, percent: 0, error: "mock: provider down" };
  }
  if (bvn === TEST_BVNS.LIVENESS_FAIL) {
    return { ok: false, down: false as const, percent: 12.5, error: "mock: liveness failed" };
  }
  return { ok: true, down: false as const, percent: 99.2, error: undefined };
}

export function mockBvnWithFace(p: { number: string; signupName?: string | null }) {
  const reference = `MOCK-${p.number.slice(-4)}-${Date.now()}`;
  const base = {
    down: false as const,
    reference,
    data: { mock: true, nationality: "Nigeria", face_data: { status: true, message: "mock", confidence: 0.99 } },
  };

  switch (p.number) {
    case TEST_BVNS.PROVIDER_DOWN:
      return { ok: false, down: true as const, error: "mock: provider down" };
    case TEST_BVNS.BVN_NOT_FOUND:
      return { ...base, ok: false, faceMatched: false, faceConfidence: null as number | null, verifiedName: "" };
    case TEST_BVNS.FACE_MISMATCH:
      return { ...base, ok: true, faceMatched: false, faceConfidence: 0.12 as number | null, verifiedName: "TEST PERSON" };
    case TEST_BVNS.NAME_MISMATCH:
      return { ...base, ok: true, faceMatched: true, faceConfidence: 0.99 as number | null, verifiedName: "ZZZZ QQQQ" };
    case TEST_BVNS.SUCCESS:
    case TEST_BVNS.LIVENESS_FAIL: // reaches here only if liveness was skipped
      return {
        ...base,
        ok: true,
        faceMatched: true,
        faceConfidence: 0.99 as number | null,
        verifiedName: (p.signupName || "TEST USER").trim().toUpperCase(),
      };
    default:
      return { ...base, ok: false, faceMatched: false, faceConfidence: null as number | null, verifiedName: "" };
  }
}

export function mockCac(rcNumber: string) {
  if (rcNumber === TEST_CAC.PROVIDER_DOWN) {
    return { ok: false, down: true, error: "mock: provider down" };
  }
  if (rcNumber !== TEST_CAC.SUCCESS) {
    return { ok: false, error: "Record not found" };
  }
  return {
    ok: true,
    data: {
      company_name: "TEST COMPANY LIMITED",
      rc_number: rcNumber,
      company_status: "ACTIVE",
      company_address: "1 Test Street, Lagos",
    },
    verification: { status: "VERIFIED", reference: `MOCK-CAC-${rcNumber}` },
  };
}

/** Same user id always gets the same fake account number, so retries and recovery behave like production. */
export function mockNombaAccount(accountRef: string, accountName: string) {
  const hex = crypto.createHash("sha256").update(accountRef).digest("hex");
  const eightDigits = String(parseInt(hex.slice(0, 8), 16) % 100_000_000).padStart(8, "0");
  return {
    bankName: "Nombank MFB (SANDBOX)",
    bankAccountName: `DIGITAL/${accountName}`,
    bankAccountNumber: `99${eightDigits}`,
    accountRef,
  };
}