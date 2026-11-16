// app/api/verify/profile/route.ts
// Collects what the NEW signup asks and old accounts never provided:
//   personal vs business, business details, how they heard about us, what attracted them.
// Runs once (only while users.purpose is still empty). Allowed answers come from profile-options.ts.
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

export const POST = verifyRoute(async ({ user, req, respond }) => {
  const db = getSupabaseAdmin() as any;
  const b = await req.json().catch(() => ({}) as any);

  if (!has(PURPOSES, b.purpose)) {
    return respond({ error: "Tell us if you use Zidwell for personal or business.", code: "INVALID_PURPOSE" }, 400);
  }
  const purpose = b.purpose as "personal" | "business";

  const heardFrom = has(HEARD_FROM, b.heardFrom) ? (b.heardFrom as string) : null;
  const attractions = Array.isArray(b.attractions)
    ? (b.attractions as unknown[]).filter((a) => has(ATTRACTIONS, a)).slice(0, 10)
    : [];

  let biz: { registered: boolean; name: string; type: string; team: string } | null = null;
  if (purpose === "business") {
    if (typeof b.isBusinessRegistered !== "boolean") {
      return respond({ error: "Tell us whether your business is CAC-registered.", code: "INVALID_REGISTERED" }, 400);
    }
    if (!has(BUSINESS_TYPES, b.businessType) || !has(TEAM_SIZES, b.teamSize)) {
      return respond({ error: "Choose your business type and team size.", code: "INVALID_BUSINESS" }, 400);
    }
    const name = String(b.businessName ?? "").trim().slice(0, 150);
    if (b.isBusinessRegistered && name.length < 2) {
      return respond({ error: "Enter your business name as it appears on your CAC certificate.", code: "NAME_REQUIRED" }, 400);
    }
    biz = { registered: b.isBusinessRegistered, name, type: b.businessType, team: b.teamSize };
  }

  const st = await getKycStatus(user.id);
  if (st.blocked) {
    return respond({ error: "Verification isn't available in your region yet.", code: "REGION_UNSUPPORTED" }, 403);
  }
  if (st.steps.profile === "done") return respond({ success: true, cached: true });

  const { data: me } = await db.from("users").select("region").eq("id", user.id).single();

  // atomic: only while purpose is still empty
  const { data: updated, error } = await db
    .from("users")
    .update({
      purpose,
      // BVN is Nigeria-only and these accounts already have a BVN-based wallet
      region: me?.region ?? "nigeria",
      heard_from: heardFrom,
      attractions: attractions.length ? attractions : null,
      is_business_registered: purpose === "business" ? biz!.registered : false,
      updated_at: new Date().toISOString(),
    })
    .eq("id", user.id)
    .is("purpose", null)
    .select("id");

  if (error) {
    return respond({ error: "We couldn't save your details. Please try again.", code: "DB_UPDATE_FAILED", retryable: true }, 500);
  }
  if (!updated?.length) return respond({ success: true, cached: true }); // raced with another request

  if (biz) {
    const { data: existing } = await db
      .from("businesses")
      .select("id, business_name, signup_business_name, cac_verified, verification_status")
      .eq("user_id", user.id)
      .maybeSingle();

    // Not CAC-registered -> same treatment as an unregistered signup (no CAC step)
    const verificationStatus = biz.registered
      ? existing?.cac_verified
        ? existing.verification_status
        : "pending"
      : "unregistered";

    const fields = {
      business_type: biz.type,
      team_size: biz.team,
      is_registered: biz.registered,
      verification_status: verificationStatus,
      updated_at: new Date().toISOString(),
    };

    if (existing) {
      await db
        .from("businesses")
        .update({
          ...fields,
          ...(biz.name ? { business_name: biz.name } : {}),
          signup_business_name: existing.signup_business_name || biz.name || null,
        })
        .eq("id", existing.id);
    } else {
      await db.from("businesses").insert({
        user_id: user.id,
        business_name: biz.name || "Unnamed business",
        signup_business_name: biz.name || null,
        ...fields,
      });
    }
  }

  return respond({ success: true });
});