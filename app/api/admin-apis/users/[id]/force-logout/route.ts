// app/api/admin-apis/users/[id]/force-logout/route.ts
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/admin-auth";
import { createAuditLog, getClientInfo } from "@/lib/audit-log";

const supabaseAdmin = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const adminUser = await requireAdmin(req);
    if (adminUser instanceof NextResponse) return adminUser;
    const allowed = ["super_admin", "operations_admin", "support_admin"];
    if (!allowed.includes(adminUser?.admin_role)) return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
    const clientInfo = getClientInfo(req.headers);


    if (!id) {
      return NextResponse.json({ error: "User ID is required" }, { status: 400 });
    }

    // Verify user exists
    const { data: user, error: userError } = await supabaseAdmin
      .from("users")
      .select("id, email")
      .eq("id", id)
      .single();

    if (userError || !user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    const now = new Date().toISOString();
    const { error: updateError } = await supabaseAdmin.from("users").update({ last_logout: now, current_session_id: null, current_session_expires_at: null }).eq("id", id);
    if (updateError) { console.error("Error updating last_logout:", updateError); return NextResponse.json({ error: "Failed to force logout" }, { status: 500 }); }
    try { await supabaseAdmin.auth.admin.signOut(id, "global"); } catch (e) { console.error("Auth session invalidation error:", e); }
    await createAuditLog({ userId: adminUser.id, userEmail: adminUser.email, action: "force_logout_user", resourceType: "User", resourceId: id, description: `Forced logout for ${user.email}`, metadata: { targetEmail: user.email }, ipAddress: clientInfo.ipAddress, userAgent: clientInfo.userAgent });
    return NextResponse.json({ success: true, message: `User ${user.email} has been logged out from all sessions.` });
  } catch (error) {
    console.error("Force logout API error:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}