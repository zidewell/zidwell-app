import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/admin-auth";
import { createAuditLog, getClientInfo } from "@/lib/audit-log";
import {
  csvCell,
  isBookkeepingReportType,
  resolveBookkeepingPeriod,
  type BookkeepingPeriodRange,
  type BookkeepingReportType,
} from "@/lib/bookkeeping-report";

export const dynamic = "force-dynamic";

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

const READ_ROLES = [
  "super_admin",
  "finance_admin",
  "operations_admin",
  "support_admin",
];

const PAGE_SIZE = 1000;
const MAX_ROWS = 50000;

const CSV_HEADERS = [
  "Record Type",
  "Date",
  "Record ID",
  "Reference",
  "Type",
  "User",
  "Email",
  "User Wallet Balance",
  "Amount",
  "Fee",
  "Status",
  "Provider Tx ID",
  "App Transaction ID",
  "Details",
] as const;

type ReportRow = Record<(typeof CSV_HEADERS)[number], unknown> & {
  __timestamp: number;
};

interface UserMap {
  [id: string]: {
    email: string;
    fullName: string;
    phone: string;
    walletBalance: number;
  };
}

function roleOf(user: any): string {
  return String(user?.admin_role || "");
}

function numberOrZero(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatDate(value: unknown): string {
  if (!value) return "";
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString("en-NG");
}

function displayName(user: any): string {
  return (
    user?.full_name ||
    [user?.first_name, user?.last_name].filter(Boolean).join(" ").trim() ||
    ""
  );
}

async function loadUsers(ids: string[]): Promise<UserMap> {
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  if (!uniqueIds.length) return {};

  const { data, error } = await supabase
    .from("users")
    .select("id, email, full_name, first_name, last_name, phone, wallet_balance")
    .in("id", uniqueIds);

  if (error) {
    console.error("[bookkeeping export] Failed to load users:", error);
    return {};
  }

  return Object.fromEntries(
    (data ?? []).map((user: any) => [
      String(user.id),
      {
        email: String(user.email ?? ""),
        fullName: displayName(user),
        phone: String(user.phone ?? ""),
        walletBalance: numberOrZero(user.wallet_balance),
      },
    ]),
  );
}

async function fetchTransactions(
  range: BookkeepingPeriodRange,
): Promise<ReportRow[]> {
  const rows: any[] = [];
  let from = 0;

  while (from < MAX_ROWS) {
    const { data, error } = await supabase
      .from("transactions")
      .select(
        "id, user_id, reference, merchant_tx_ref, provider_transaction_id, type, amount, fee, total_deduction, status, description, narration, created_at",
      )
      .gte("created_at", range.startIso)
      .lte("created_at", range.endIso)
      .order("created_at", { ascending: false })
      .range(from, from + PAGE_SIZE - 1);

    if (error) throw error;

    const page = data ?? [];
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }

  const users = await loadUsers(
    rows.map((row) => String(row.user_id ?? "")).filter(Boolean),
  );

  return rows.map((row) => {
    const user = users[String(row.user_id ?? "")] ?? {
      email: "",
      fullName: "",
      phone: "",
      walletBalance: 0,
    };
    return {
      "Record Type": "Transaction",
      Date: formatDate(row.created_at),
      "Record ID": String(row.id ?? ""),
      Reference: String(row.reference ?? row.merchant_tx_ref ?? ""),
      Type: String(row.type ?? ""),
      User: user.fullName,
      Email: user.email,
      "User Wallet Balance": user.walletBalance,
      Amount: numberOrZero(row.amount),
      Fee: numberOrZero(row.fee),
      Status: String(row.status ?? ""),
      "Provider Tx ID": String(row.provider_transaction_id ?? ""),
      "App Transaction ID": "",
      Details: String(row.description ?? row.narration ?? ""),
      __timestamp: new Date(String(row.created_at)).getTime() || 0,
    };
  });
}

async function fetchErrors(
  range: BookkeepingPeriodRange,
): Promise<ReportRow[]> {
  const rows: any[] = [];
  let from = 0;

  while (from < MAX_ROWS) {
    const { data, error } = await supabase
      .from("admin_bookkeeping_exceptions")
      .select(
        "id, provider, provider_tx_id, app_transaction_id, user_id, user_email, amount, reason, severity, status, resolution_note, created_at",
      )
      .gte("created_at", range.startIso)
      .lte("created_at", range.endIso)
      .order("created_at", { ascending: false })
      .range(from, from + PAGE_SIZE - 1);

    if (error) throw error;

    const page = data ?? [];
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }

  const users = await loadUsers(
    rows.map((row) => String(row.user_id ?? "")).filter(Boolean),
  );

  return rows.map((row) => {
    const user = users[String(row.user_id ?? "")] ?? {
      email: "",
      fullName: "",
      phone: "",
      walletBalance: 0,
    };
    return {
      "Record Type": "Error",
      Date: formatDate(row.created_at),
      "Record ID": String(row.id ?? ""),
      Reference: String(row.provider_tx_id ?? ""),
      Type: String(row.reason ?? ""),
      User: user.fullName,
      Email: String(row.user_email ?? user.email ?? ""),
      "User Wallet Balance": user.walletBalance,
      Amount: numberOrZero(row.amount),
      Fee: 0,
      Status: String(row.status ?? ""),
      "Provider Tx ID": String(row.provider_tx_id ?? ""),
      "App Transaction ID": String(row.app_transaction_id ?? ""),
      Details: String(
        row.resolution_note ?? `${row.provider ?? "nomba"} · ${row.severity ?? "critical"}`,
      ),
      __timestamp: new Date(String(row.created_at)).getTime() || 0,
    };
  });
}

function buildCsv(
  range: BookkeepingPeriodRange,
  type: BookkeepingReportType,
  rows: ReportRow[],
): { csv: string; stats: Record<string, number> } {
  const transactions = rows.filter(
    (row) => row["Record Type"] === "Transaction",
  );
  const errors = rows.filter((row) => row["Record Type"] === "Error");

  const stats = {
    transactions: transactions.length,
    successfulTransactions: transactions.filter((row) => row.Status === "success")
      .length,
    failedTransactions: transactions.filter((row) => row.Status === "failed")
      .length,
    pendingTransactions: transactions.filter((row) =>
      ["pending", "processing"].includes(String(row.Status)),
    ).length,
    transactionAmount: transactions.reduce(
      (sum, row) => sum + numberOrZero(row.Amount),
      0,
    ),
    transactionFees: transactions.reduce(
      (sum, row) => sum + numberOrZero(row.Fee),
      0,
    ),
    errors: errors.length,
    openErrors: errors.filter((row) => row.Status === "open").length,
    resolvedErrors: errors.filter((row) => row.Status === "resolved").length,
    errorAmount: errors.reduce((sum, row) => sum + numberOrZero(row.Amount), 0),
  };

  const summary: [string, string | number][] = [
    ["Zidwell bookkeeping report", ""],
    ["Period", range.label],
    ["From", formatDate(range.startIso)],
    ["To", formatDate(range.endIso)],
    ["Report", type],
    ["Transactions", stats.transactions],
    ["Successful transactions", stats.successfulTransactions],
    ["Failed transactions", stats.failedTransactions],
    ["Pending transactions", stats.pendingTransactions],
    ["Transaction amount", stats.transactionAmount],
    ["Transaction fees", stats.transactionFees],
    ["Errors", stats.errors],
    ["Open errors", stats.openErrors],
    ["Resolved errors", stats.resolvedErrors],
    ["Error amount", stats.errorAmount],
    ["", ""],
  ];

  const lines = summary.map((cells) => cells.map(csvCell).join(","));
  lines.push(CSV_HEADERS.map(csvCell).join(","));

  for (const row of rows) {
    lines.push(
      CSV_HEADERS.map((header) => csvCell(row[header as (typeof CSV_HEADERS)[number]])).join(","),
    );
  }

  return { csv: lines.join("\r\n"), stats };
}

export async function GET(req: NextRequest) {
  const admin = await requireAdmin(req);
  if (admin instanceof NextResponse) return admin;
  if (!READ_ROLES.includes(roleOf(admin))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const url = new URL(req.url);
    const range = resolveBookkeepingPeriod(url.searchParams.get("period"));
    const rawType = url.searchParams.get("type") ?? "all";
    const type: BookkeepingReportType = isBookkeepingReportType(rawType)
      ? rawType
      : "all";

    const [transactions, errors] = await Promise.all([
      type === "errors" ? Promise.resolve([]) : fetchTransactions(range),
      type === "transactions" ? Promise.resolve([]) : fetchErrors(range),
    ]);

    const rows = [...transactions, ...errors].sort(
      (a, b) => b.__timestamp - a.__timestamp,
    );
    const { csv, stats } = buildCsv(range, type, rows);
    const filename = `bookkeeping-${range.key}-${type}-${new Date()
      .toISOString()
      .split("T")[0]}.csv`;
    const clientInfo = getClientInfo(req.headers);

    await createAuditLog({
      userId: admin?.id,
      userEmail: admin?.email,
      action: "export_bookkeeping_csv",
      resourceType: "Bookkeeping",
      description: `Exported ${rows.length} ${type} bookkeeping records (${range.label})`,
      metadata: {
        period: range.key,
        type,
        from: range.startIso,
        to: range.endIso,
        ...stats,
      },
      ipAddress: clientInfo.ipAddress,
      userAgent: clientInfo.userAgent,
    });

    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "X-Report-Period": range.key,
        "X-Report-Type": type,
        "X-Report-Count": String(rows.length),
      },
    });
  } catch (error: any) {
    console.error("[bookkeeping export] failed:", error);
    return NextResponse.json(
      { error: "Failed to export bookkeeping report" },
      { status: 500 },
    );
  }
}
