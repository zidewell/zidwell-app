// lib/kyc/status.ts
// Single source of truth for "where is this user in verification?".
// Computed from the database every time. The client never decides the next step.
//
// Two paths, one machine:
//   NEW user        identity -> PIN -> (CAC if registered business) -> account is created
//   EXISTING user   identity -> (CAC if business account)           -> done. NO account creation.
//   ("existing" = users.kyc_cohort = 'existing', set once by the migration)
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { kycMode } from "@/lib/kyc/mode";

export type StepKey = "identity" | "pin" | "business" | "account";
export type StepState = "done" | "todo" | "locked" | "skipped" | "review";

export async function getKycStatus(userId: string) {
  const db = getSupabaseAdmin() as any;

  const { data: u } = await db
    .from("users")
    .select(
      "identity_verified, verification_status, pin_set, bank_account_number, purpose, is_business_registered, has_business_account_pro, region, kyc_cohort",
    )
    .eq("id", userId)
    .single();

  const { data: biz } = await db
    .from("businesses")
    .select("cac_verified, verification_status")
    .eq("user_id", userId)
    .maybeSingle();

  const existing = u?.kyc_cohort === "existing";
  const isBusinessAccount =
    u?.purpose === "business" || !!biz || u?.has_business_account_pro === true;
  const declaredUnregistered = biz?.verification_status === "unregistered";
  const cacDone = !!biz?.cac_verified;

  // Who must verify a CAC number?
  //  - existing business accounts: always (unless they declared they are not CAC-registered)
  //  - new users: only if they said at signup that the business is CAC-registered
  const needsCac =
    isBusinessAccount &&
    !declaredUnregistered &&
    (existing || (u?.purpose === "business" && u?.is_business_registered === true));

  const identityDone = !!u?.identity_verified;
  const pinDone = !!u?.pin_set;
  const businessDone = !needsCac || cacDone;
  const accountDone = !!u?.bank_account_number;

  const steps: Record<StepKey, StepState> = {
    identity: identityDone
      ? "done"
      : u?.verification_status === "needs_review"
        ? "review"
        : "todo",
    pin: pinDone ? "done" : identityDone ? "todo" : "locked",
    business: !needsCac
      ? "skipped"
      : cacDone
        ? "done"
        : identityDone && pinDone
          ? "todo"
          : "locked",
    account: accountDone
      ? "done"
      : identityDone && pinDone && businessDone
        ? "todo"
        : "locked",
  };

  // BVN works for Nigerians only
  const blocked: "region" | null = u?.region === "outside" ? "region" : null;

  const order: StepKey[] = ["identity", "pin", "business", "account"];
  const next: StepKey | null = blocked
    ? null
    : (order.find((k) => steps[k] === "todo") ?? null);

  const complete = order.every((k) => steps[k] === "done" || steps[k] === "skipped");

  return {
    steps,
    next,
    blocked,
    complete,
    mode: kycMode(),
    legacy: existing, // existing customer: verify only, never create an account
    canDeclareUnregistered: existing && isBusinessAccount && !declaredUnregistered && !cacDone,
  };
}

export type KycStatus = Awaited<ReturnType<typeof getKycStatus>>;