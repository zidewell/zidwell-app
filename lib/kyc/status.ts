// lib/kyc/status.ts
// Single source of truth for "where is this user in verification?".
// Computed from the database every time. The client never decides the next step.
//
// Two paths, one machine:
//   NEW user        profile -> identity -> PIN -> (CAC if registered business) -> account is created
//   EXISTING user   profile -> identity -> (CAC if business account)           -> done. NO account creation.
//   ("existing" = users.kyc_cohort = 'existing', set once by the migration)
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { kycMode } from "@/lib/kyc/mode";

// FIXED: one union, "profile" included.
export type StepKey = "profile" | "identity" | "pin" | "business" | "account";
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

  const needsCac =
    isBusinessAccount &&
    !declaredUnregistered &&
    (existing || (u?.purpose === "business" && u?.is_business_registered === true));

  // profile is done once users.purpose has been set.
  const profileDone = !!u?.purpose;

  const identityDone = !!u?.identity_verified;
  const pinDone = !!u?.pin_set;
  const businessDone = !needsCac || cacDone;
  const accountDone = !!u?.bank_account_number;

  const steps: Record<StepKey, StepState> = {
    // FIXED: profile now exists in the record.
    profile: profileDone ? "done" : "todo",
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

  // FIXED: profile comes first so API routes can gate on it.
  const order: StepKey[] = ["profile", "identity", "pin", "business", "account"];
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
    legacy: existing,
    canDeclareUnregistered: existing && isBusinessAccount && !declaredUnregistered && !cacDone,
  };
}

export type KycStatus = Awaited<ReturnType<typeof getKycStatus>>;