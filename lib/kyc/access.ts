// lib/kyc/access.ts
// One authoritative definition of "can this user access verified-only pages?"
//
// Legacy `bvn_verification === "verified"` is intentionally NOT sufficient:
// existing users must complete the new profile + Prembly re-verification steps.
import { getKycStatus, type KycStatus } from "@/lib/kyc/status";

export type KycAccessResult = {
  verified: boolean;
  complete: boolean;
  identityDone: boolean;
  next: KycStatus["next"];
  blocked: KycStatus["blocked"];
  code: "KYC_VERIFICATION_REQUIRED" | "KYC_REGION_UNSUPPORTED" | null;
  message: string;
  activationRequired: boolean;
  activationPaid: boolean;
  activationFee: number;
  activationMinDeposit: number;
};

/** Pure evaluator; useful when a caller already loaded the KYC status. */
export function evaluateKycAccess(status: KycStatus): KycAccessResult {
  const identityDone = status.steps.identity === "done";
  const verified = status.complete && identityDone && !status.blocked;

  if (status.blocked === "region") {
    return {
      verified,
      complete: status.complete,
      identityDone,
      next: status.next,
      blocked: status.blocked,
      code: "KYC_REGION_UNSUPPORTED",
      message:
        "Verification is currently available in Nigeria only. Contact support if you need access.",
      activationRequired: status.activationRequired,
      activationPaid: status.activationPaid,
      activationFee: status.activationFee,
      activationMinDeposit: status.activationMinDeposit,
    };
  }

  return {
    verified,
    complete: status.complete,
    identityDone,
    next: status.next,
    blocked: status.blocked,
    code: verified ? null : "KYC_VERIFICATION_REQUIRED",
    message: verified
      ? "Verified"
      : "Complete verification to access this feature.",
    activationRequired: status.activationRequired,
    activationPaid: status.activationPaid,
    activationFee: status.activationFee,
    activationMinDeposit: status.activationMinDeposit,
  };
}

/** Server truth, recomputed from the database on every call. */
export async function getKycAccess(userId: string): Promise<KycAccessResult> {
  return evaluateKycAccess(await getKycStatus(userId));
}

/** JSON body shared by route handlers that enforce KYC access. */
export function kycAccessErrorBody(access: KycAccessResult) {
  return {
    error: access.message,
    code: access.code,
    requiresVerification: !access.verified,
    kycNextStep: access.next,
    kycComplete: access.complete,
  };
}
