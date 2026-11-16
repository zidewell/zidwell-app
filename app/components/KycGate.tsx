// app/components/KycGate.tsx
// Mount ONCE inside your authenticated layout (e.g. the dashboard layout):  <KycGate />
//
// Rollout (best practice: announce first, enforce later):
//   - before NEXT_PUBLIC_REVERIFY_DEADLINE (or if it's unset): a dismissible banner on every page
//   - after the deadline: anyone who hasn't finished verification is sent to /verification
// It asks the server (GET /api/verify/status) and caches "complete" for the browser session.
"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ShieldAlert, X } from "lucide-react";
import { useUserContextData } from "@/app/context/userData";
import { fetchKycStatus } from "@/lib/kyc/api-client";

const DEADLINE = process.env.NEXT_PUBLIC_REVERIFY_DEADLINE; // e.g. "2026-12-31"; unset = never forced
const CACHE_KEY = "zidwell:kyc-complete";

export default function KycGate() {
  const { userData } = useUserContextData();
  const pathname = usePathname();
  const router = useRouter();

  const [needsVerification, setNeedsVerification] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!userData?.id) return;
    let cancelled = false;

    (async () => {
      try {
        if (sessionStorage.getItem(CACHE_KEY) === userData.id) return;
        const s = await fetchKycStatus();
        if (cancelled || s.blocked) return; // region-blocked users are not nagged
        if (s.complete) sessionStorage.setItem(CACHE_KEY, userData.id);
        else setNeedsVerification(true);
      } catch {
        /* a network blip must never lock anyone out */
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [userData?.id]);

  const onVerifyPage = !!pathname?.startsWith("/verification");
  const deadlinePassed = !!DEADLINE && Date.now() > new Date(DEADLINE).getTime();

  useEffect(() => {
    if (needsVerification && deadlinePassed && !onVerifyPage) {
      router.replace("/verification");
    }
  }, [needsVerification, deadlinePassed, onVerifyPage, router]);

  if (!needsVerification || onVerifyPage || deadlinePassed || dismissed) return null;

  return (
    <div className="w-full bg-(--color-accent-yellow)/15 border-b border-(--color-accent-yellow)/40">
      <div className="mx-auto max-w-7xl px-4 py-2.5 flex items-center gap-3">
        <ShieldAlert className="h-5 w-5 text-(--color-accent-yellow) shrink-0" />
        <p className="flex-1 text-sm text-(--text-primary)">
          Please re-verify your identity. It takes about 3 minutes and your account, balance and history
          stay exactly as they are.
          {DEADLINE ? ` Required by ${new Date(DEADLINE).toLocaleDateString("en-NG", { dateStyle: "long" })}.` : ""}
        </p>
        <Link
          href="/verification"
          className="shrink-0 h-9 px-4 inline-flex items-center rounded-lg text-xs font-semibold bg-(--color-accent-yellow) text-(--color-ink) hover:opacity-90"
        >
          Verify now
        </Link>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Dismiss"
          className="p-1 rounded-full hover:bg-(--bg-secondary) text-(--text-secondary)"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
