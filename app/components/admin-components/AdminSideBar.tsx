// app/components/admin-components/AdminSideBar.tsx
"use client";

import React, { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import useSWR from "swr";
import fetcher from "@/app/lib/fetcher";
import {
  LayoutDashboard,
  Users,
  ChartLine,
  UserCheck,
  Store,
  CreditCard,
  Wallet,
  ArrowLeftRight,
  FileSignature,
  FileText,
  Receipt,
  FileSpreadsheet,
  ShieldCheck,
  TrendingUp,
  ClipboardList,
  ShieldAlert,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  Landmark,
  type LucideIcon,
} from "lucide-react";

interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: "Overview",
    items: [
      { href: "/admin", label: "Dashboard", icon: LayoutDashboard },
      { href: "/admin/users", label: "Users", icon: Users },
      { href: "/admin/analytics/users", label: "Users Analytics", icon: ChartLine },
      { href: "/admin/subscribers", label: "Subscribers", icon: UserCheck },
    ],
  },
  {
    label: "Online Store",
    items: [
      { href: "/admin/online-stores", label: "Stores", icon: Store },
      {
        href: "/admin/payment-pages",
        label: "Payment Pages",
        icon: CreditCard,
      },
    ],
  },
  {
    label: "Money",
    items: [
      { href: "/admin/wallets", label: "Wallets", icon: Wallet },
      { href: "/admin/transactions", label: "Transactions", icon: ArrowLeftRight },
      { href: "/admin/bookkeeping", label: "Bookkeeping", icon: RefreshCw },
      { href: "/admin/provider", label: "Nomba Transactions", icon: Landmark },
      { href: "/admin/contracts", label: "Contracts", icon: FileSignature },
      { href: "/admin/invoices", label: "Invoices", icon: FileText },
      { href: "/admin/receipts", label: "Receipts", icon: Receipt },
      { href: "/admin/tax-filings", label: "Tax Filings", icon: FileSpreadsheet },
      { href: "/admin/funding-logs", label: "Funding Logs", icon: TrendingUp },
    ],
  },
  {
    label: "Compliance",
    items: [
      { href: "/admin/kyc", label: "KYC", icon: ShieldCheck },
      { href: "/admin/audit-logs", label: "Audit Logs", icon: ClipboardList },
      { href: "/admin/admins", label: "Admins", icon: ShieldAlert },
    ],
  },
];

const STORAGE_KEY = "zidwell-admin-sidebar-collapsed";

