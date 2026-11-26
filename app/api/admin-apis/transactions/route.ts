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

export const dynamic = "force-dynamic";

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
function applyTransactionFilters(q, opts) {
  let query = q;
  const rangeDates = getRangeDates(opts.range ?? null);
  if (rangeDates) query = query.gte("created_at", rangeDates.start).lte("created_at", rangeDates.end);
  if (opts.userId) query = query.eq("user_id", opts.userId);
  if (opts.status && opts.status !== "all") query = query.eq("status", opts.status);
  if (opts.type && opts.type !== "all") query = query.eq("type", opts.type);
  if (opts.search) {
    const s = opts.search.replace(/[%_,().]/g, " ").trim();
    if (s) {
      query = query.or([
        `reference.ilike.%${s}%`,
        `description.ilike.%${s}%`,
        `narration.ilike.%${s}%`,
        `merchant_tx_ref.ilike.%${s}%`,
        `phone_number.ilike.%${s}%`,
        `provider_transaction_id.ilike.%${s}%`,
      ].join(","));
    }
  }
  return query;
}

async function computeStats(range, userId, search, status, type) {
  const PAGE = 1000;
  let from = 0;
  let matchedTotal = 0;
  let successful = 0, failed = 0, pending = 0;
  let totalVolume = 0, totalInflow = 0, totalOutflow = 0, totalFee = 0;

  while (true) {
    let q = supabaseAdmin
      .from("transactions")
      .select("id,amount,fee,total_deduction,type,status,external_response,reference,merchant_tx_ref,description,narration,phone_number,provider_transaction_id,sender,receiver");
    q = applyTransactionFilters(q, { range, userId, status, type, search });
    q = q.order("created_at", { ascending: false }).range(from, from + PAGE - 1);
    const { data, error } = await q;
    if (error) throw error;
    let rows = data || [];
    if (search) rows = rows.filter((t) => transactionMatchesSearch(t, search));
    matchedTotal += rows.length;
    for (const t of rows) {
      const amt = Number(t.amount) || 0;
      const fee = Number(t.fee) || 0;
      const ded = Number(t.total_deduction) || 0;
      const typeLower = String(t.type ?? "").toLowerCase();
      const isOutflow = OUTFLOW_TYPES.some((o) => typeLower.includes(o));
      if (t.status === "success") {
        successful++; totalFee += fee;
        if (isOutflow) totalOutflow += ded > 0 ? ded : amt; else totalInflow += amt;
        totalVolume += amt;
      } else if (t.status === "failed") failed++;
      else if (t.status === "pending" || t.status === "processing") pending++;
    }
    if (!data || data.length < PAGE) break;
    from += PAGE;
    if (from > 100000) break; // safety cap
  }

  return {
    total: matchedTotal,
    successful, failed, pending,
    totalVolume, totalInflow, totalOutflow, totalFee,
    averageFee: successful > 0 ? totalFee / successful : 0,
    totalAmount: totalInflow,
    netFlow: totalInflow - totalOutflow,
  };
}

export async function GET(req: NextRequest) {
  try {
    const adminUser = await requireAdmin(req);
    if (adminUser instanceof NextResponse) return adminUser;

    const allowedRoles = ["super_admin","operations_admin","finance_admin","legal_admin"];
    if (!allowedRoles.includes(adminUser?.admin_role)) {
      return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
    }

    const url = new URL(req.url);
    const page = Math.max(1, Number(url.searchParams.get("page") ?? 1));
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 20)));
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
    if (cached && isCacheValid(cached.timestamp)) return NextResponse.json(cached.data);

    let transactions: any[] = [];
    let total = 0;

    let searchUserIds: string[] | null = null;
    if (search) {
      const ss = search.replace(/[%_,().]/g, " ").trim();
      if (ss) {
        const { data: uRows } = await supabaseAdmin.from("users").select("id").or(`email.ilike.%${ss}%,full_name.ilike.%${ss}%,first_name.ilike.%${ss}%,last_name.ilike.%${ss}%`).limit(200);
        searchUserIds = (uRows || []).map((u:any)=>u.id);
      }
    }
    const attachUsers = async (rows: any[]) => {
      const ids = Array.from(new Set(rows.map((r) => r.user_id).filter(Boolean)));
      if (ids.length === 0) return rows;
      const { data: users, error: uErr } = await supabaseAdmin
        .from("users")
        .select("id, email, full_name, first_name, last_name, phone")
        .in("id", ids);
      if (uErr) throw uErr;
      const map = new Map((users || []).map((u: any) => [u.id, u]));
      return rows.map((r) => {
        const u = map.get(r.user_id);
        const fullName = u?.full_name || [u?.first_name, u?.last_name].filter(Boolean).join(" ").trim() || null;
        return { ...r, user_email: u?.email ?? null, user_full_name: fullName, user_phone: u?.phone ?? null };
      });
    };

    if (!search) {
      const from = (page - 1) * limit;
      const to = from + limit - 1;
      let q = supabaseAdmin.from("transactions").select("*", { count: "exact" }).order("created_at", { ascending: false });
      q = applyTransactionFilters(q, { range, userId, status, type });
      const { data, error, count } = await q.range(from, to);
      if (error) throw error;
      transactions = await attachUsers(data ?? []);
      total = count ?? 0;
    } else {
      // Search with deep field matching; also include transactions whose user matches searched email/name.
      const PAGE = 1000;
      const matched = [];
      const seen = new Set();
      const runSearchPass = async (byUserIds=false) => {
        let cursor = 0;
        while (true) {
          let q = supabaseAdmin.from("transactions").select("*");
          q = applyTransactionFilters(q, { range, userId, status, type, search: byUserIds ? undefined : search });
          if (byUserIds && searchUserIds && searchUserIds.length) q = q.in("user_id", searchUserIds);
          q = q.order("created_at", { ascending: false }).range(cursor, cursor + PAGE - 1);
          const { data, error } = await q;
          if (error) throw error;
          const rows = (data || []).filter((t) => byUserIds ? true : transactionMatchesSearch(t, search));
          for (const r of rows) { if (!seen.has(r.id)) { seen.add(r.id); matched.push(r); } }
          if (!data || data.length < PAGE) break;
          cursor += PAGE;
          if (cursor > 100000) break;
        }
      };
      await runSearchPass(false);
      if (searchUserIds && searchUserIds.length) await runSearchPass(true);
      matched.sort((a,b)=>new Date(b.created_at).getTime()-new Date(a.created_at).getTime());
      total = matched.length;
      const startIdx = (page - 1) * limit;
      transactions = await attachUsers(matched.slice(startIdx, startIdx + limit));
    }

    const stats = includeStats ? await computeStats(range, userId || undefined, search, status, type) : undefined;
    const responseData = {
      transactions,
      data: transactions,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      ...(stats ? { stats } : {}),
    };

    cache.set(cacheKey, { data: responseData, timestamp: Date.now() });
    if (cache.size > 100) { const oldest = cache.keys().next().value; if (oldest) cache.delete(oldest); }
    return NextResponse.json(responseData);
  } catch (err: any) {
    console.error("Transactions API error:", err);
    return NextResponse.json({ error: err.message ?? "Failed to fetch transactions" }, { status: 500 });
  }
}
