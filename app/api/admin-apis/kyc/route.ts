import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";

const supabaseAdmin = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export const dynamic = "force-dynamic";

type KycStatus = "approved" | "rejected" | "processing" | "pending" | "not_started";

function deriveKycStatus(u: any): { status: KycStatus; nin: string | null } {
  const nin = u.nin || u.verification_id || null;
  const bvn = String(u.bvn_verification || "").toLowerCase();
  const ninV = String(u.nin_verification || "").toLowerCase();
  const ver = String(u.verification_status || "").toLowerCase();
  const level = String(u.kyc_level || "").toLowerCase();

  const approved =
    !!u.identity_verified ||
    !!u.kyc_approved_at ||
    level === "verified" ||
    level === "completed" ||
    bvn === "verified" ||
    ninV === "verified" ||
    ver === "approved" ||
    ver === "verified";

  const rejected =
    !!u.kyc_rejected_at ||
    bvn === "rejected" ||
    ninV === "rejected" ||
    ver === "rejected" ||
    ver === "failed";

  const processing =
    ["processing", "in_progress", "in-review", "in_review", "submitted"].includes(ver) ||
    ["processing", "pending", "submitted"].includes(bvn) ||
    ["processing", "pending", "submitted"].includes(ninV) ||
    (!!u.verification_reference && !approved && !rejected);

  if (approved) return { status: "approved", nin };
  if (rejected) return { status: "rejected", nin };
  if (processing) return { status: "processing", nin };
  if (nin || u.bvn_data || u.face_liveness_verified || u.face_comparison_verified) return { status: "pending", nin };
  return { status: "not_started", nin };
}

