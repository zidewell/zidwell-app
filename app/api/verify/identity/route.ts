// app/api/verify/identity/route.ts
// BVN + live selfie.  Order: guards -> duplicate check -> rate limit -> liveness -> BVN+face -> save.
import { verifyRoute } from "@/lib/api/verify-route";
import { getKycStatus } from "@/lib/kyc/status";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { checkLiveness, verifyBVNWithFace } from "@/lib/prembly";
import { providerName } from "@/lib/kyc/mode";
import { validateBase64Image } from "@/lib/face-validation";
import { compareNames } from "@/lib/name-match";
import { hashId, encryptId } from "@/lib/kyc/crypto";
import {
  checkAndIncrement,
  refundAttempt,
  IDENTITY_RATE_LIMIT,
} from "@/lib/kyc/rate-limit-verify";

export const maxDuration = 60; // two provider calls, up to 25s each
export const dynamic = "force-dynamic"; // ensure this handler runs per-request, not at build time

const LIVENESS_MIN = Number(process.env.LIVENESS_MIN_PERCENT ?? 85);
// 0 = trust Prembly's own face-match flag. Set only after you've seen real scores in kyc_attempts.
const FACE_MIN = Number(process.env.FACE_MIN_CONFIDENCE ?? 0);
// Face + liveness already prove identity; only near-zero name overlap goes to manual review.
const NAME_REVIEW_BELOW = 0.3;

const TAG = "[verify/identity]";
const short = (id: string) => id?.slice(0, 8);

// The shape returned by verifyBVNWithFace when down === false and ok === true.
// Declared locally so we can safely narrow to it after the `down` guard.
type BVNVerified = {
  ok: true;
  down: false;
  faceMatched: boolean;
  faceConfidence: number | null;
  verifiedName: string;
  reference: string;
  data: any;
};

