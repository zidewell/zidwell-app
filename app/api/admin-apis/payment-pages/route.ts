// app/api/admin-apis/payment-pages/route.ts
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

const supabaseAdmin = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

const ALLOWED_ROLES = [
  "super_admin",
  "operations_admin",
  "support_admin",
  "finance_admin",
];

const PAGE_COLUMNS = [
  "id",
  "user_id",
  "store_id",
  "title",
  "slug",
  "page_type",
  "price",
  "price_type",
  "total_revenue",
  "total_payments",
  "page_views",
  "is_published",
  "is_active",
  "published_at",
  "created_at",
  "updated_at",
].join(", ");

function cleanSearch(value: string): string {
  return value.replace(/[%_,().]/g, " ").trim();
}

function applyFilters(query: any, opts: { search: string; status: string; type: string }) {
  let next = query;
  const search = cleanSearch(opts.search);

  if (search) {
    next = next.or(
      [
        `title.ilike.%${search}%`,
        `slug.ilike.%${search}%`,
        `page_type.ilike.%${search}%`,
      ].join(","),
    );
  }

  if (opts.status === "published") next = next.eq("is_published", true);
  else if (opts.status === "draft") next = next.eq("is_published", false);
  else if (opts.status === "active") next = next.eq("is_active", true);
  else if (opts.status === "inactive") next = next.eq("is_active", false);

  if (opts.type && opts.type !== "all") next = next.eq("page_type", opts.type);

  return next;
}

function displayName(user: any): string {
  return (
    user?.full_name ||
    [user?.first_name, user?.last_name].filter(Boolean).join(" ").trim() ||
    user?.email ||
    ""
  );
}

export async function GET(req: NextRequest) {
  try {
    const adminUser = await requireAdmin(req);
    if (adminUser instanceof NextResponse) return adminUser;
    if (!ALLOWED_ROLES.includes(adminUser?.admin_role)) {
      return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
    }

    const url = new URL(req.url);
    const page = Math.max(1, Number(url.searchParams.get("page") ?? 1));
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 20)));
    const search = (url.searchParams.get("search") ?? "").trim();
    const status = url.searchParams.get("status") ?? "";
    const type = url.searchParams.get("type") ?? "";
    const includeStats = url.searchParams.get("includeStats") === "true";

    const filters = { search, status, type };
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    const mainQuery = applyFilters(
      supabaseAdmin
        .from("payment_pages")
        .select(PAGE_COLUMNS, { count: "exact" })
        .order("created_at", { ascending: false }),
      filters,
    );
    const { data: pages, error, count } = await mainQuery.range(from, to);
    if (error) throw error;

    const userIds = Array.from(
      new Set((pages ?? []).map((row: any) => row.user_id).filter(Boolean)),
    );
    const storeIds = Array.from(
      new Set((pages ?? []).map((row: any) => row.store_id).filter(Boolean)),
    );

    const [ownersResult, storesResult] = await Promise.all([
      userIds.length
        ? supabaseAdmin
            .from("users")
            .select("id, email, full_name, first_name, last_name")
            .in("id", userIds)
        : Promise.resolve({ data: [] as any[] } as any),
      storeIds.length
        ? supabaseAdmin
            .from("online_stores")
            .select("id, name, slug")
            .in("id", storeIds)
        : Promise.resolve({ data: [] as any[] } as any),
    ]);

    const ownerMap = new Map<string, any>(
      (ownersResult.data ?? []).map((owner: any) => [
        String(owner.id),
        { email: String(owner.email ?? ""), name: displayName(owner) },
      ]),
    );
    const storeMap = new Map<string, any>(
      (storesResult.data ?? []).map((store: any) => [
        String(store.id),
        { name: String(store.name ?? ""), slug: String(store.slug ?? "") },
      ]),
    );

    const enrichedPages = (pages ?? []).map((row: any) => {
      const owner = ownerMap.get(String(row.user_id ?? "")) ?? {
        email: "",
        name: "",
      };
      const store = storeMap.get(String(row.store_id ?? "")) ?? {
        name: "",
        slug: "",
      };

      return {
        ...row,
        owner_email: owner.email,
        owner_name: owner.name,
        store_name: store.name,
        store_slug: store.slug,
      };
    });

    let stats: Record<string, any> | undefined;
    if (includeStats) {
      const statsQuery = applyFilters(
        supabaseAdmin.from("payment_pages").select(
          "id, page_type, is_published, is_active, total_revenue, total_payments, page_views",
        ),
        filters,
      );
      const { data: statRows } = await statsQuery.limit(10000);
      const rows = statRows ?? [];

      stats = {
        total: count ?? rows.length,
        published: rows.filter((row: any) => row.is_published).length,
        draft: rows.filter((row: any) => !row.is_published).length,
        active: rows.filter((row: any) => row.is_active).length,
        totalRevenue: rows.reduce(
          (sum: number, row: any) => sum + (Number(row.total_revenue) || 0),
          0,
        ),
        totalPayments: rows.reduce(
          (sum: number, row: any) => sum + (Number(row.total_payments) || 0),
          0,
        ),
        totalViews: rows.reduce(
          (sum: number, row: any) => sum + (Number(row.page_views) || 0),
          0,
        ),
        pageTypes: Array.from(
          new Set(rows.map((row: any) => String(row.page_type)).filter(Boolean)),
        ).sort(),
      };
    }

    return NextResponse.json({
      pages: enrichedPages,
      data: enrichedPages,
      total: count ?? enrichedPages.length,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil((count ?? 0) / limit)),
      filters,
      ...(stats ? { stats } : {}),
    });
  } catch (error: any) {
    console.error("❌ GET /api/admin-apis/payment-pages error:", error?.message);
    return NextResponse.json(
      { error: "Failed to load payment pages" },
      { status: 500 },
    );
  }
}
