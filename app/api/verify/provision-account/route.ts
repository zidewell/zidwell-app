// app/api/verify/provision-account/route.ts
// Creates the Nomba virtual account. Safe to call repeatedly / concurrently:
//  - prerequisites come from getKycStatus
//  - claim_provisioning() lets exactly ONE request run
//  - if Nomba already created the account earlier, we recover it instead of failing
import { verifyRoute } from "@/lib/api/verify-route";
import { getKycStatus } from "@/lib/kyc/status";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { createNombaAccount, fetchNombaAccountByRef } from "@/lib/nomba";
import { decryptId } from "@/lib/kyc/crypto";

export const maxDuration = 60;

const BANK_COLS =
  "bank_name, bank_account_name, bank_account_number, purpose, is_business_registered";

const accountBody = (row: any) => {
  const isBiz = row?.purpose === "business" && row?.is_business_registered === true;
  return {
    success: true,
    provider: "nomba",
    accountType: isBiz ? "business" : "personal",
    account: {
      accountNumber: row.bank_account_number,
      accountName: row.bank_account_name,
      bankName: row.bank_name,
    },
    updates: {
      verificationCompleted: true,
      identityVerified: true,
      bvnVerification: "verified",
      bankName: row.bank_name,
      bankAccountName: row.bank_account_name,
      bankAccountNumber: row.bank_account_number,
    },
  };
};

export const POST = verifyRoute(async ({ user, respond }) => {
  const db = getSupabaseAdmin() as any;

  const st = await getKycStatus(user.id);
  if (st.blocked) {
    return respond(
      { error: "Verification isn't available in your region yet.", code: "REGION_UNSUPPORTED" },
      403,
    );
  }

  if (st.steps.account === "done") {
    const { data: row } = await db.from("users").select(BANK_COLS).eq("id", user.id).single();
    return respond({ ...accountBody(row), alreadyProvisioned: true });
  }
  // Existing customers keep the account they have. Never create a second one.
  if (st.legacy) {
    return respond(
      { error: "Your account already exists. Please contact support if you can't see it.", code: "ACCOUNT_EXISTS" },
      409,
    );
  }
  if (st.steps.account !== "todo") {
    return respond(
      { error: "Please finish the earlier steps first.", code: "STEP_LOCKED", step: st.next },
      409,
    );
  }

  // Only ONE request may create the account
  const { data: claimed, error: claimErr } = await db.rpc("claim_provisioning", {
    p_user_id: user.id,
  });
  if (claimErr) {
    console.error("[provision] claim failed", claimErr.message);
    return respond(
      { error: "Something went wrong. Please try again.", code: "CLAIM_FAILED", retryable: true },
      500,
    );
  }
  if (!claimed) {
    const { data: row } = await db.from("users").select(BANK_COLS).eq("id", user.id).single();
    if (row?.bank_account_number) return respond({ ...accountBody(row), alreadyProvisioned: true });
    return respond(
      {
        error: "Your account is being created. Please wait a few seconds.",
        code: "IN_PROGRESS",
        retryable: true,
      },
      409,
    );
  }

  const fail = async (status: number, body: any) => {
    await db.from("users").update({ provision_status: "failed" }).eq("id", user.id);
    return respond(body, status);
  };

  const { data: u } = await db
    .from("users")
    .select("id, full_name, encrypted_bvn, bvn_data, purpose, is_business_registered")
    .eq("id", user.id)
    .single();

  let bvn: string | undefined;
  try {
    // fallback: users verified before encrypted_bvn existed
    bvn = u?.encrypted_bvn ? decryptId(u.encrypted_bvn) : u?.bvn_data?.bvn;
  } catch (e: any) {
    console.error("[provision] BVN decrypt failed:", e?.message);
  }
  if (!bvn) {
    return fail(400, {
      error: "We couldn't find your verified BVN. Please verify your identity again.",
      code: "MISSING_BVN",
      step: "identity",
    });
  }

  const isRegisteredBusiness = u.purpose === "business" && u.is_business_registered === true;
  let accountName: string = u.full_name;
  if (isRegisteredBusiness) {
    const { data: biz } = await db
      .from("businesses")
      .select("company_name, business_name")
      .eq("user_id", user.id)
      .maybeSingle();
    accountName = biz?.company_name || biz?.business_name || u.full_name;
  }

  let acc = (await createNombaAccount({ accountName, accountRef: u.id, bvn })).account;
  if (!acc) acc = (await fetchNombaAccountByRef(u.id)) ?? undefined; // half-finished earlier attempt
  if (!acc) {
    return fail(502, {
      error: "We couldn't create your account right now. Please try again in a moment.",
      code: "NOMBA_FAILED",
      retryable: true,
    });
  }

  const { error: updErr } = await db
    .from("users")
    .update({
      bank_name: acc.bankName,
      bank_account_name: acc.bankAccountName,
      bank_account_number: acc.bankAccountNumber,
      wallet_id: acc.accountRef,
      wallet_updated_at: new Date().toISOString(),
      primary_provider: "nomba",
      wallet_provider: "nomba",
      verification_completed: true,
      verification_status: "verified",
      kyc_level: "verified",
      provision_status: "done",
      // Persisted progress: 4 = wallet account created, verification complete.
      verification_step: 4,
      kyc_completed_at: new Date().toISOString(),
    })
    .eq("id", user.id);

  if (updErr) {
    // The account exists at Nomba. A retry recovers it through fetchNombaAccountByRef.
    console.error("[provision] DB write failed after Nomba success:", updErr.message);
    return fail(500, {
      error: "Your account was created but we couldn't save it. Tap retry.",
      code: "DB_UPDATE_FAILED",
      retryable: true,
    });
  }

  if (isRegisteredBusiness) {
    await db
      .from("businesses")
      .update({
        bank_name: acc.bankName,
        bank_account_name: acc.bankAccountName,
        bank_account_number: acc.bankAccountNumber,
      })
      .eq("user_id", user.id);
  }

  return respond(
    accountBody({
      bank_name: acc.bankName,
      bank_account_name: acc.bankAccountName,
      bank_account_number: acc.bankAccountNumber,
      purpose: u.purpose,
      is_business_registered: u.is_business_registered,
    }),
  );
});