function formatRole(role: string | null | undefined): string {
  if (!role) return "Admin";
  return role
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "A";
  if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export default function AdminSideBar({
  mobileOpen = false,
  onMobileClose,
}: {
  mobileOpen?: boolean;
  onMobileClose?: () => void;
}) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved !== null) setCollapsed(saved === "true");
  }, []);

  const toggleCollapsed = () => {
    setCollapsed((current) => {
      const next = !current;
      window.localStorage.setItem(STORAGE_KEY, String(next));
      return next;
    });
  };

  const { data: userData } = useSWR("/api/user/me", fetcher, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    dedupingInterval: 5 * 60 * 1000,
  });

  const adminUser =
    userData?.user ?? userData?.data?.user ?? userData?.data ?? userData ?? null;

  const adminName =
    adminUser?.full_name ||
    (adminUser?.first_name && adminUser?.last_name
      ? `${adminUser.first_name} ${adminUser.last_name}`
      : null) ||
    adminUser?.first_name ||
    adminUser?.email?.split("@")[0] ||
    "Admin";

  const adminRole = adminUser?.admin_role ?? adminUser?.role ?? "admin";
  const adminInitials = getInitials(String(adminName));

  const isActive = (href: string) => {
    if (href === "/admin") return pathname === "/admin";
    return pathname === href || pathname.startsWith(href + "/");
  };

  return (
    <>
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 md:hidden"
          onClick={onMobileClose}
          aria-hidden="true"
        />
      )}

      <aside
        className={`fixed md:static inset-y-0 left-0 z-50 md:z-auto flex flex-col shrink-0 border-r border-(--border-color) bg-(--bg-primary) text-(--text-primary) transition-[width,transform] duration-200 md:translate-x-0 ${
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        } ${collapsed ? "w-[72px]" : "w-[248px]"}`}
        aria-label="Admin navigation"
      >
        <div
          className={`h-16 flex items-center shrink-0 border-b border-(--border-color) ${
            collapsed ? "justify-center px-2" : "justify-between px-4"
          }`}
        >
          <Link
            href="/admin"
            className="flex items-center gap-2.5 min-w-0"
            onClick={onMobileClose}
            title={collapsed ? "Zidwell Admin" : undefined}
          >
            <Image
              src="/logo.png"
              alt="Zidwell"
              width={32}
              height={32}
              className="h-8 w-8 object-contain shrink-0"
              priority
            />
            {!collapsed && (
              <span className="truncate text-base font-semibold tracking-tight">
                Zidwell
              </span>
            )}
          </Link>

          {!collapsed && (
            <button
              onClick={toggleCollapsed}
              aria-label="Collapse sidebar"
              title="Collapse sidebar"
              className="p-1.5 rounded-md text-(--text-secondary) hover:bg-(--bg-secondary) hover:text-(--text-primary) transition-colors"
            >
              <ChevronLeft size={18} />
            </button>
          )}
        </div>

        {collapsed && (
          <button
            onClick={toggleCollapsed}
            aria-label="Expand sidebar"
            title="Expand sidebar"
            className="mx-auto mt-3 p-1.5 rounded-md text-(--text-secondary) hover:bg-(--bg-secondary) hover:text-(--text-primary) transition-colors"
          >
            <ChevronRight size={18} />
          </button>
        )}

        <nav className="flex-1 overflow-y-auto overflow-x-hidden px-2 py-4">
          {NAV_GROUPS.map((group, groupIndex) => (
            <div
              key={group.label}
              className={groupIndex === 0 ? undefined : "mt-5"}
            >
              {!collapsed ? (
                <p className="px-3 pb-2 text-[10px] font-semibold uppercase tracking-widest text-(--text-secondary)">
                  {group.label}
                </p>
              ) : (
                groupIndex > 0 && (
                  <div className="mx-3 mb-3 border-t border-(--border-color)" />
                )
              )}

              <div className="space-y-1">
                {group.items.map((item) => {
                  const active = isActive(item.href);
                  const Icon = item.icon;

                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      title={collapsed ? item.label : undefined}
                      aria-current={active ? "page" : undefined}
                      onClick={onMobileClose}
                      className={`flex items-center rounded-md text-sm transition-colors ${
                        collapsed ? "justify-center px-0 py-2.5" : "gap-3 px-3 py-2.5"
                      } ${
                        active
                          ? "bg-[--color-accent-yellow] font-semibold text-[--color-ink]"
                          : "text-(--text-secondary) hover:bg-(--bg-secondary) hover:text-(--text-primary)"
                      }`}
                    >
                      <Icon size={18} strokeWidth={active ? 2.25 : 2} className="shrink-0" />
                      {!collapsed && <span className="truncate">{item.label}</span>}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="shrink-0 border-t border-(--border-color) p-3">
          {!collapsed ? (
            <div className="flex items-center gap-2.5 rounded-md bg-(--bg-secondary) px-2 py-2">
              <div
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[--color-accent-yellow] text-[--color-ink] text-xs font-semibold"
                title={String(adminName)}
              >
                {adminInitials}
              </div>
              <div className="min-w-0 flex-1">
                <div
                  className="truncate text-sm font-medium"
                  title={String(adminName)}
                >
                  {adminName}
                </div>
                <div
                  className="truncate text-xs text-(--text-secondary)"
                  title={formatRole(String(adminRole))}
                >
                  {formatRole(String(adminRole))}
                </div>
              </div>
            </div>
          ) : (
            <div
              className="mx-auto flex h-9 w-9 items-center justify-center rounded-full bg-[--color-accent-yellow] text-xs font-semibold text-[--color-ink]"
              title={`${adminName} — ${formatRole(String(adminRole))}`}
            >
              {adminInitials}
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
