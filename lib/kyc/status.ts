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
import { activationRequired, getActivationTerms } from "@/lib/activation";

// Profile collection is split into real, individually-saved verification steps,
// exactly like identity / PIN / CAC. Each step is persisted as soon as the user
// answers it, and the server decides what comes next.
export type StepKey =
  | "profile_region"
  | "profile_purpose"
  | "profile_business"
  | "profile_preferences"
  | "identity"
  | "pin"
  | "business"
  | "account";
export type StepState = "done" | "todo" | "locked" | "skipped" | "review";

export async function getKycStatus(userId: string) {
  const db = getSupabaseAdmin() as any;

  const { data: u } = await db
    .from("users")
    .select(
      "identity_verified, verification_status, pin_set, bank_account_number, purpose, is_business_registered, has_business_account_pro, region, heard_from, attractions, kyc_cohort, activation_paid",
    )
    .eq("id", userId)
    .single();

  const { data: biz } = await db
    .from("businesses")
    .select(
      "cac_verified, verification_status, business_name, signup_business_name, business_type, team_size, is_registered",
    )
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

  // ── Profile steps: each one is saved on its own ──────────────────────────
  const regionDone = !!u?.region;
  const purposeDone = !!u?.purpose;
  const isBusinessPurpose = u?.purpose === "business";

  const businessProfileDone =
    !isBusinessPurpose ||
    (!!biz &&
      !!biz.business_type &&
      !!biz.team_size &&
      typeof biz.is_registered === "boolean" &&
      (!biz.is_registered || !!(biz.business_name || biz.signup_business_name)));

  // heard_from is the one required preference; attractions may be empty.
  const preferencesDone = !!u?.heard_from;

  const identityDone = !!u?.identity_verified;
  const pinDone = !!u?.pin_set;
  const businessDone = !needsCac || cacDone;

  // Existing users are re-verifying an account that already exists.
  // They must never be sent through PIN setup or account provisioning again,
  // even if their old row is missing pin_set / bank_account_number.
  const pinRequired = !existing;
  const pinReady = !pinRequired || pinDone;
  const accountDone = existing || !!u?.bank_account_number;

  const steps: Record<StepKey, StepState> = {
    profile_region: regionDone ? "done" : "todo",
    profile_purpose: purposeDone ? "done" : regionDone ? "todo" : "locked",
    profile_business: !isBusinessPurpose
      ? "skipped"
      : businessProfileDone
        ? "done"
        : purposeDone
          ? "todo"
          : "locked",
    profile_preferences: preferencesDone ? "done" : purposeDone ? "todo" : "locked",
    identity: identityDone
      ? "done"
      : u?.verification_status === "needs_review"
        ? "review"
        : "todo",
    pin: !pinRequired ? "skipped" : pinDone ? "done" : identityDone ? "todo" : "locked",
    business: !needsCac
      ? "skipped"
      : cacDone
        ? "done"
        : identityDone && pinReady
          ? "todo"
          : "locked",
    account: accountDone
      ? "done"
      : identityDone && pinReady && businessDone
        ? "todo"
        : "locked",
  };

  // BVN works for Nigerians only
  const blocked: "region" | null = u?.region === "outside" ? "region" : null;

  // Profile steps come first so API routes can gate on each one.
  const order: StepKey[] = [
    "profile_region",
    "profile_purpose",
    "profile_business",
    "profile_preferences",
    "identity",
    "pin",
    "business",
    "account",
  ];
  const next: StepKey | null = blocked
    ? null
    : (order.find((k) => steps[k] === "todo") ?? null);

  const complete = order.every((k) => steps[k] === "done" || steps[k] === "skipped");

  const actRequired = activationRequired(u, biz);
  const activationTerms = getActivationTerms(u);

  return {
    steps,
    next,
    blocked,
    complete,
    mode: kycMode(),
    legacy: existing,
    canDeclareUnregistered:
      existing && isBusinessAccount && !declaredUnregistered && !cacDone,
    // ─── NEW ───
    activationRequired: actRequired,
    activationPaid: u?.activation_paid === true,
    activationFee: activationTerms.fee,
    activationMinDeposit: activationTerms.minFunding,
  };
}

export type KycStatus = Awaited<ReturnType<typeof getKycStatus>>;