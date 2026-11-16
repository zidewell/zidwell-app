// app/api/register/route.ts
// Fixes vs. the old file:
//  - REMOVED the signup wallet bypass (BVN + PIN at signup marked "verified" with no face check)
//  - role-privilege check now happens BEFORE any database write (was a privilege escalation)
//  - phone normalisation (+234... from the Onboarding form used to fail the 10-11 digit regex)
//  - business row is created for every business signup (CAC step used to hit BUSINESS_NOT_FOUND)
//  - verification email is awaited (un-awaited work is killed on serverless)
//  - shared user-row builder instead of two 100-line copies that could drift apart
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import crypto from "crypto";
import { transporter } from "@/lib/node-mailer";
import { requireAdmin } from "@/lib/admin-auth";
import { createAuditLog, getClientInfo } from "@/lib/audit-log";
import { emailShell, ui, esc } from "@/lib/email/ui";
import { normalizePhone } from "@/lib/kyc/phone";

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ALLOWED_ADMIN_ROLES = [
  "user",
  "super_admin",
  "operations_admin",
  "finance_admin",
  "support_admin",
  "legal_admin",
  "blog_admin",
];
const VALID_ACCOUNT_TIERS = ["tier_1", "tier_2", "tier_3"] as const;
type AccountTier = (typeof VALID_ACCOUNT_TIERS)[number];

const baseUrl = () =>
  process.env.NODE_ENV === "development"
    ? process.env.NEXT_PUBLIC_DEV_URL
    : process.env.NEXT_PUBLIC_BASE_URL;

const generateVerificationToken = () => crypto.randomBytes(32).toString("hex");
const generateTemporaryPassword = () =>
  crypto.randomBytes(15).toString("base64").slice(0, 20) + "Aa1!";

function makeReferralCode(fullName: string) {
  const namePart = fullName.split(" ")[0].toLowerCase().replace(/[^a-z0-9]/g, "");
  return `${namePart}-${Date.now().toString(36)}${crypto.randomBytes(2).toString("hex")}`;
}

// ─────────────────────────────────────────────────────────────
// Is this user truly verified? (public.users flag OR auth confirmation)
// ─────────────────────────────────────────────────────────────
async function isUserTrulyVerified(
  userId: string,
  dbEmailVerified: boolean | null | undefined,
): Promise<{ verified: boolean }> {
  if (dbEmailVerified === true) return { verified: true };
  try {
    const { data: authLookup } = await supabase.auth.admin.getUserById(userId);
    if (authLookup?.user?.email_confirmed_at) {
      await supabase
        .from("users")
        .update({
          email_verified: true,
          email_verification_token: null,
          email_verification_token_expires: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", userId); // self-heal the DB flag
      return { verified: true };
    }
  } catch (e: any) {
    console.warn(`[register] auth lookup failed for ${userId}:`, e?.message);
  }
  return { verified: false };
}

// ─────────────────────────────────────────────────────────────
// Shared users-row defaults (columns not listed use DB defaults/null)
// ─────────────────────────────────────────────────────────────
function baseUserRow(p: {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  token: string;
  tokenExpires: Date;
}) {
  const now = new Date().toISOString();
  return {
    id: p.id,
    full_name: p.fullName,
    email: p.email.toLowerCase(),
    phone: p.phone,
    transaction_pin: null,
    pin_set: false,
    wallet_balance: 0,
    zidcoin_balance: 20,
    referral_code: makeReferralCode(p.fullName),
    referred_by: null,
    bvn_verification: "not_submitted",
    nin_verification: "not_submitted",
    created_at: now,
    updated_at: now,
    admin_role: null as string | null,
    is_blocked: false,
    subscription_tier: "free",
    notification_preferences: { sms: false, push: true, email: true, in_app: true },
    total_invoices_created: 0,
    invoices_used_monthly: 0,
    receipts_used_monthly: 0,
    contracts_used_monthly: 0,
    invoices_used_lifetime: 0,
    receipts_used_lifetime: 0,
    contracts_used_lifetime: 0,
    invoice_lifetime_limit: 10,
    receipt_lifetime_limit: 10,
    contract_lifetime_limit: 1,
    last_usage_reset: now.split("T")[0],
    email_verified: false,
    email_verification_token: p.token,
    email_verification_token_expires: p.tokenExpires.toISOString(),
    verification_completed: false,
    verification_step: 0,
    identity_verified: false,
    kyc_level: "unverified",
    verification_status: "pending",
    is_flagged: false,
    wallet_frozen: false,
    daily_transaction_limit: 0,
    monthly_transaction_limit: 0,
    onboarding_step: 0,
    onboarding_completed: false,
    bank78_verified: false,
    primary_provider: "nomba",
    wallet_provider: "nomba",
    face_liveness_verified: false,
    face_comparison_verified: false,
    has_business_account_pro: false,
    account_tier: "tier_3" as AccountTier,
    custom_outflow_percent: null as number | null,
    custom_outflow_min: null as number | null,
    custom_fee_note: null as string | null,
  };
}

async function startTaxTrial(userId: string) {
  const starts = new Date();
  const ends = new Date();
  ends.setDate(ends.getDate() + 30);
  const { error } = await supabase.from("user_trials").insert({
    user_id: userId,
    feature_key: "tax_calculator_access",
    starts_at: starts.toISOString(),
    ends_at: ends.toISOString(),
    status: "active",
    created_at: starts.toISOString(),
    updated_at: starts.toISOString(),
  });
  if (error) console.error("Trial creation failed:", error.message);
  return { starts, ends };
}

const verifyLinkHtml = (link: string) => `
  ${ui.cta("Verify email address", link)}
  ${ui.muted("This link expires in 24 hours.")}
  ${ui.divider()}
  ${ui.h3("Trouble with the button?")}
  <p style="margin:0 0 14px 0; font-family:Arial,Helvetica,sans-serif; font-size:13px; color:#666663; word-break:break-all;">
    <a href="${esc(link)}" style="color:#2563EB;">${esc(link)}</a>
  </p>`;

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    if (body.isAdminCreation === true) return await handleAdminCreation(req, body);
    return await handlePublicSignup(body);
  } catch (error: any) {
    console.error("Unexpected register error:", error);
    return NextResponse.json({ error: "Failed to register user" }, { status: 500 });
  }
}

