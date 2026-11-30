// app/admin/payment-pages/page.tsx
"use client";

import React, { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import AdminLayout from "@/app/components/admin-components/layout";
import AdminTable, {
  AdminTableColumn,
} from "@/app/components/admin-components/AdminTable";
import KPICard from "@/app/components/admin-components/KPICard";
import Loader from "@/app/components/Loader";
import { Input } from "@/app/components/ui/input";
import { Select } from "@/app/components/ui/select";
import { Button } from "@/app/components/ui/button";
import fetcher from "@/app/lib/fetcher";
import { formatCurrency, formatNumber } from "@/app/lib/dashboard-utils";
import OnlineStoreNav from "@/app/admin/_components/OnlineStoreNav";

export default function PaymentPagesPage() {
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");

  const apiUrl = useMemo(() => {
    const params = new URLSearchParams({
      page: page.toString(),
      limit: "20",
      includeStats: "true",
    });
    if (appliedSearch) params.append("search", appliedSearch);
    if (statusFilter) params.append("status", statusFilter);
    if (typeFilter) params.append("type", typeFilter);
    return `/api/admin-apis/payment-pages?${params.toString()}`;
  }, [page, appliedSearch, statusFilter, typeFilter]);

  const { data, error, isLoading, mutate } = useSWR(apiUrl, fetcher, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    dedupingInterval: 2000,
    keepPreviousData: true,
  });

  useEffect(() => {
    setPage(1);
  }, [appliedSearch, statusFilter, typeFilter]);

  const pages = data?.pages ?? data?.data ?? [];
  const total = data?.total ?? 0;
  const totalPages = data?.totalPages ?? (Math.ceil(total / 20) || 1);
  const stats = data?.stats ?? {};
  const pageTypes: string[] = stats.pageTypes ?? [];

  const runSearch = () => {
    setAppliedSearch(searchInput.trim());
    setPage(1);
  };

  const columns: AdminTableColumn[] = [
    {
      key: "title",
      label: "Page",
      render: (_value, row) => (
        <div className="flex flex-col min-w-[180px]">
          <span className="font-medium text-sm text-(--text-primary) truncate">
            {row.title || "Untitled page"}
          </span>
          <span className="text-xs text-(--text-secondary) truncate">
            /{row.slug || "—"}
            {row.page_type ? ` · ${row.page_type}` : ""}
          </span>
        </div>
      ),
    },
    {
      key: "owner_email",
      label: "Owner",
      render: (_value, row) => (
        <div className="flex flex-col min-w-[160px]">
          <span className="text-sm text-(--text-primary) truncate">
            {row.owner_name || "—"}
          </span>
          <span className="text-xs text-(--text-secondary) truncate">
            {row.owner_email || "—"}
          </span>
        </div>
      ),
    },
    {
      key: "store_name",
      label: "Store",
      render: (value) => (
        <span className="text-sm whitespace-nowrap">{value || "—"}</span>
      ),
    },
    {
      key: "is_published",
      label: "Status",
      render: (value, row) => {
        if (value) {
          return (
            <span className="squircle-sm px-2 py-1 text-xs bg-[--color-lemon-green]/15 text-[--color-lemon-green] whitespace-nowrap">
              ✓ Published
            </span>
          );
        }
        return (
          <span className="squircle-sm px-2 py-1 text-xs bg-(--bg-secondary) text-(--text-secondary) whitespace-nowrap">
            {row.is_active ? "Draft" : "Inactive"}
          </span>
        );
      },
    },
    {
      key: "total_revenue",
      label: "Revenue",
      render: (value) => (
        <span className="font-medium text-sm whitespace-nowrap">
          {formatCurrency(Number(value) || 0)}
        </span>
      ),
    },
    {
      key: "total_payments",
      label: "Payments",
      render: (value) => (
        <span className="text-sm whitespace-nowrap">
          {formatNumber(Number(value) || 0)}
        </span>
      ),
    },
    {
      key: "page_views",
      label: "Views",
      render: (value) => (
        <span className="text-sm whitespace-nowrap">
          {formatNumber(Number(value) || 0)}
        </span>
      ),
    },
    { key: "created_at", label: "Created" },
  ];

  if (isLoading) {
    return (
      <AdminLayout>
        <div className="flex justify-center items-center h-64">
          <Loader />
        </div>
      </AdminLayout>
    );
  }

  if (error) {
    return (
      <AdminLayout>
        <div className="p-6 text-destructive">Failed to load payment pages ❌</div>
      </AdminLayout>
    );
  }

  return (
    <AdminLayout>
      <div className="p-4 sm:p-6 space-y-5 sm:space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-xl sm:text-2xl font-semibold font-(--font-space-grotesk) text-(--text-primary)">
              Payment Pages
            </h2>
            <p className="mt-1 text-sm text-(--text-secondary)">
              Payment pages created by stores on Zidwell.
            </p>
          </div>
          <Button variant="outline" onClick={() => mutate()}>
            🔄 Refresh
          </Button>
        </div>

        <OnlineStoreNav active="payment-pages" />

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-5">
          <KPICard
            title="Total Pages"
            value={formatNumber(stats.total ?? total)}
            icon="◉"
          />
          <KPICard
            title="Published"
            value={formatNumber(stats.published ?? 0)}
            icon="✓"
            className="border-l-4 border-l-[--color-lemon-green]"
          />
          <KPICard
            title="Drafts"
            value={formatNumber(stats.draft ?? 0)}
            icon="✎"
            className="border-l-4 border-l-[--color-accent-yellow]"
          />
          <KPICard
            title="Total Revenue"
            value={formatCurrency(stats.totalRevenue ?? 0)}
            icon="◎"
            className="border-l-4 border-l-[--color-accent-yellow]"
          />
        </div>

        <div className="flex flex-col gap-3 md:flex-row">
          <div className="flex flex-1 gap-2">
            <Input
              placeholder="Search by title, slug, or type..."
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") runSearch();
              }}
              className="flex-1"
            />
            <Button onClick={runSearch}>🔍 Search</Button>
          </div>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <option value="">All Status</option>
            <option value="published">Published</option>
            <option value="draft">Draft</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </Select>
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <option value="">All Types</option>
            {pageTypes.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </Select>
        </div>

        <div className="text-sm text-(--text-secondary)">
          Showing {pages.length} of {total} payment pages
        </div>

        <AdminTable
          columns={columns}
          rows={pages}
          onRowClick={(row) => {
            if (row.store_id) {
              window.location.href = `/admin/online-stores/${row.store_id}`;
            }
          }}
          customActions={[
            {
              label: "Open page",
              icon: "↗",
              onClick: (row) => {
                if (!row.store_slug || !row.slug) {
                  alert("This page is not linked to a public store URL.");
                  return;
                }
                window.open(`/store/${row.store_slug}/${row.slug}`, "_blank");
              },
            },
          ]}
          emptyMessage="No payment pages found"
        />

        {totalPages > 1 && (
          <div className="flex flex-wrap justify-center gap-2">
            <Button
              variant="outline"
              disabled={page === 1}
              onClick={() => setPage((current) => Math.max(1, current - 1))}
            >
              ← Prev
            </Button>
            <span className="px-4 py-2 text-sm text-(--text-secondary)">
              Page {page} of {totalPages}
            </span>
            <Button
              variant="outline"
              disabled={page >= totalPages}
              onClick={() => setPage((current) => current + 1)}
            >
              Next →
            </Button>
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
