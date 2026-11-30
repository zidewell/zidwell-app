import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/admin-auth";
import { sendPendingAlerts } from "@/lib/bookkeeping-alerts";

export const dynamic = "force-dynamic";

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const READ_ROLES = [
  "super_admin",
  "finance_admin",
  "operations_admin",
  "support_admin",
];
const WRITE_ROLES = ["super_admin", "finance_admin", "operations_admin"];

function roleOf(user: any): string {
  return String(user?.admin_role || "");
}

export async function GET(req: NextRequest) {
  const admin = await requireAdmin(req);
  if (admin instanceof NextResponse) return admin;
  if (!READ_ROLES.includes(roleOf(admin))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const [exceptionsResult, recipientsResult, openCount, pendingCount] =
    await Promise.all([
      supabase
        .from("admin_bookkeeping_exceptions")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(100),
      supabase
        .from("admin_bookkeeping_recipients")
        .select("*")
        .order("created_at", { ascending: true }),
      supabase
        .from("admin_bookkeeping_exceptions")
        .select("id", { count: "exact", head: true })
        .eq("status", "open"),
      supabase
        .from("admin_bookkeeping_alert_queue")
        .select("id", { count: "exact", head: true })
        .eq("status", "pending"),
    ]);

  return NextResponse.json({
    exceptions: exceptionsResult.data ?? [],
    recipients: recipientsResult.data ?? [],
    stats: {
      open: openCount.count ?? 0,
      pendingEmails: pendingCount.count ?? 0,
      recipients: (recipientsResult.data ?? []).length,
    },
  });
}

export async function POST(req: NextRequest) {
  const admin = await requireAdmin(req);
  if (admin instanceof NextResponse) return admin;
  if (!WRITE_ROLES.includes(roleOf(admin))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const action = String(body?.action || "");

  if (action === "add_recipient") {
    const email = String(body?.email || "").trim().toLowerCase();
    if (!EMAIL_PATTERN.test(email)) {
      return NextResponse.json({ error: "Enter a valid email" }, { status: 400 });
    }

    const { error } = await supabase
      .from("admin_bookkeeping_recipients")
      .upsert(
        {
          email,
          label: String(body?.label || "").trim() || null,
          is_active: true,
        },
        { onConflict: "email", ignoreDuplicates: false },
      );

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ success: true });
  }

  if (action === "remove_recipient") {
    const id = String(body?.id || "");
    if (!id) {
      return NextResponse.json({ error: "Recipient id is required" }, { status: 400 });
    }
    const { error } = await supabase
      .from("admin_bookkeeping_recipients")
      .delete()
      .eq("id", id);
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ success: true });
  }

  if (action === "resolve") {
    const id = String(body?.id || "");
    if (!id) {
      return NextResponse.json({ error: "Exception id is required" }, { status: 400 });
    }
    const { error } = await supabase
      .from("admin_bookkeeping_exceptions")
      .update({
        status: "resolved",
        resolution_note: String(body?.note || "").trim() || null,
        resolved_at: new Date().toISOString(),
      })
      .eq("id", id);
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ success: true });
  }

  if (action === "send_alerts") {
    const result = await sendPendingAlerts();
    return NextResponse.json({ success: true, ...result });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
