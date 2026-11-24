// app/api/admin-apis/transactions/route.ts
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
  "tansfer",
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

const CACHE_TTL = 2 * 60 * 1000;
const cache = new Map<string, { data: any; timestamp: number }>();

function isCacheValid(t: number) {
  return Date.now() - t < CACHE_TTL;
}

function getRangeDates(range: string | null) {
  if (!range || range === "total") return null;
  const now = new Date();
  const start = new Date(now);
  let end = new Date(now);
  switch (range) {
    case "today":
      start.setHours(0, 0, 0, 0);
      end.setHours(23, 59, 59, 999);
      break;
    case "week":
      start.setDate(now.getDate() - 7);
      break;
    case "month":
      start.setDate(1);
      start.setHours(0, 0, 0, 0);
      end = new Date(start);
      end.setMonth(start.getMonth() + 1);
      end.setDate(0);
      end.setHours(23, 59, 59, 999);
      break;
    case "year":
      start.setMonth(0, 1);
      start.setHours(0, 0, 0, 0);
      end = new Date(start);
      end.setFullYear(start.getFullYear() + 1);
      end.setDate(0);
      end.setHours(23, 59, 59, 999);
      break;
    default:
      return null;
  }
  return { start: start.toISOString(), end: end.toISOString() };
}

