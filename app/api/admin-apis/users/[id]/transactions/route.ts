// app/api/admin-apis/users/[id]/transactions/route.ts
import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";

const supabaseAdmin = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const OUTFLOW_TYPES = [
  "withdrawal",
  "transfer",
  "tansfer", // legacy typo in data
  "p2p_transfer",
  "airtime",
  "data",
  "electricity",
  "cable",
  "debit",
  "invoice_creation",
  "contract",
  "fee",
];

// ─── Pull every plausible identifier out of a transaction row ───
function collectTransactionIdentifiers(tx: any): string[] {
  const ids: string[] = [];
  const push = (v: unknown) => {
    if (v === null || v === undefined) return;
    const s = String(v).trim();
    if (s) ids.push(s);
  };

  push(tx.id);
  push(tx.reference);
  push(tx.merchant_tx_ref);
  push(tx.provider_transaction_id);
  push(tx.provider_account_id);

  // external_response may come back as jsonb (object) or text
  let ext = tx.external_response;
  if (typeof ext === "string") {
    try {
      ext = JSON.parse(ext);
    } catch {
      push(tx.external_response); // raw string fallback
      ext = null;
    }
  }

  if (ext && typeof ext === "object") {
    push(ext.merchant_tx_ref);
    push(ext.nomba_transaction_id);
    push(ext.nomba_request?.data?.id);
    push(ext.nomba_request?.data?.meta?.rrn);
    push(ext.nomba_request?.data?.meta?.api_rrn);
    push(ext.nomba_request?.data?.meta?.sessionId);
    push(ext.nomba_request?.data?.meta?.idempotentKey);
    push(ext.nomba_request?.data?.meta?.paymentVendorReference);
    push(ext.nomba_request?.data?.meta?.merchantTxRef);
    push(ext.nomba_request?.data?.meta?.sender_name);
    push(ext.nomba_request?.data?.meta?.recipientName);
    push(ext.webhook_data?.data?.transaction?.transactionId);
    push(ext.webhook_data?.data?.transaction?.sessionId);
    push(ext.webhook_data?.data?.transaction?.merchantTxRef);
    push(ext.webhook_data?.data?.transaction?.narration);
  }

  if (tx.sender && typeof tx.sender === "object") {
    push(tx.sender.name);
    push(tx.sender.accountNumber);
    push(tx.sender.account_number);
  }
  if (tx.receiver && typeof tx.receiver === "object") {
    push(tx.receiver.name);
    push(tx.receiver.accountNumber);
    push(tx.receiver.account_number);
  }

  push(tx.description);
  push(tx.narration);
  push(tx.phone_number);

  return ids;
}

function transactionMatchesSearch(tx: any, search: string): boolean {
  const needle = search.toLowerCase();
  if (!needle) return true;
  const haystack = collectTransactionIdentifiers(tx)
    .join(" \u0001 ")
    .toLowerCase();
  return haystack.includes(needle);
}