export const POST = verifyRoute(async ({ user, req, respond }) => {
  const t0 = Date.now();
  console.log(`${TAG} ▶ start user=${short(user.id)}`);

  const db = getSupabaseAdmin() as any;
  const body = await req.json().catch(() => ({}));
  const bvn = String(body.idNumber ?? body.bvn ?? "");
  const imageBase64 = body.imageBase64;

  console.log(`${TAG} payload user=${short(user.id)} idType=${body.idType} bvnLen=${bvn.length} imgLen=${imageBase64?.length ?? 0}`);

  if (String(body.idType ?? "bvn").toLowerCase() !== "bvn") {
    console.log(`${TAG} ✖ INVALID_ID_TYPE user=${short(user.id)} idType=${body.idType}`);
    return respond({ error: "Only BVN verification is supported.", code: "INVALID_ID_TYPE" }, 400);
  }
  if (!/^\d{11}$/.test(bvn)) {
    console.log(`${TAG} ✖ INVALID_ID_NUMBER user=${short(user.id)} bvnLen=${bvn.length}`);
    return respond({ error: "BVN must be exactly 11 digits.", code: "INVALID_ID_NUMBER" }, 400);
  }
  const img = validateBase64Image(imageBase64);
  if (!img.ok) {
    console.log(`${TAG} ✖ INVALID_IMAGE user=${short(user.id)} reason=${img.error}`);
    return respond({ error: img.error, code: "INVALID_IMAGE" }, 400);
  }

  const [st, { data: me }] = await Promise.all([
    getKycStatus(user.id),
    db.from("users").select("full_name, kyc_cohort").eq("id", user.id).single(),
  ]);
  console.log(`${TAG} status user=${short(user.id)} blocked=${st.blocked} identity=${st.steps.identity} cohort=${me?.kyc_cohort} name=${me?.full_name}`);

  if (st.blocked) {
    console.log(`${TAG} ✖ REGION_UNSUPPORTED user=${short(user.id)}`);
    return respond(
      { error: "Verification isn't available in your region yet.", code: "REGION_UNSUPPORTED" },
      403,
    );
  }
  if (st.steps.identity === "done") {
    console.log(`${TAG} ✔ cached identity user=${short(user.id)}`);
    return respond({
      success: true,
      cached: true,
      verifiedName: me?.full_name,
      nameMatched: true,
      nameMismatch: false,
    });
  }
  if (st.steps.identity === "review") {
    console.log(`${TAG} ✖ UNDER_REVIEW user=${short(user.id)}`);
    return respond(
      { error: "Your verification is under review. We'll email you once it's done.", code: "UNDER_REVIEW" },
      409,
    );
  }

  // Existing customer (users.kyc_cohort = 'existing'): their wallet account already exists.
  // We only verify identity and save the result; we never create or rename anything.
  const legacy = me?.kyc_cohort === "existing";
  console.log(`${TAG} legacy=${legacy} user=${short(user.id)}`);

  // One BVN = one account. Checked BEFORE spending money on the provider.
  const bvnHash = hashId("bvn", bvn);
  const { data: dup } = await db
    .from("users")
    .select("id")
    .eq("bvn_hash", bvnHash)
    .neq("id", user.id)
    .maybeSingle();
  if (dup) {
    console.log(`${TAG} ✖ BVN_ALREADY_USED user=${short(user.id)} dupOf=${short(dup.id)}`);
    return respond(
      {
        error: "This BVN is already linked to another Zidwell account. Contact support if this is a mistake.",
        code: "BVN_ALREADY_USED",
      },
      409,
    );
  }
  console.log(`${TAG} dup-check passed user=${short(user.id)}`);

  const rate = await checkAndIncrement(user.id, "identity", IDENTITY_RATE_LIMIT);
  console.log(`${TAG} rate user=${short(user.id)} allowed=${rate.allowed} retryAfter=${rate.retryAfterSeconds ?? 0}`);
  if (!rate.allowed) {
    return respond(
      {
        error: `Too many attempts. Please try again in ${Math.ceil((rate.retryAfterSeconds || 60) / 60)} minutes.`,
        code: "RATE_LIMITED",
        retryAfterSeconds: rate.retryAfterSeconds,
      },
      429,
    );
  }

  const log = async (outcome: string, extra: Record<string, any> = {}) => {
    try {
      await db.from("kyc_attempts").insert({
        user_id: user.id,
        step: "identity",
        provider: providerName(),
        outcome,
        ...extra,
      });
      console.log(`${TAG} kyc_attempts insert user=${short(user.id)} outcome=${outcome}`, extra);
    } catch (e) {
      console.log(`${TAG} kyc_attempts insert FAILED user=${short(user.id)} outcome=${outcome}`, e);
      /* logging must never break verification */
    }
  };

  const providerDown = async () => {
    await refundAttempt(user.id, "identity"); // not the user's fault
    await log("provider_down");
    return respond(
      {
        error: "Our verification partner is unavailable. Please try again in a minute.",
        code: "PROVIDER_UNAVAILABLE",
        retryable: true,
      },
      503,
    );
  };

  // ── A. Liveness: a real person, not a photo or a screen ──
  console.log(`${TAG} → liveness start user=${short(user.id)} min=${LIVENESS_MIN}`);
  const live = await checkLiveness(imageBase64, { bvn });
  console.log(`${TAG} ← liveness user=${short(user.id)} down=${live.down} ok=${live.ok} percent=${live.percent}`);
  if (live.down) return providerDown();
  if (!live.ok || live.percent < LIVENESS_MIN) {
    await log(`liveness_failed:${live.percent.toFixed(1)}`);
    return respond(
      {
        error:
          "We couldn't confirm a live face. Retake the selfie in good light, facing the camera, with no screens or printed photos.",
        code: "LIVENESS_FAILED",
      },
      400,
    );
  }

  // ── B. BVN lookup + face match against the BVN photo ──
  console.log(`${TAG} → bvn+face start user=${short(user.id)}`);
  const r = await verifyBVNWithFace({ number: bvn, imageBase64, signupName: me?.full_name });
  console.log(`${TAG} ← bvn+face user=${short(user.id)} down=${r.down} ok=${r.ok} faceMatched=${(r as any).faceMatched} faceConfidence=${(r as any).faceConfidence} ref=${(r as any).reference} verifiedName=${(r as any).verifiedName} faceSource=${(r as any).faceSource}`);
  if (r.down) return providerDown();
  if (!r.ok) {
    await log("bvn_rejected");
    return respond(
      { error: "We couldn't verify that BVN. Check the number and try again.", code: "BVN_INVALID" },
      400,
    );
  }

  // Narrow to the "verified" shape so the properties below are type-safe.
  const v = r as unknown as BVNVerified;

  if (!v.faceMatched || (FACE_MIN > 0 && (v.faceConfidence ?? 0) < FACE_MIN)) {
    console.log(`${TAG} ✖ FACE_MISMATCH user=${short(user.id)} faceMatched=${v.faceMatched} confidence=${v.faceConfidence} min=${FACE_MIN}`);
    await log("face_mismatch", { face_score: v.faceConfidence, provider_reference: v.reference });
    return respond(
      {
        error: "Your selfie didn't match the photo on your BVN. Retake it in good lighting with your face clear.",
        code: "FACE_MISMATCH",
      },
      400,
    );
  }

  // ── C. Name check (soft) ──
  const idName = v.verifiedName;
  const nm = compareNames(me?.full_name || "", idName, { threshold: 0.6 });
  const needsReview = !idName || nm.score < NAME_REVIEW_BELOW;
  const now = new Date().toISOString();
  console.log(`${TAG} name-check user=${short(user.id)} signup="${me?.full_name}" bvn="${idName}" score=${nm.score} matched=${nm.matched} needsReview=${needsReview}`);

  // never keep the plaintext BVN/NIN or any image in the JSON column
  const { bvn: _b, nin: _n, ...safeData } = (v.data ?? {}) as any;

  const common = {
    bvn_hash: bvnHash,
    encrypted_bvn: encryptId(bvn),
    id_verified_name: idName || null,
    name_mismatch: !nm.matched,
    verification_provider: providerName(),
    verification_reference: v.reference,
    verification_id: v.reference,
    bvn_data: safeData,
    updated_at: now,
  };

  if (needsReview) {
    console.log(`${TAG} → db update needs_review user=${short(user.id)}`);
    const { error } = await db
      .from("users")
      .update({ ...common, verification_status: "needs_review" })
      .eq("id", user.id);
    if (error?.code === "23505") {
      console.log(`${TAG} ✖ BVN_ALREADY_USED (on review update) user=${short(user.id)}`);
      return respond(
        { error: "This BVN is already linked to another Zidwell account.", code: "BVN_ALREADY_USED" },
        409,
      );
    }
    if (error) {
      console.log(`${TAG} ⚠ review update error user=${short(user.id)} code=${error.code} msg=${error.message}`);
    }
    await log("needs_review", {
      face_score: v.faceConfidence,
      name_score: nm.score,
      provider_reference: v.reference,
    });
    return respond(
      {
        error:
          "The name on your BVN is very different from the name you signed up with. Our team will review this and email you.",
        code: "NEEDS_REVIEW",
      },
      422,
    );
  }

  console.log(`${TAG} → db update verified user=${short(user.id)} legacy=${legacy}`);
  const { error: upErr } = await db
    .from("users")
    .update({
      ...common,
      identity_verified: true,
      bvn_verification: "verified",
      verification_status: "verified",
      kyc_level: "verified",
      verified_at: now,
      // Persisted progress: 1 = identity done. Existing customers with no
      // business step are already finished, so they jump to the last step.
      verification_step: legacy && st.steps.business === "skipped" ? 4 : 1,
      // Existing accounts keep their name (their wallet account is already named after it).
      // New users take the BVN name because their wallet account is created from it.
      ...(legacy ? { verification_completed: true, kyc_completed_at: now } : { full_name: idName }),
      face_match_verified: true,
      face_comparison_verified: true,
      face_comparison_score: v.faceConfidence,
      face_liveness_verified: true,
      face_liveness_score: live.percent,
    })
    .eq("id", user.id)
    .or("identity_verified.is.null,identity_verified.eq.false");

  if (upErr) {
    console.log(`${TAG} ✖ DB_UPDATE_FAILED user=${short(user.id)} code=${upErr.code} msg=${upErr.message}`);
    await log(`db_failed:${upErr.code ?? ""}`, { provider_reference: v.reference });
    if (upErr.code === "23505") {
      return respond(
        { error: "This BVN is already linked to another Zidwell account.", code: "BVN_ALREADY_USED" },
        409,
      );
    }
    return respond(
      { error: "We couldn't save your verification. Please try again.", code: "DB_UPDATE_FAILED", retryable: true },
      500,
    );
  }
  console.log(`${TAG} ✔ db update ok user=${short(user.id)}`);

  await log("verified", {
    face_score: v.faceConfidence,
    name_score: nm.score,
    provider_reference: v.reference,
  });

  console.log(`${TAG} ✔ DONE user=${short(user.id)} elapsedMs=${Date.now() - t0}`);

  return respond({
    success: true,
    verifiedName: idName,
    nameMatched: nm.matched,
    nameMismatch: !nm.matched,
    legacy,
  });
});