// ─── Pull every plausible identifier out of a transaction row ───
// Used both for the DB-level fallback and for in-memory matching.
function collectTransactionIdentifiers(tx: any): string[] {
  const ids: string[] = [];

  const push = (v: unknown) => {
    if (v === null || v === undefined) return;
    const s = String(v).trim();
    if (s) ids.push(s);
  };

  // Top-level columns
  push(tx.id);
  push(tx.reference);
  push(tx.merchant_tx_ref);
  push(tx.provider_transaction_id);
  push(tx.provider_account_id);

  // external_response may be a string (from CSV import) OR already an object
  let ext = tx.external_response;
  if (typeof ext === "string") {
    try {
      ext = JSON.parse(ext);
    } catch {
      // Not JSON — ignore, but also search the raw string later
      push(tx.external_response);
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

  // Sender/receiver JSON columns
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

  // Extra free-text columns
  push(tx.description);
  push(tx.narration);
  push(tx.phone_number);

  return ids;
}

// Case-insensitive "row contains search term anywhere in known id fields"
function transactionMatchesSearch(tx: any, search: string): boolean {
  const needle = search.toLowerCase();
  if (!needle) return true;
  const haystack = collectTransactionIdentifiers(tx).join(" \u0001 ").toLowerCase();
  return haystack.includes(needle);
}

// ─── Compute stats from the full result set (unchanged) ───
async function computeStats(
  range: string,
  userId?: string,
  search?: string,
  status?: string,
  type?: string
) {
  const rangeDates = getRangeDates(range);

  let q = supabaseAdmin
    .from("transactions")
    .select("amount, fee, total_deduction, type, status, external_response, reference, merchant_tx_ref, description, narration, id");

  if (rangeDates) {
    q = q.gte("created_at", rangeDates.start).lte("created_at", rangeDates.end);
  }
  if (userId) q = q.eq("user_id", userId);
  if (status && status !== "all") q = q.eq("status", status);
  if (type && type !== "all") q = q.eq("type", type);

  // Only push simple ilike filters to Postgres; complex matching is done below
  if (search) {
    q = q.or(
      [
        `reference.ilike.%${search}%`,
        `description.ilike.%${search}%`,
        `narration.ilike.%${search}%`,
        `merchant_tx_ref.ilike.%${search}%`,
      ].join(",")
    );
  }

  const { data: txs, error } = await q;
  if (error) throw error;
  let rows = txs || [];

  // Extra in-memory pass so external_response fields are also matched.
  if (search) {
    rows = rows.filter((t) => transactionMatchesSearch(t, search));
  }

  let totalVolume = 0;
  let totalInflow = 0;
  let totalOutflow = 0;
  let totalFee = 0;
  let successful = 0;
  let failed = 0;
  let pending = 0;

  for (const t of rows) {
    const amt = Number(t.amount) || 0;
    const fee = Number(t.fee) || 0;
    const ded = Number(t.total_deduction) || 0;
    const typeLower = String(t.type ?? "").toLowerCase();
    const isOutflow = OUTFLOW_TYPES.some((o) => typeLower.includes(o));

    if (t.status === "success") {
      successful++;
      totalFee += fee;
      if (isOutflow) {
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
    totalFee,
    averageFee: successful > 0 ? totalFee / successful : 0,
    totalAmount: totalInflow,
    netFlow: totalInflow - totalOutflow,
  };
}

export async function GET(req: NextRequest) {
  try {
    const adminUser = await requireAdmin(req);
    if (adminUser instanceof NextResponse) return adminUser;

    const allowedRoles = [
      "super_admin",
      "operations_admin",
      "finance_admin",
      "legal_admin",
    ];
    if (!allowedRoles.includes(adminUser?.admin_role)) {
      return NextResponse.json(
        { error: "Insufficient permissions" },
        { status: 403 }
      );
    }

    const url = new URL(req.url);
    const page = Number(url.searchParams.get("page") ?? 1);
    const limit = Number(url.searchParams.get("limit") ?? 20);
    const range = url.searchParams.get("range") ?? "total";
    const search = (url.searchParams.get("search") ?? "").trim();
    const type = url.searchParams.get("type") ?? "";
    const status = url.searchParams.get("status") ?? "";
    const userId = url.searchParams.get("userId") ?? "";
    const includeStats = url.searchParams.get("includeStats") === "true";
    const nocache = url.searchParams.get("nocache") === "true";

    const cacheKey = `tx:${page}:${limit}:${range}:${search}:${type}:${status}:${userId}:${includeStats}`;

    if (nocache) cache.delete(cacheKey);
    const cached = cache.get(cacheKey);
    if (cached && isCacheValid(cached.timestamp)) {
      return NextResponse.json(cached.data);
    }

    // ─── Two strategies ──────────────────────────────────────
    // 1. No search → normal DB pagination (fast, exact counts)
    // 2. With search → widen the DB fetch, filter in memory so we
    //    can also match IDs buried inside jsonb (external_response),
    //    then paginate the filtered set manually.
    // ─────────────────────────────────────────────────────────

    let transactions: any[] = [];
    let total = 0;

    if (!search) {
      const from = (page - 1) * limit;
      const to = from + limit - 1;

      let q = supabaseAdmin
        .from("transactions")
        .select("*", { count: "exact" })
        .order("created_at", { ascending: false });

      if (userId) q = q.eq("user_id", userId);
      if (type && type !== "all") q = q.eq("type", type);
      if (status && status !== "all") q = q.eq("status", status);

      const rangeDates = getRangeDates(range);
      if (rangeDates) {
        q = q
          .gte("created_at", rangeDates.start)
          .lte("created_at", rangeDates.end);
      }

      const { data, error, count } = await q.range(from, to);
      if (error) throw error;

      transactions = data ?? [];
      total = count ?? 0;
    } else {
      // Widen the fetch so in-memory filtering still finds matches
      // deep inside jsonb. For admin tooling the window is bounded;
      // raise SEARCH_WINDOW if you truly need to search years of data.
      const SEARCH_WINDOW = 2000;
      let q = supabaseAdmin
        .from("transactions")
        .select("*", { count: "exact" })
        .order("created_at", { ascending: false })
        .limit(SEARCH_WINDOW);

      if (userId) q = q.eq("user_id", userId);
      if (type && type !== "all") q = q.eq("type", type);
      if (status && status !== "all") q = q.eq("status", status);

      const rangeDates = getRangeDates(range);
      if (rangeDates) {
        q = q
          .gte("created_at", rangeDates.start)
          .lte("created_at", rangeDates.end);
      }

      // DB-level prefilter — cheap and narrows the in-memory pass
      q = q.or(
        [
          `reference.ilike.%${search}%`,
          `description.ilike.%${search}%`,
          `narration.ilike.%${search}%`,
          `merchant_tx_ref.ilike.%${search}%`,
        ].join(",")
      );

      const { data, error } = await q;
      if (error) throw error;

      // In-memory filter — now covers external_response, sender, receiver, etc.
      const filtered = (data ?? []).filter((t) =>
        transactionMatchesSearch(t, search)
      );

      total = filtered.length;
      const from = (page - 1) * limit;
      transactions = filtered.slice(from, from + limit);
    }

    const stats = includeStats
      ? await computeStats(range, userId || undefined, search, status, type)
      : undefined;

    const responseData = {
      transactions,
      data: transactions,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      ...(stats ? { stats } : {}),
    };

    cache.set(cacheKey, { data: responseData, timestamp: Date.now() });
    if (cache.size > 100) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }

    return NextResponse.json(responseData);
  } catch (err: any) {
    console.error("Transactions API error:", err);
    return NextResponse.json(
      { error: err.message ?? "Failed to fetch transactions" },
      { status: 500 }
    );
  }
}