export async function GET(req: NextRequest) {
  try {
    const adminUser = await requireAdmin(req);
    if (adminUser instanceof NextResponse) return adminUser;

    const url = new URL(req.url);
    const page = Math.max(1, Number(url.searchParams.get("page") ?? 1));
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 20)));
    const statusFilter = (url.searchParams.get("status") || "all").toLowerCase();
    const search = (url.searchParams.get("search") || "").trim();
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    let q = supabaseAdmin
      .from("users")
      .select(
        "id,first_name,last_name,full_name,email,phone,created_at,updated_at,identity_verified,kyc_level,verification_status,bvn_verification,nin_verification,nin,verification_id,verification_reference,kyc_approved_at,kyc_rejected_at,kyc_rejection_reason,kyc_completed_at,face_liveness_verified,face_comparison_verified,bvn_data,is_business_registered,admin_role",
        { count: "exact" }
      )
      .is("admin_role", null)
      .order("created_at", { ascending: false });

    if (search) {
      const s = search.replace(/[%_,().]/g, " ").trim();
      if (s) {
        q = q.or(
          `email.ilike.%${s}%,full_name.ilike.%${s}%,first_name.ilike.%${s}%,last_name.ilike.%${s}%,phone.ilike.%${s}%,nin.ilike.%${s}%`
        );
      }
    }

    const { data: users, error, count } = await q.range(from, to);
    if (error) throw error;

    const ids = (users || []).map((u: any) => u.id);
    let processingTxByUser: Record<string, number> = {};
    if (ids.length) {
      const { data: txRows } = await supabaseAdmin
        .from("transactions")
        .select("user_id,status")
        .in("user_id", ids)
        .in("status", ["pending", "processing"]);
      for (const t of txRows || []) {
        if (!t.user_id) continue;
        processingTxByUser[t.user_id] = (processingTxByUser[t.user_id] || 0) + 1;
      }
    }

    let rows = (users || []).map((u: any) => {
      const { status, nin } = deriveKycStatus(u);
      return {
        id: u.id,
        user_id: u.id,
        status,
        nin,
        created_at: u.kyc_completed_at || u.kyc_approved_at || u.kyc_rejected_at || u.updated_at || u.created_at,
        submitted_at: u.updated_at || u.created_at,
        processing_transactions: processingTxByUser[u.id] || 0,
        has_processing_transactions: (processingTxByUser[u.id] || 0) > 0,
        user: {
          id: u.id,
          first_name: u.first_name,
          last_name: u.last_name,
          full_name: u.full_name || [u.first_name, u.last_name].filter(Boolean).join(" ").trim(),
          email: u.email,
          phone: u.phone,
          created_at: u.created_at,
        },
        verification_status: u.verification_status,
        kyc_level: u.kyc_level,
        bvn_verification: u.bvn_verification,
        nin_verification: u.nin_verification,
        identity_verified: u.identity_verified,
        kyc_rejection_reason: u.kyc_rejection_reason,
      };
    });

    // Stats across all users (lightweight count queries)
    const base = () => supabaseAdmin.from("users").select("id", { count: "exact", head: true }).is("admin_role", null);
    const [totalUsersRes, approvedRes, rejectedRes, processingRes] = await Promise.all([
      base(),
      base().or("identity_verified.eq.true,kyc_approved_at.not.is.null,verification_status.eq.verified,verification_status.eq.approved,bvn_verification.eq.verified,nin_verification.eq.verified"),
      base().or("kyc_rejected_at.not.is.null,verification_status.eq.rejected,verification_status.eq.failed,bvn_verification.eq.rejected,nin_verification.eq.rejected"),
      base().or("verification_status.eq.processing,verification_status.eq.in_progress,verification_status.eq.submitted,bvn_verification.eq.processing,bvn_verification.eq.pending,nin_verification.eq.processing,nin_verification.eq.pending"),
    ]);
    const statsTotal = totalUsersRes.count || 0;
    const approved = approvedRes.count || 0;
    const rejected = rejectedRes.count || 0;
    const processing = processingRes.count || 0;
    const notStartedOrPending = Math.max(0, statsTotal - approved - rejected - processing);

    if (statusFilter !== "all") {
      rows = rows.filter((r) => r.status === statusFilter);
    }

    return NextResponse.json({
      kyc: rows,
      data: rows,
      applications: rows,
      total: statusFilter === "all" ? (count || 0) : rows.length,
      page,
      perPage: limit,
      totalPages: Math.max(1, Math.ceil((statusFilter === "all" ? (count || 0) : rows.length) / limit)),
      stats: {
        total: statsTotal,
        approved,
        rejected,
        processing,
        pending: notStartedOrPending,
        not_started: notStartedOrPending,
      },
    });
  } catch (err: any) {
    console.error("GET /api/admin-apis/kyc error:", err.message);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

// PATCH: Update KYC status (supports user id as id/kycId)
export async function PATCH(req: NextRequest) {
  try {
    const adminUser = await requireAdmin(req);
    if (adminUser instanceof NextResponse) return adminUser;

    const body = await req.json();
    const id = body.id || body.kycId || body.userId;
    const status = String(body.status || "").toLowerCase();
    const adminNotes = body.adminNotes || body.reason || null;

    if (!id || !status) {
      return NextResponse.json({ error: "id and status are required" }, { status: 400 });
    }
    if (!["approved", "rejected", "processing", "pending"].includes(status)) {
      return NextResponse.json({ error: "Invalid status" }, { status: 400 });
    }

    const patch: any = { updated_at: new Date().toISOString() };
    if (status === "approved") {
      patch.identity_verified = true;
      patch.kyc_level = "verified";
      patch.verification_status = "verified";
      patch.bvn_verification = "verified";
      patch.nin_verification = "verified";
      patch.kyc_approved_at = new Date().toISOString();
      patch.kyc_approved_by = adminUser?.email || adminUser?.id || "admin";
      patch.kyc_rejected_at = null;
      patch.kyc_rejection_reason = null;
    } else if (status === "rejected") {
      patch.identity_verified = false;
      patch.verification_status = "rejected";
      patch.bvn_verification = "rejected";
      patch.nin_verification = "rejected";
      patch.kyc_rejected_at = new Date().toISOString();
      patch.kyc_rejected_by = adminUser?.email || adminUser?.id || "admin";
      patch.kyc_rejection_reason = adminNotes;
    } else if (status === "processing") {
      patch.verification_status = "processing";
      patch.bvn_verification = "processing";
      patch.nin_verification = "processing";
    } else if (status === "pending") {
      patch.verification_status = "pending";
      patch.identity_verified = false;
    }

    const { data, error } = await supabaseAdmin.from("users").update(patch).eq("id", id).select("id,email,identity_verified,verification_status,kyc_level").single();
    if (error) throw error;

    return NextResponse.json({ message: "KYC status updated successfully", application: data, user: data });
  } catch (err: any) {
    console.error("PATCH /api/admin-apis/kyc error:", err.message);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
