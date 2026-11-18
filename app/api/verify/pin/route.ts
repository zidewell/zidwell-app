// app/api/verify/pin/route.ts
// FIRST-TIME PIN setup only. Changing an existing PIN must go through the PIN-reset flow.
import bcrypt from "bcryptjs";
import { verifyRoute } from "@/lib/api/verify-route";
import { getKycStatus } from "@/lib/kyc/status";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

function isWeakPin(p: string) {
  return (
    /^(\d)\1{3}$/.test(p) || // 0000, 7777
    "0123456789".includes(p) || // 1234
    "9876543210".includes(p) || // 4321
    ["1212", "2580", "1122", "6969", "2000", "2024", "2025", "2026"].includes(p)
  );
}

export const POST = verifyRoute(async ({ user, req, respond }) => {
  const { pin, confirmPin } = await req.json().catch(() => ({}) as any);

  if (!pin || !confirmPin) {
    return respond({ error: "Please enter and confirm your PIN.", code: "MISSING_PIN" }, 400);
  }
  if (!/^\d{4}$/.test(pin)) {
    return respond({ error: "Your PIN must be exactly 4 digits.", code: "INVALID_PIN_FORMAT" }, 400);
  }
  if (pin !== confirmPin) {
    return respond({ error: "The two PINs don't match.", code: "PIN_MISMATCH" }, 400);
  }
  if (isWeakPin(pin)) {
    return respond(
      { error: "That PIN is too easy to guess. Avoid 1234, 0000 or repeated digits.", code: "WEAK_PIN" },
      400,
    );
  }

  const st = await getKycStatus(user.id);
  if (st.blocked) {
    return respond(
      { error: "Verification isn't available in your region yet.", code: "REGION_UNSUPPORTED" },
      403,
    );
  }
  if (st.steps.identity !== "done") {
    return respond({ error: "Verify your identity first.", code: "STEP_LOCKED", step: "identity" }, 409);
  }
  if (st.steps.pin === "done") {
    return respond(
      { error: "A PIN is already set. Use 'Reset PIN' to change it.", code: "PIN_ALREADY_SET" },
      409,
    );
  }

  const hashed = await bcrypt.hash(pin, 10);
  const db = getSupabaseAdmin() as any;

  const { data, error } = await db
    .from("users")
    .update({
      transaction_pin: hashed,
      pin_set: true,
      pin_attempts: 0,
      pin_locked_until: null,
      pin_updated_at: new Date().toISOString(),
      // Persisted progress: 2 = PIN set (identity must be done to get here).
      verification_step: 2,
    })
    .eq("id", user.id)
    .or("pin_set.is.null,pin_set.eq.false") // atomic: only if still unset
    .select("id");

  if (error) {
    return respond(
      { error: "We couldn't save your PIN. Please try again.", code: "DB_UPDATE_FAILED", retryable: true },
      500,
    );
  }
  if (!data?.length) {
    return respond({ error: "A PIN is already set.", code: "PIN_ALREADY_SET" }, 409);
  }
  return respond({ success: true });
});