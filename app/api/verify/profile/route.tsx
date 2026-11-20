// app/api/verify/profile/route.ts
// Collects what the NEW signup asks and old accounts never provided — but as
// real verification steps. Each section is saved on its own and the client
// re-reads /api/verify/status after every save, exactly like identity/PIN/CAC.
//
// Sections: region -> purpose -> business -> preferences
import { verifyRoute } from "@/lib/api/verify-route";
import { getKycStatus } from "@/lib/kyc/status";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import {
  PURPOSES,
  BUSINESS_TYPES,
  TEAM_SIZES,
  HEARD_FROM,
  ATTRACTIONS,
} from "@/lib/kyc/profile-options";

const has = (list: readonly string[], v: unknown) => typeof v === "string" && list.includes(v);
const nowIso = () => new Date().toISOString();

export const POST = verifyRoute(async ({ user, req, respond }) => {
  const db = getSupabaseAdmin() as any;
  const b = await req.json().catch(() => ({}) as any);

  const section = b.section;
  if (!["region", "purpose", "business", "preferences"].includes(section)) {
    return respond(
      { error: "Unknown profile step.", code: "INVALID_SECTION" },
      400,
    );
  }

  // Region comes first. It can be outside Nigeria, in which case verification
  // is blocked — but the answer must still be saved.
  if (section === "region") {
    if (b.region !== "nigeria" && b.region !== "outside") {
      return respond(
        { error: "Select where you're based.", code: "INVALID_REGION" },
        400,
      );
    }
    const { error } = await db
      .from("users")
      .update({ region: b.region, updated_at: nowIso() })
      .eq("id", user.id);
    if (error) {
      return respond(
        { error: "We couldn't save that. Please try again.", code: "DB_UPDATE_FAILED", retryable: true },
        500,
      );
    }
    return respond({ success: true, section });
  }

  const st = await getKycStatus(user.id);
  if (st.blocked) {
    return respond(
      { error: "Verification isn't available in your region yet.", code: "REGION_UNSUPPORTED" },
      403,
    );
  }

  const { data: me } = await db
    .from("users")
    .select("purpose")
    .eq("id", user.id)
    .single();

  // ── STEP 2: purpose ──────────────────────────────────────────────────────
  if (section === "purpose") {
    if (!has(PURPOSES, b.purpose)) {
      return respond(
        { error: "Tell us if you use Zidwell for personal or business.", code: "INVALID_PURPOSE" },
        400,
      );
    }
    const { error } = await db
      .from("users")
      .update({
        purpose: b.purpose,
        // Business details are saved in the next step. Default false so the
        // column stays valid until the business step sets the real answer.
        is_business_registered: false,
        updated_at: nowIso(),
      })
      .eq("id", user.id);
    if (error) {
      return respond(
        { error: "We couldn't save that. Please try again.", code: "DB_UPDATE_FAILED", retryable: true },
        500,
      );
    }
    // A business that was previously marked unregistered must be re-checked.
    if (b.purpose === "business") {
      await db
        .from("businesses")
        .update({ verification_status: "pending", updated_at: nowIso() })
        .eq("user_id", user.id)
        .eq("verification_status", "unregistered");
    }
    return respond({ success: true, section });
  }

  // ── STEP 3: business details ─────────────────────────────────────────────
  if (section === "business") {
    if (me?.purpose !== "business") {
      return respond(
        { error: "Finish the previous step first.", code: "WRONG_STEP" },
        409,
      );
    }
    if (typeof b.isBusinessRegistered !== "boolean") {
      return respond(
        { error: "Tell us whether your business is CAC-registered.", code: "INVALID_REGISTERED" },
        400,
      );
    }
    if (!has(BUSINESS_TYPES, b.businessType) || !has(TEAM_SIZES, b.teamSize)) {
      return respond(
        { error: "Choose your business type and team size.", code: "INVALID_BUSINESS" },
        400,
      );
    }
    const name = String(b.businessName ?? "").trim().slice(0, 150);
    if (b.isBusinessRegistered && name.length < 2) {
      return respond(
        { error: "Enter your business name as it appears on your CAC certificate.", code: "NAME_REQUIRED" },
        400,
      );
    }

    const { data: existing } = await db
      .from("businesses")
      .select("id, business_name, signup_business_name, cac_verified, verification_status")
      .eq("user_id", user.id)
      .maybeSingle();

    const verificationStatus = b.isBusinessRegistered
      ? existing?.cac_verified
        ? existing.verification_status
        : "pending"
      : "unregistered";

    const fields = {
      business_type: b.businessType,
      team_size: b.teamSize,
      is_registered: b.isBusinessRegistered,
      verification_status: verificationStatus,
      updated_at: nowIso(),
    };

    let saveError: any = null;
    if (existing) {
      ({ error: saveError } = await db
        .from("businesses")
        .update({
          ...fields,
          ...(name ? { business_name: name } : {}),
          signup_business_name: existing.signup_business_name || name || null,
        })
        .eq("id", existing.id));
    } else {
      ({ error: saveError } = await db.from("businesses").insert({
        user_id: user.id,
        business_name: name || "Unnamed business",
        signup_business_name: name || null,
        ...fields,
        business_kyc_completed: false,
      }));
    }
    if (saveError) {
      return respond(
        { error: "We couldn't save your business details. Please try again.", code: "DB_UPDATE_FAILED", retryable: true },
        500,
      );
    }

    const { error: userError } = await db
      .from("users")
      .update({
        is_business_registered: b.isBusinessRegistered,
        updated_at: nowIso(),
      })
      .eq("id", user.id);
    if (userError) {
      return respond(
        { error: "We couldn't save that. Please try again.", code: "DB_UPDATE_FAILED", retryable: true },
        500,
      );
    }
    return respond({ success: true, section });
  }

  // ── STEP 4: preferences ──────────────────────────────────────────────────
  if (!has(HEARD_FROM, b.heardFrom)) {
    return respond(
      { error: "Tell us how you heard about us.", code: "INVALID_HEARD_FROM" },
      400,
    );
  }
  const attractions = Array.isArray(b.attractions)
    ? (b.attractions as unknown[]).filter((a) => has(ATTRACTIONS, a)).slice(0, 10)
    : [];

  const { error } = await db
    .from("users")
    .update({
      heard_from: b.heardFrom,
      attractions: attractions.length ? attractions : null,
      updated_at: nowIso(),
    })
    .eq("id", user.id);
  if (error) {
    return respond(
      { error: "We couldn't save that. Please try again.", code: "DB_UPDATE_FAILED", retryable: true },
      500,
    );
  }
  return respond({ success: true, section });
});