// ═════════════════════════════════════════════════════════════
// ADMIN CREATION
// ═════════════════════════════════════════════════════════════
async function handleAdminCreation(req: NextRequest, body: any) {
  const adminUser = await requireAdmin(req);
  if (adminUser instanceof NextResponse) return adminUser;

  if (!["super_admin", "operations_admin"].includes(adminUser?.admin_role)) {
    return NextResponse.json({ error: "Insufficient permissions to create users" }, { status: 403 });
  }
  const clientInfo = getClientInfo(req.headers);

  const {
    fullName,
    email,
    phone,
    role = "user",
    businessName,
    sendWelcomeEmail = true,
    accountTier = "tier_3",
    customOutflowPercent,
    customOutflowMin,
    customFeeNote,
  } = body;

  if (!fullName || !email || !phone) {
    return NextResponse.json({ error: "Full name, email, and phone are required" }, { status: 400 });
  }
  if (!EMAIL_RE.test(email)) {
    return NextResponse.json({ error: "Invalid email format" }, { status: 400 });
  }
  const normalizedPhone = normalizePhone(phone);
  if (!normalizedPhone) {
    return NextResponse.json({ error: "Enter a valid phone number" }, { status: 400 });
  }

  const requestedRole = String(role || "user").toLowerCase().trim();
  if (!ALLOWED_ADMIN_ROLES.includes(requestedRole)) {
    return NextResponse.json(
      { error: `Invalid role "${role}". Allowed: ${ALLOWED_ADMIN_ROLES.join(", ")}` },
      { status: 400 },
    );
  }
  // FIX: privilege check BEFORE anything is written
  if (requestedRole === "super_admin" && adminUser.admin_role !== "super_admin") {
    return NextResponse.json(
      { error: "Only super admins can create other super admins" },
      { status: 403 },
    );
  }

  const requestedTier = String(accountTier || "tier_3").toLowerCase().trim();
  if (!VALID_ACCOUNT_TIERS.includes(requestedTier as AccountTier)) {
    return NextResponse.json(
      { error: `Invalid account_tier "${accountTier}". Allowed: ${VALID_ACCOUNT_TIERS.join(", ")}` },
      { status: 400 },
    );
  }
  const finalTier = requestedTier as AccountTier;

  const hasPct = customOutflowPercent != null && customOutflowPercent !== "";
  const hasMin = customOutflowMin != null && customOutflowMin !== "";
  let parsedPct: number | null = null;
  let parsedMin: number | null = null;
  if (hasPct) {
    const pct = Number(customOutflowPercent);
    if (isNaN(pct) || pct < 0 || pct > 1) {
      return NextResponse.json(
        { error: "customOutflowPercent must be between 0 and 1 (e.g. 0.001 = 0.1%)" },
        { status: 400 },
      );
    }
    parsedPct = pct;
  }
  if (hasMin) {
    const min = Number(customOutflowMin);
    if (isNaN(min) || min < 0) {
      return NextResponse.json(
        { error: "customOutflowMin must be a non-negative number (kobo)" },
        { status: 400 },
      );
    }
    parsedMin = min;
  }

  // ── Existing user ──
  const { data: existingUser } = await supabase
    .from("users")
    .select("id, email, full_name, email_verified, admin_role, account_tier")
    .eq("email", email.toLowerCase())
    .maybeSingle();

  if (existingUser) {
    const { verified } = await isUserTrulyVerified(existingUser.id, existingUser.email_verified);

    if (!verified && requestedRole !== "user" && !existingUser.admin_role) {
      const { error: upgradeError } = await supabase
        .from("users")
        .update({ admin_role: requestedRole, updated_at: new Date().toISOString() })
        .eq("id", existingUser.id);
      if (upgradeError) {
        return NextResponse.json(
          { error: `Failed to upgrade user: ${upgradeError.message}` },
          { status: 500 },
        );
      }
      await createAuditLog({
        userId: adminUser.id,
        userEmail: adminUser.email,
        action: "upgrade_user_via_admin_add",
        resourceType: "User",
        resourceId: existingUser.id,
        description: `Upgraded ${existingUser.email} to ${requestedRole}`,
        metadata: {
          targetEmail: existingUser.email,
          previousRole: existingUser.admin_role,
          newRole: requestedRole,
          performedBy: adminUser.email,
        },
        ipAddress: clientInfo.ipAddress,
        userAgent: clientInfo.userAgent,
      });
      return NextResponse.json({
        success: true,
        action: "upgraded",
        message: `${existingUser.email} has been upgraded to ${requestedRole}`,
        user: {
          id: existingUser.id,
          email: existingUser.email,
          full_name: existingUser.full_name,
          admin_role: requestedRole,
          account_tier: existingUser.account_tier,
        },
        welcomeEmailSent: false,
      });
    }

    if (verified) {
      return NextResponse.json(
        {
          error:
            "A verified account with this email already exists. Use the Edit action on the Users table to modify it.",
          code: "email_already_registered",
          existingUserId: existingUser.id,
          hint: existingUser.admin_role
            ? "This user already has an admin role"
            : "Use the Edit action on the users table to modify this user",
        },
        { status: 409 },
      );
    }
    return NextResponse.json(
      {
        error:
          "An unverified account with this email already exists. Use 'Send verification email' on the existing user instead of creating a new one.",
        code: "email_exists_unverified",
        existingUserId: existingUser.id,
        hint: "Open the existing user and click 'Send verification'",
      },
      { status: 409 },
    );
  }

  // ── New user ──
  const temporaryPassword = generateTemporaryPassword();
  const token = generateVerificationToken();
  const tokenExpires = new Date(Date.now() + 24 * 60 * 60 * 1000);

  const { data: authData, error: authError } = await supabase.auth.admin.createUser({
    email: email.toLowerCase(),
    password: temporaryPassword,
    email_confirm: false,
    user_metadata: {
      full_name: fullName,
      phone: normalizedPhone,
      created_by_admin: true,
      created_by: adminUser.email,
      account_tier: finalTier,
    },
  });
  if (authError || !authData.user) {
    console.error("Auth creation error:", authError);
    return NextResponse.json(
      { error: authError?.message || "Failed to create auth user" },
      { status: 500 },
    );
  }
  const userId = authData.user.id;

  const row = {
    ...baseUserRow({ id: userId, fullName, email, phone: normalizedPhone, token, tokenExpires }),
    admin_role: requestedRole === "user" ? null : requestedRole,
    referral_source: "admin_created",
    account_tier: finalTier,
    custom_outflow_percent: parsedPct,
    custom_outflow_min: parsedMin,
    custom_fee_note: customFeeNote ?? null,
  };
  const { error: userError } = await supabase.from("users").insert(row as any);
  if (userError) {
    console.error("User insert error:", userError);
    await supabase.auth.admin.deleteUser(userId);
    return NextResponse.json(
      { error: "Failed to create user profile: " + userError.message },
      { status: 500 },
    );
  }

  if (businessName && businessName.trim()) {
    const { error } = await supabase.from("businesses").insert({
      user_id: userId,
      business_name: businessName.trim(),
      signup_business_name: businessName.trim(),
    });
    if (error) console.error("Business insert error:", error.message);
  }

  const { starts, ends } = await startTaxTrial(userId);

  let welcomeEmailSent = false;
  if (sendWelcomeEmail) {
    const link = `${baseUrl()}/auth/verify?token=${token}&email=${encodeURIComponent(email)}`;
    const roleDisplay =
      requestedRole === "user"
        ? "Standard User"
        : requestedRole.charAt(0).toUpperCase() + requestedRole.slice(1).replace("_", " ");
    const tierDisplay =
      finalTier === "tier_1"
        ? "Tier 1 (1.0% / ₦2,000 cap)"
        : finalTier === "tier_2"
          ? "Tier 2 (0.8% / ₦1,500 cap)"
          : "Tier 3 (0.5% / ₦1,000 cap)";
    try {
      await transporter.sendMail({
        from: `"Zidwell" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: "Welcome to Zidwell — Your account is ready",
        html: emailShell({
          title: "Welcome to Zidwell",
          preheader: "Your admin-created account is ready. Verify your email to get started.",
          content: `
            ${ui.h1("Welcome to Zidwell")}
            ${ui.p(`Hi ${esc(fullName)},`)}
            ${ui.p("An administrator has created a Zidwell account for you. Here are your login details:")}
            ${ui.kvCard([
              { label: "Email", value: esc(email) },
              { label: "Temporary password", value: esc(temporaryPassword) },
              { label: "Role", value: esc(roleDisplay) },
              { label: "Account tier", value: esc(tierDisplay) },
              { label: "Business name", value: esc(businessName || "—") },
            ])}
            ${ui.p("Please verify your email address to activate your account:")}
            ${verifyLinkHtml(link)}
            ${ui.p("<strong>Important:</strong> Log in with the temporary password above, then immediately set a strong password and transaction PIN in Settings.")}
            ${ui.signature()}
          `,
        }),
      });
      welcomeEmailSent = true;
    } catch (mailError) {
      console.error("Welcome email error:", mailError);
    }
  }

  await createAuditLog({
    userId: adminUser.id,
    userEmail: adminUser.email,
    action: "create_user_via_admin_add",
    resourceType: "User",
    resourceId: userId,
    description: `Created user ${email} as ${requestedRole} (${finalTier})`,
    metadata: {
      targetUserId: userId,
      targetEmail: email,
      targetRole: requestedRole,
      targetPhone: normalizedPhone,
      targetAccountTier: finalTier,
      customOutflowPercent: parsedPct,
      customOutflowMin: parsedMin,
      customFeeNote,
      businessName,
      performedBy: adminUser.email,
    },
    ipAddress: clientInfo.ipAddress,
    userAgent: clientInfo.userAgent,
  });

  return NextResponse.json(
    {
      success: true,
      action: "created",
      message: welcomeEmailSent
        ? "User created successfully. Welcome email sent with temporary password."
        : "User created, but the welcome email could not be sent.",
      user: {
        id: userId,
        email: email.toLowerCase(),
        full_name: fullName,
        phone: normalizedPhone,
        admin_role: row.admin_role,
        email_verified: false,
        business_name: businessName || null,
        account_tier: finalTier,
        custom_outflow_percent: parsedPct,
        custom_outflow_min: parsedMin,
      },
      trial: {
        tax_calculator_access: {
          starts_at: starts.toISOString(),
          ends_at: ends.toISOString(),
          duration_days: 30,
        },
      },
      welcomeEmailSent,
    },
    { status: 201 },
  );
}

// ═════════════════════════════════════════════════════════════
// PUBLIC SIGNUP  (identity is verified later, in /api/verify/*)
// ═════════════════════════════════════════════════════════════
async function handlePublicSignup(body: any) {
  const {
    fullName,
    email,
    phone,
    password,
    businessName,
    region,
    purpose,
    heardFrom,
    attractions,
    businessType,
    teamSize,
    isBusinessRegistered,
  } = body;

  if (!fullName || !email || !phone || !password) {
    return NextResponse.json(
      { error: "Full name, email, phone, and password are required" },
      { status: 400 },
    );
  }
  if (!EMAIL_RE.test(email)) {
    return NextResponse.json({ error: "Invalid email format" }, { status: 400 });
  }
  const normalizedPhone = normalizePhone(phone);
  if (!normalizedPhone) {
    return NextResponse.json({ error: "Enter a valid phone number" }, { status: 400 });
  }
  if (typeof password !== "string" || password.length < 8) {
    return NextResponse.json({ error: "Password must be at least 8 characters" }, { status: 400 });
  }

  const { data: existingUser } = await supabase
    .from("users")
    .select("id, email_verified")
    .eq("email", email.toLowerCase())
    .maybeSingle();

  if (existingUser) {
    const { verified } = await isUserTrulyVerified(existingUser.id, existingUser.email_verified);
    if (verified) {
      return NextResponse.json(
        {
          error: "An account with this email already exists. If you can't log in, use 'Forgot password'.",
          code: "email_already_registered",
        },
        { status: 409 },
      );
    }
    return NextResponse.json(
      {
        error:
          "An unverified account with this email already exists. Please check your email for the verification link or request a new one.",
        code: "email_exists_unverified",
        existingUserId: existingUser.id,
        hint: "Check your email for the verification link or request a new one.",
      },
      { status: 409 },
    );
  }

  const token = generateVerificationToken();
  const tokenExpires = new Date(Date.now() + 24 * 60 * 60 * 1000);

  const { data: authData, error: authError } = await supabase.auth.admin.createUser({
    email: email.toLowerCase(),
    password,
    email_confirm: false,
    user_metadata: { full_name: fullName, phone: normalizedPhone },
  });

  if (authError || !authData.user) {
    console.error("Auth creation error:", authError);
    const msg = String(authError?.message ?? "").toLowerCase();
    if (msg.includes("already") || msg.includes("registered")) {
      return NextResponse.json(
        {
          error: "An account with this email already exists. If you can't log in, use 'Forgot password'.",
          code: "email_already_registered",
        },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { error: authError?.message || "Failed to create user" },
      { status: 500 },
    );
  }
  const userId = authData.user.id;

  const row = {
    ...baseUserRow({ id: userId, fullName, email, phone: normalizedPhone, token, tokenExpires }),
    region: region || null,
    purpose: purpose || null,
    heard_from: heardFrom || null,
    attractions: Array.isArray(attractions) ? attractions : null,
    is_business_registered: isBusinessRegistered === true,
    referral_source: null as string | null,
  };
  const { error: userError } = await supabase.from("users").insert(row as any);
  if (userError) {
    console.error("User insert error:", userError);
    await supabase.auth.admin.deleteUser(userId);
    return NextResponse.json(
      { error: "Failed to create user profile: " + userError.message },
      { status: 500 },
    );
  }

  // Every business signup gets a row (name is optional in the form)
  if (purpose === "business" || (businessName && businessName.trim())) {
    const { error } = await supabase.from("businesses").insert({
      user_id: userId,
      business_name: businessName?.trim() || "Unnamed business",
      signup_business_name: businessName?.trim() || null,
      business_type: businessType || null,
      team_size: teamSize || null,
      is_registered: isBusinessRegistered === true,
      verification_status: "pending",
      business_kyc_completed: false,
    });
    if (error) console.error("Business insert error:", error.message);
  }

  const { starts, ends } = await startTaxTrial(userId);

  // AWAITED: un-awaited promises are killed when a serverless function returns
  let emailSent = false;
  try {
    const link = `${baseUrl()}/auth/verify?token=${token}&email=${encodeURIComponent(email)}`;
    await transporter.sendMail({
      from: `"Zidwell" <${process.env.EMAIL_USER}>`,
      to: email,
      subject: "Verify your Zidwell account",
      html: emailShell({
        title: "Verify your Zidwell account",
        preheader: "One click to activate your Zidwell account.",
        content: `
          ${ui.h1("Verify your email address")}
          ${ui.p(`Hi ${esc(fullName)},`)}
          ${ui.p("Thanks for creating your Zidwell account. Verify your email to access your dashboard.")}
          ${verifyLinkHtml(link)}
          ${ui.signature()}
        `,
      }),
    });
    emailSent = true;
  } catch (mailError) {
    console.error("Verification email error:", mailError);
  }

  return NextResponse.json(
    {
      success: true,
      message: "Registration successful. Please verify your email.",
      requiresVerification: true,
      emailSent, // false => UI should offer "Resend verification"
      user: {
        id: userId,
        email: email.toLowerCase(),
        full_name: fullName,
        phone: normalizedPhone,
        business_name: businessName || null,
        account_tier: "tier_3",
      },
      trial: {
        tax_calculator_access: {
          starts_at: starts.toISOString(),
          ends_at: ends.toISOString(),
          duration_days: 30,
        },
      },
    },
    { status: 201 },
  );
}