// ─── Per-user stats (computed from the full result set) ───
async function computeStats(userId: string) {
  let q = supabaseAdmin
    .from("transactions")
    .select("amount, fee, total_deduction, type, status, external_response")
    .eq("user_id", userId);

  const { data: txs, error } = await q;
  if (error) throw error;
  const rows = txs || [];

  let totalVolume = 0;
  let totalInflow = 0;
  let totalOutflow = 0;
  let appFees = 0;
  let successful = 0;
  let failed = 0;
  let pending = 0;

  for (const t of rows) {
    const amt = Number(t.amount) || 0;
    const typeLower = String(t.type ?? "").toLowerCase();
    const isOutflow = OUTFLOW_TYPES.some((o) => typeLower.includes(o));

    // App fee = metadata.app_fee (from external_response.metadata.app_fee)
    // Falls back to `fee` column so old rows still contribute.
    let appFee = Number(t.fee) || 0;
    try {
      let ext = t.external_response;
      if (typeof ext === "string") ext = JSON.parse(ext);
      const metaFee = ext?.metadata?.app_fee;
      if (metaFee !== undefined && metaFee !== null) {
        appFee = Number(metaFee) || 0;
      }
    } catch {
      // ignore
    }

    if (t.status === "success") {
      successful++;
      appFees += appFee;
      if (isOutflow) {
        const ded = Number(t.total_deduction) || 0;
        totalOutflow += ded > 0 ? ded : amt;
      } else {
        totalInflow += amt;
      }
      totalVolume += amt;
    } else if (t.status === "failed") {
      failed++;
    } else if (t.status === "pending" || t.status === "processing") {
      pending++;
    }
  }

  return {
    total: rows.length,
    successful,
    failed,
    pending,
    totalVolume,
    totalInflow,
    totalOutflow,
    appFees,
  };
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const adminUser = await requireAdmin(req);
    if (adminUser instanceof NextResponse) return adminUser;

    const { id: userId } = await params;
    const { searchParams } = new URL(req.url);
    const page = parseInt(searchParams.get("page") || "1");
    const limit = parseInt(searchParams.get("limit") || "10");
    const search = (searchParams.get("search") || "").trim();
    const status = searchParams.get("status") || "";
    const type = searchParams.get("type") || "";
    const includeStats = searchParams.get("includeStats") === "true";
    const offset = (page - 1) * limit;

    // ─── Full column set so receipt generation works on the client ───
    const COLUMNS = [
      "id",
      "user_id",
      "type",
      "amount",
      "status",
      "reference",
      "created_at",
      "description",
      "phone_number",
      "network",
      "merchant_tx_ref",
      "narration",
      "fee",
      "total_deduction",
      "external_response",
      "channel",
      "sender",
      "receiver",
      "gross_amount",
      "net_amount",
      "balance_before",
      "balance_after",
      "category",
      "provider",
    ].join(", ");

    let transactions: any[] = [];
    let total = 0;

    // ─────────────────────────────────────────────────────────
    // STRATEGY 1 — no search → native DB pagination
    // ─────────────────────────────────────────────────────────
    if (!search) {
      let query = supabaseAdmin
        .from("transactions")
        .select(COLUMNS, { count: "exact" })
        .eq("user_id", userId)
        .order("created_at", { ascending: false });

      if (status && status !== "all") query = query.eq("status", status);
      if (type && type !== "all") query = query.eq("type", type);

      const { data, error, count } = await query.range(
        offset,
        offset + limit - 1
      );

      if (error) {
        // Table missing on fresh envs — return empty rather than 500
        if (error.code === "42P01") {
          return NextResponse.json({
            transactions: [],
            data: [],
            total: 0,
            page,
            limit,
            totalPages: 0,
            pagination: {
              currentPage: 1,
              totalPages: 0,
              totalItems: 0,
              itemsPerPage: limit,
              hasNextPage: false,
              hasPrevPage: false,
            },
          });
        }
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      transactions = data ?? [];
      total = count ?? 0;
    }

    // ─────────────────────────────────────────────────────────
    // STRATEGY 2 — search → widen fetch + filter in memory
    // so we can also match IDs inside external_response /
    // merchant_tx_ref / sender / receiver, not just `reference`.
    // ─────────────────────────────────────────────────────────
    else {
      const SEARCH_WINDOW = 2000;

      let query = supabaseAdmin
        .from("transactions")
        .select(COLUMNS)
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(SEARCH_WINDOW);

      if (status && status !== "all") query = query.eq("status", status);
      if (type && type !== "all") query = query.eq("type", type);

      // Cheap DB-level prefilter so the in-memory pass is small
      query = query.or(
        [
          `reference.ilike.%${search}%`,
          `description.ilike.%${search}%`,
          `narration.ilike.%${search}%`,
          `merchant_tx_ref.ilike.%${search}%`,
          `reference.ilike.%${search}%`,
        ].join(",")
      );

      const { data, error } = await query;
      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      const filtered = (data ?? []).filter((t) =>
        transactionMatchesSearch(t, search)
      );

      total = filtered.length;
      transactions = filtered.slice(offset, offset + limit);
    }

    // ─── Stats ───
    let stats: any = undefined;
    if (includeStats) {
      try {
        stats = await computeStats(userId);
      } catch (e) {
        console.error("[user transactions] stats failed:", e);
      }
    }

    const totalPages = Math.ceil(total / limit) || 0;

    return NextResponse.json({
      // New style (used by the admin user transactions page)
      transactions,
      total,
      page,
      limit,
      totalPages,
      ...(stats ? { stats } : {}),
      // Backward compatibility with the old pagination wrapper
      pagination: {
        currentPage: page,
        totalPages,
        totalItems: total,
        itemsPerPage: limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
    });
  } catch (error: any) {
    console.error("User transactions API error:", error);
    return NextResponse.json(
      { error: error?.message ?? "Failed to fetch transactions" },
      { status: 500 }
    );
  }
}