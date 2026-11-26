import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/admin-auth";
import { createAuditLog, getClientInfo } from "@/lib/audit-log";

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export async function POST(req: NextRequest) {
  try {
    const adminUser = await requireAdmin(req);
    if (adminUser instanceof NextResponse) return adminUser;
    if (adminUser?.admin_role !== "super_admin") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const clientInfo = getClientInfo(req.headers);

    const { userId, tier, duration } = await req.json();

    if (!userId || !tier) {
      return NextResponse.json(
        { error: "Missing required fields" },
        { status: 400 }
      );
    }

    // Validate tier
    const validTiers = ["free", "starter", "sme", "enterprise", "console"];
    if (!validTiers.includes(tier)) {
      return NextResponse.json(
        { error: "Invalid tier. Must be free, starter, sme, enterprise, or console" },
        { status: 400 }
      );
    }

    // Calculate expiration date
    let expiresAt = null;
    if (tier !== 'free') {
      expiresAt = new Date();
      if (duration === 'monthly') {
        expiresAt.setMonth(expiresAt.getMonth() + 1);
      } else {
        expiresAt.setFullYear(expiresAt.getFullYear() + 1); // Default to 1 year
      }
    }

    // Update user
    const { data, error } = await supabase
      .from('users')
      .update({
        subscription_tier: tier,
        subscription_expires_at: expiresAt?.toISOString(),
        updated_at: new Date().toISOString()
      })
      .eq('id', userId)
      .select()
      .single();

    if (error) throw error;

    if (tier !== "free") {
      await supabase.from("subscriptions").insert({
        user_id: userId,
        tier,
        status: "active",
        expires_at: expiresAt?.toISOString(),
        auto_renew: true,
        payment_method: "admin_override",
      });
    }

    await createAuditLog({
      userId: adminUser.id,
      userEmail: adminUser.email,
      action: "admin_update_subscription",
      resourceType: "User",
      resourceId: userId,
      description: `Updated subscription tier to ${tier}`,
      metadata: { tier, duration: duration ?? null, expiresAt: expiresAt?.toISOString() ?? null },
      ipAddress: clientInfo.ipAddress,
      userAgent: clientInfo.userAgent,
    });

    return NextResponse.json({
      success: true,
      message: `User updated to ${tier} tier`,
      user: data,
    });

  } catch (error: any) {
    console.error("Error updating subscription:", error);
    return NextResponse.json(
      { error: error.message },
      { status: 500 }
    );
  }
}