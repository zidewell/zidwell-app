// app/api/verify/business-cac/route.ts
// NOTE: this verifies the company EXISTS. It does not yet prove the user OWNS it
// (director/proprietor match). Add that once you have a sample CAC response.
//
// Existing business accounts can alternatively declare "not CAC-registered"
// ({ notRegistered: true }). That is logged and treated like an unregistered signup
// (standard account, extra review on large transactions).
import { verifyRoute } from "@/lib/api/verify-route";
import { getKycStatus } from "@/lib/kyc/status";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { verifyCACBasic } from "@/lib/prembly";
import { compareNames } from "@/lib/name-match";
import { checkAndIncrement, refundAttempt, CAC_RATE_LIMIT } from "@/lib/kyc/rate-limit-verify";

export const maxDuration = 60;

const NAME_MATCH_THRESHOLD = 0.6;
const BIZ_COLS =
  "id, user_id, business_name, signup_business_name, cac_verified, verification_logs, cac_number";

export const POST = verifyRoute(async ({ user, req, respond }) => {
  const db = getSupabaseAdmin() as any;
  const userId = user.id;
  const body = (await req.json().catch(() => ({}))) as { rcNumber?: string; notRegistered?: boolean };

  const st = await getKycStatus(userId);
  if (st.blocked) {
    return respond(
      { error: "Verification isn't available in your region yet.", code: "REGION_UNSUPPORTED" },
      403,
    );
  }
  if (st.steps.business === "locked") {
    return respond(
      { error: "Please finish the earlier steps first.", code: "STEP_LOCKED", step: st.next },
      409,
    );
  }

  // find or create the business row (older accounts may not have one)
  let { data: business } = await db.from("businesses").select(BIZ_COLS).eq("user_id", userId).maybeSingle();
  if (!business) {
    const { data: created } = await db
      .from("businesses")
      .insert({ user_id: userId, business_name: "Unnamed business" })
      .select(BIZ_COLS)
      .single();
    business = created;
  }
  if (!business) {
    return respond(
      { error: "Business record not found. Please contact support.", code: "BUSINESS_NOT_FOUND" },
      404,
    );
  }

  const logs: any[] = Array.isArray(business.verification_logs) ? business.verification_logs : [];
  const keepLogs = (extra: any) => [...logs, extra].slice(-20);

  // ── Existing business account that is not CAC-registered ──
  if (body.notRegistered === true) {
    if (!st.canDeclareUnregistered) {
      return respond({ error: "This option isn't available for your account.", code: "NOT_ALLOWED" }, 403);
    }
    await db
      .from("businesses")
      .update({
        is_registered: false,
        verification_status: "unregistered",
        verification_logs: keepLogs({
          step: "cac",
          status: "declared_unregistered",
          timestamp: new Date().toISOString(),
        }),
      })
      .eq("id", business.id);
    await db.from("users").update({ is_business_registered: false }).eq("id", userId);
    return respond({ success: true, declaredUnregistered: true });
  }

  // ── CAC number ──
  const m = String(body.rcNumber ?? "")
    .trim()
    .toUpperCase()
    .match(/^(RC|BN|IT|LP|LLP)?\s*(\d{3,9})$/);
  if (!m) {
    return respond({ error: "Enter a valid CAC number, e.g. RC1234567.", code: "INVALID_RC" }, 400);
  }
  const companyType = (m[1] ?? "RC") as "RC" | "BN" | "IT" | "LP" | "LLP";
  const cleanedRc = m[2];

  if (business.cac_verified) {
    return respond({
      success: true,
      verifiedBusinessName: business.business_name || "Business",
      nameMatched: true,
      nameMismatch: false,
      cached: true,
    });
  }

  const rate = await checkAndIncrement(userId, "cac", CAC_RATE_LIMIT);
  if (!rate.allowed) {
    return respond(
      {
        error: `Too many CAC attempts. Please try again in ${Math.ceil((rate.retryAfterSeconds || 60) / 60)} minutes.`,
        code: "RATE_LIMITED",
        retryAfterSeconds: rate.retryAfterSeconds,
      },
      429,
    );
  }

  const result = await verifyCACBasic({ rcNumber: cleanedRc, companyType });

  if (result.down) {
    await refundAttempt(userId, "cac");
    return respond(
      {
        error: "Our verification partner is unavailable. Please try again in a minute.",
        code: "PROVIDER_UNAVAILABLE",
        retryable: true,
      },
      503,
    );
  }

  if (!result.ok) {
    await db
      .from("businesses")
      .update({
        verification_logs: keepLogs({
          step: "cac",
          provider: "prembly",
          status: "failed",
          rc_number: cleanedRc,
          message: result.error,
          timestamp: new Date().toISOString(),
        }),
      })
      .eq("id", business.id);

    const lowerErr = (result.error || "").toLowerCase();
    let message = "We couldn't verify your CAC number. Please check it and try again.";
    if (lowerErr.includes("not found") || lowerErr.includes("record")) {
      message = "We couldn't find a company with that number. Check the number on your CAC certificate.";
    } else if (lowerErr.includes("inactive") || lowerErr.includes("dissolved")) {
      message = "The company on record appears inactive or dissolved. Please contact support.";
    }
    return respond({ error: message, code: "CAC_VERIFICATION_FAILED" }, 400);
  }

  const data: any = result.data || {};
  const reference = result.verification?.reference ?? null;
  const cacCompanyName = String(data.company_name || "").trim();

  const signupName = business.signup_business_name || business.business_name || "";
  const nameResult = compareNames(signupName, cacCompanyName, {
    stripCorporate: true,
    threshold: NAME_MATCH_THRESHOLD,
  });
  const verifiedBusinessName = (cacCompanyName || signupName || "").toUpperCase();

  const { error: updateErr } = await db
    .from("businesses")
    .update({
      cac_number: data.rc_number || cleanedRc,
      rc_number: data.rc_number || cleanedRc,
      company_name: cacCompanyName || null,
      company_status: data.company_status || null,
      business_address: data.company_address || null,
      cac_data: data,
      cac_verified: true,
      verification_status: "verified",
      verification_completed: true,
      business_kyc_completed: true,
      verified_at: new Date().toISOString(),
      verification_reference: reference,
      verification_id: reference,
      is_registered: true,
      business_name: verifiedBusinessName,
      signup_business_name: business.signup_business_name || business.business_name,
      name_mismatch: !nameResult.matched,
      verification_logs: keepLogs({
        step: "cac",
        provider: "prembly",
        status: "success",
        rc_number: data.rc_number || cleanedRc,
        reference,
        signup_business_name: signupName,
        cac_verified_name: cacCompanyName,
        name_match_score: Number(nameResult.score.toFixed(3)),
        name_matched: nameResult.matched,
        timestamp: new Date().toISOString(),
      }),
    })
    .eq("id", business.id);

  if (updateErr) {
    console.error("[verify/business-cac] update error:", updateErr.message);
    return respond(
      { error: "We couldn't save your CAC verification. Please try again.", code: "DB_UPDATE_FAILED", retryable: true },
      500,
    );
  }

  await db
    .from("users")
    .update({
      is_business_registered: true,
      // Persisted progress: 3 = business (CAC) verified.
      verification_step: 3,
    })
    .eq("id", userId);

  return respond({
    success: true,
    verifiedBusinessName,
    companyStatus: data.company_status || null,
    nameMatched: nameResult.matched,
    nameMismatch: !nameResult.matched,
    reference,
  });
});