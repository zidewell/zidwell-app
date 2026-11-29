import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getNombaToken } from "@/lib/nomba";
import { transporter } from "@/lib/node-mailer";
import bcrypt from "bcryptjs";
import { createHash, timingSafeEqual } from "crypto";

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

function safeSecretEqual(provided: string, expected: string): boolean {
  const providedHash = createHash("sha256").update(provided).digest();
  const expectedHash = createHash("sha256").update(expected).digest();
  return timingSafeEqual(providedHash, expectedHash);
}

/**
 * This route has no browser caller. If an internal secret is configured,
 * require it. If none is configured, existing deployments keep working.
 */
function hasValidInternalSecret(req: NextRequest): boolean {
  const configuredSecrets = [
    process.env.INTERNAL_API_SECRET,
    process.env.ONBOARDING_API_SECRET,
  ].filter((value): value is string => Boolean(value));

  if (configuredSecrets.length === 0) return true;

  const provided =
    req.headers.get("x-internal-api-secret") ||
    req.headers.get("x-onboarding-secret") ||
    "";

  return configuredSecrets.some((secret) => safeSecretEqual(provided, secret));
}

export async function POST(req: NextRequest) {
  try {
    if (!hasValidInternalSecret(req)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const token = await getNombaToken();
    if (!token) {
      return NextResponse.json(
        { error: "Failed to authenticate with Nomba" },
        { status: 401 },
      );
    }

    const body = await req.json();
    const {
      bvn,
      userId,
      dateOfBirth,
      transactionPin,
      businessName,
      businessAddress,
      businessCategory,
      businessDescription,
      taxId,
      registrationNumber,
      bankName,
      bankCode,
      bankAccountNumber,
      bankAccountName,
    } = body;

    // ✅ 1. Validate required fields early
    if (!userId || !transactionPin) {
      return NextResponse.json(
        { error: "User ID and transaction PIN are required" },
        { status: 400 },
      );
    }

    // ✅ 2. Validate PIN length & digits
    if (!/^\d{4}$/.test(transactionPin)) {
      return NextResponse.json(
        { error: "Transaction PIN must be exactly 4 digits" },
        { status: 400 },
      );
    }

    // ✅ 3. Ensure pending user & BVN verified
    const { data: pendingUser, error: pendingError } = await supabase
      .from("pending_users")
      .select("*")
      .eq("id", userId)
      .eq("bvn_verification", "verified")
      .single();

    if (pendingError || !pendingUser) {
      return NextResponse.json(
        { error: "Pending user not found or BVN not verified" },
        { status: 403 },
      );
    }

    const {
      auth_id,
      email,
      first_name,
      last_name,
      phone,
      referred_by,
      referral_source,
    } = pendingUser;

    const generatedReferral = `${first_name.toLowerCase()}-${Date.now().toString(
      36,
    )}`;
    const hashedPin = await bcrypt.hash(transactionPin, 10);

    // Preserve existing wallet/referral state on replay. The old upsert reset
    // wallet_balance to 0 and regenerated referral data every time.
    const { data: existingUser } = await supabase
      .from("users")
      .select("wallet_balance, zidcoin_balance, referral_code, created_at")
      .eq("id", auth_id)
      .maybeSingle();

    // ✅ 4. Upsert user profile
    const { data: userData, error: userError } = await supabase
      .from("users")
      .upsert(
        {
          id: auth_id,
          email: email.toLowerCase(),
          first_name,
          last_name,
          phone,
          date_of_birth: dateOfBirth,
          admin_role: "user",
          transaction_pin: hashedPin,
          pin_set: true,
          wallet_balance: existingUser?.wallet_balance ?? 0,
          zidcoin_balance: existingUser?.zidcoin_balance ?? 20,
          referral_code: existingUser?.referral_code || generatedReferral,
          referred_by: referred_by || "",
          referral_source,
          bvn_verification: "verified",
          p_bank_name: bankName || "",
          p_bank_code: bankCode || "",
          p_account_number: bankAccountNumber || "",
          p_account_name: bankAccountName || "",
          created_at: existingUser?.created_at || new Date().toISOString(),
        },
        { onConflict: "id" },
      )
      .select()
      .single();

    if (userError) {
      console.error("❌ Upsert user error:", userError);
      return NextResponse.json(
        { error: "Failed to create user" },
        { status: 500 },
      );
    }

    // ✅ 5. Save business info
    const { error: businessError } = await supabase.from("businesses").upsert(
      {
        user_id: auth_id,
        business_name: businessName || "",
        business_address: businessAddress || "",
        business_category: businessCategory || "",
        business_description: businessDescription || "",
        tax_id: taxId || "",
        registration_number: registrationNumber || "",
        created_at: new Date().toISOString(),
      },
      { onConflict: "user_id" },
    );

    if (businessError) {
      console.error("❌ Business insert error:", businessError);
      return NextResponse.json(
        { error: "Failed to save business info" },
        { status: 500 },
      );
    }

    // ✅ 6. Referral reward handling
    // The old flow called a missing `add_zidcoin` RPC and then did a
    // non-atomic `zidcoin_balance + 5` update. The replacement RPC writes both
    // ZidCoin ledger rows and an idempotency marker in one transaction.
    if (referred_by) {
      const { data: bonusResult, error: refError } = await supabase.rpc(
        "award_signup_referral_bonus",
        {
          p_new_user_id: auth_id,
          p_referrer_code: referred_by,
          p_idempotency_key: `signup_referral_${auth_id}`,
        },
      );

      if (refError) {
        // Keep onboarding working if the migration has not been applied yet.
        if (refError.code === "42883") {
          console.warn(
            "Referral bonus RPC is not installed yet; skipping signup bonus",
          );
        } else {
          console.error("❌ Referral RPC error:", refError);
        }
      } else if (bonusResult && bonusResult.ok === false) {
        console.warn("Referral bonus not awarded:", bonusResult);
      }
    }

    // ✅ 7. Create virtual wallet with Nomba
    const nombaRes = await fetch(
      `${process.env.NOMBA_URL}/v1/accounts/virtual`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          accountId: process.env.NOMBA_ACCOUNT_ID!,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          accountName: `${first_name} ${last_name}`,
          accountRef: auth_id,
          bvn: bvn || undefined,
        }),
      },
    );

    const wallet = await nombaRes.json();

    console.log("💡 Nomba wallet response:", wallet);

    if (!nombaRes.ok || !wallet?.data) {
      console.error("❌ Nomba wallet error:", wallet);
      return NextResponse.json(
        { error: wallet.message || "Failed to create wallet" },
        { status: nombaRes.status },
      );
    }

    // ✅ 8. Save wallet info
    const { error: walletError } = await supabase
      .from("users")
      .update({
        bank_name: wallet.data.bankName,
        bank_account_name: wallet.data.bankAccountName,
        bank_account_number: wallet.data.bankAccountNumber,
        wallet_id: wallet.data.accountRef,
      })
      .eq("id", auth_id);

    if (walletError) {
      console.error("❌ Wallet update error:", walletError);
      return NextResponse.json(
        { error: "Failed to update wallet info" },
        { status: 500 },
      );
    }

    // ✅ 9. Delete pending record
    await supabase.from("pending_users").delete().eq("id", userId);

    // ✅ 10. Send welcome email (non-blocking)
    (async () => {
      try {
        const baseUrl =
          process.env.NODE_ENV === "development"
            ? process.env.NEXT_PUBLIC_DEV_URL
            : process.env.NEXT_PUBLIC_BASE_URL;

        const headerImageUrl = `${baseUrl}/zidwell-header.png`;
        const footerImageUrl = `${baseUrl}/zidwell-footer.png`;

        await transporter.sendMail({
          from: `"Zidwell" <${process.env.EMAIL_USER}>`,
          to: email,
          subject: "🎉 Congratulations & Welcome to Zidwell!",
          html: `
<!DOCTYPE html>
<html>
<body style="margin:0; padding:0; background:#f3f4f6; font-family:Arial, sans-serif;">

<table width="100%" cellpadding="0" cellspacing="0" style="padding:20px;">
  <tr>
    <td align="center">

      <table width="600" cellpadding="0" cellspacing="0"
        style="background:#ffffff; border-radius:10px; overflow:hidden;">

        <!-- Header -->
        <tr>
          <td>
            <img
              src="${headerImageUrl}"
              alt="Zidwell Header"
              style="width:100%; max-width:600px; display:block;"
            />
          </td>
        </tr>

        <!-- Content -->
        <tr>
          <td style="padding:24px; color:#333;">
            <div style="background: #F5B800; padding: 10px; text-align: center; border-radius: 8px 8px 0 0;">
              <h2 style="color: white; margin: 0;">Welcome to Zidwell 🎉</h2>
            </div>
            
            <div style="padding: 20px;">
              <h2 style="color: #333; margin-top: 0;">Hi ${first_name},</h2>
              <p style="font-size: 16px; line-height: 1.6;">🎉 <b>Congratulations!</b> Your <b>Zidwell</b> account is ready.</p>
              <p style="font-size: 16px; line-height: 1.6;">We've rewarded you with <b style="color: #F5B800;">₦20 Zidcoin</b> 🎁.</p>
              
              <div style="text-align: center; margin: 30px 0;">
                <a href="${baseUrl}/dashboard" 
                   style="background: #F5B800; color: white; padding: 14px 24px; border-radius: 8px; 
                          text-decoration: none; font-size: 16px; font-weight: bold; display: inline-block;">
                  🚀 Go to Dashboard
                </a>
              </div>
              
              <div style="text-align: center; margin: 20px 0; padding: 15px; background: #f8fafc; border-radius: 8px;">
                <p style="margin: 0; font-size: 14px; color: #64748b;">
                  <strong>Next Steps:</strong> Complete your profile to unlock all features!
                </p>
              </div>
            </div>

          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td>
            <img
              src="${footerImageUrl}"
              alt="Zidwell Footer"
              style="width:100%; max-width:600px; display:block;"
            />
          </td>
        </tr>

      </table>

      <div style="background: #f0f0f0; padding: 15px; text-align: center; font-size: 12px; color: #666; margin-top: 20px; border-radius: 8px;">
        &copy; ${new Date().getFullYear()} Zidwell. All rights reserved.
      </div>

    </td>
  </tr>
</table>

</body>
</html>
`,
        });
      } catch (mailError) {
        console.error("❌ Email error:", mailError);
      }
    })();

    return NextResponse.json(
      { success: true, user: { ...userData, ...wallet.data } },
      { status: 200 },
    );
  } catch (error: any) {
    console.error("❌ Unexpected Error:", error);
    return NextResponse.json(
      { error: "Failed to save user and create wallet" },
      { status: 500 },
    );
  }
}
