// app/verification/page.tsx
"use client";

import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import IdentityVerificationFlow from "@/app/verification/_components/IdentityVerificationFlow";
import { getSafeVerificationRedirect } from "@/lib/kyc/routes";

function VerificationPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const redirectTo = getSafeVerificationRedirect(searchParams.get("redirect"));
  const exitHref = redirectTo ?? "/dashboard";

  return (
    <div className="min-h-screen bg-(--bg-primary)">
      <header className="sticky top-0 z-40 bg-(--bg-primary)/85 backdrop-blur-md border-b border-(--border-color)">
        <div className="mx-auto max-w-2xl px-5 py-3 flex items-center gap-3">
          <button
            onClick={() => router.push(exitHref)}
            className="h-10 w-10 -ml-2 rounded-full flex items-center justify-center hover:bg-(--bg-secondary) transition-colors cursor-pointer"
            aria-label="Go back"
          >
            <ArrowLeft className="h-5 w-5 text-(--text-primary)" />
          </button>
          <span className="text-sm font-medium text-(--text-secondary)">
            {redirectTo ? "Back" : "Back to dashboard"}
          </span>
        </div>
      </header>

      <main className="mx-auto w-full max-w-2xl px-5 pt-10 pb-16 sm:pt-16">
        <IdentityVerificationFlow redirectTo={redirectTo} />
      </main>
    </div>
  );
}

export default function VerificationPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-(--bg-primary)">
          <div className="animate-spin rounded-full h-12 w-12 border-4 border-(--border-color) border-t-(--color-accent-yellow) rounded-full" />
        </div>
      }
    >
      <VerificationPageInner />
    </Suspense>
  );
}
