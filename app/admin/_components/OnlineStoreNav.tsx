// app/admin/_components/OnlineStoreNav.tsx
"use client";

import Link from "next/link";

const TABS = [
  { key: "stores", href: "/admin/online-stores", label: "Stores" },
  {
    key: "payment-pages",
    href: "/admin/payment-pages",
    label: "Payment Pages",
  },
] as const;

type OnlineStoreNavProps = {
  active: (typeof TABS)[number]["key"];
};

export default function OnlineStoreNav({ active }: OnlineStoreNavProps) {
  return (
    <nav
      aria-label="Online Store sections"
      className="flex w-fit flex-wrap gap-1 rounded-lg border border-(--border-color) bg-(--bg-secondary) p-1"
    >
      {TABS.map((tab) => {
        const isActive = tab.key === active;
        return (
          <Link
            key={tab.key}
            href={tab.href}
            aria-current={isActive ? "page" : undefined}
            className={`squircle-sm px-3 py-1.5 text-sm transition-colors ${
              isActive
                ? "bg-(--bg-primary) font-semibold text-(--text-primary)"
                : "text-(--text-secondary) hover:text-(--text-primary)"
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
