"use client";

import { AlertCircle, Loader2, X } from "lucide-react";
import { Button } from "@/app/components/ui/button";
import { useUserContextData } from "@/app/context/userData";
import { useVerificationModal } from "@/app/context/verificationModalContext";
import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { cn } from "@/lib/utils";
import { getSafeVerificationRedirect } from "@/lib/kyc/routes";

interface VerificationBadgeProps {
  className?: string;
  variant?: "store" | "withdrawal" | "default";
  dismissable?: boolean;
  onDismiss?: () => void;
}

type StepState = "done" | "todo" | "locked" | "skipped" | "review";

type KycStatusResponse = {
  steps: Record<string, StepState>;
  next: string | null;
  blocked: "region" | null;
  complete: boolean;
};

const NEXT_STEP_COPY: Record<
  string,
  { title: string; message: string; cta: string }
> = {
  profile: {
    title: "Finish your verification",
    message: "Complete your account details to continue verification.",
    cta: "Continue",
  },
  identity: {
    title: "Identity Verification",
    message: "Complete your identity verification to unlock all features.",
    cta: "Verify Now",
  },
  pin: {
    title: "Finish your verification",
    message: "Your identity is verified. Next: set your 4-digit transaction PIN.",
    cta: "Set PIN",
  },
  business: {
    title: "Finish your verification",
    message: "Identity verified. Next: verify your business with your CAC number.",
    cta: "Verify CAC",
  },
  account: {
    title: "Almost done",
    message: "Identity verified. Finish setting up your account to start receiving payments.",
    cta: "Finish setup",
  },
};

const GENERIC_CONTINUE = {
  title: "Finish your verification",
  message: "Continue where you left off to finish verification.",
  cta: "Continue",
};

const VerificationBadge = ({
  className = "",
  variant = "default",
  dismissable = true,
  onDismiss,
}: VerificationBadgeProps) => {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { userData } = useUserContextData();
  const { openVerificationModal, isOpen } = useVerificationModal();
  const [dismissed, setDismissed] = useState(false);

  // Server truth: which step is the user actually on? Survives refresh,
  // back-navigation and a different device.
  const [status, setStatus] = useState<KycStatusResponse | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/verify/status", {
          credentials: "include",
          cache: "no-store",
        });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as KycStatusResponse;
        if (!cancelled) setStatus(data);
      } catch {
        if (!cancelled) setStatusFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Fall back to the cached profile while the status request is in flight.
  const identityDone = status
    ? status.steps?.identity === "done"
    : userData?.identityVerified === true;
  const isReview = status
    ? status.steps?.identity === "review"
    : userData?.bvnVerification === "pending";
  const complete = status ? status.complete : userData?.kycVerified === true;
  const next = status
    ? status.next
    : userData?.kycNextStep ?? (identityDone ? null : "identity");
  const blocked = status?.blocked ?? null;

  const noUser = !status && !userData;
  if (complete || blocked || noUser) return null;
  if (dismissed && dismissable) return null;

  const base =
    (next && NEXT_STEP_COPY[next]) ||
    (identityDone ? GENERIC_CONTINUE : NEXT_STEP_COPY.identity);
  let title = base.title;
  let message = base.message;
  let cta = base.cta;

  if (isReview) {
    title = "Verification in progress";
    message = "Your identity verification is being reviewed. We'll email you once it's done.";
    cta = "";
  } else if (variant === "withdrawal") {
    title = "Verification Required";
    message = identityDone
      ? "Finish the remaining verification steps to withdraw funds."
      : "Verify your identity to withdraw funds.";
  } else if (variant === "store" && !identityDone) {
    title = "Identity Verification";
    message = "Verify your identity to enable withdrawals and full store features.";
  }

  const cannotSkip = variant === "withdrawal";

  const handleVerify = () => {
    // The first step opens the explainer modal; later steps resume the flow.
    const redirectTo = getSafeVerificationRedirect(searchParams.get("redirect"));

    if (!identityDone && !isReview) {
      if (!isOpen) openVerificationModal(redirectTo);
      return;
    }
    router.push(
      redirectTo
        ? `/verification?redirect=${encodeURIComponent(redirectTo)}`
        : "/verification",
    );
  };

  const handleDismiss = () => {
    if (dismissable && !cannotSkip) {
      setDismissed(true);
      onDismiss?.();
    }
  };

  return (
    <div className={cn("w-full", className)}>
      <div
        className={cn(
          "w-full rounded-xl border px-4 py-3",
          isReview
            ? "border-yellow-300 dark:border-yellow-700 bg-yellow-50 dark:bg-yellow-900/10"
            : "border-(--color-accent-yellow)/40 bg-(--color-accent-yellow)/5",
        )}
      >
        <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3">
          <div className="shrink-0">
            {isReview ? (
              <Loader2 className="h-5 w-5 text-yellow-600 dark:text-yellow-400 animate-spin" />
            ) : (
              <AlertCircle className="h-5 w-5 text-(--color-accent-yellow)" />
            )}
          </div>

          <div className="flex-1 w-full">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 w-full">
              <div>
                <h4 className="text-sm font-medium text-(--text-primary)">
                  {title}
                  {cannotSkip && (
                    <span className="ml-2 text-[10px] bg-red-500 text-white px-2 py-0.5 rounded-full">
                      Required
                    </span>
                  )}
                </h4>
                <p className="text-xs text-(--text-secondary)">{message}</p>
              </div>

              <div className="flex items-center gap-2 shrink-0 self-start sm:self-center">
                {cta && (
                  <Button
                    onClick={handleVerify}
                    size="sm"
                    className="h-9 text-xs font-semibold bg-(--color-accent-yellow) hover:opacity-90 text-(--color-ink) rounded-lg cursor-pointer"
                    type="button"
                  >
                    {cta}
                  </Button>
                )}

                {dismissable && !cannotSkip && (
                  <button
                    onClick={handleDismiss}
                    className="p-1 rounded-full hover:bg-(--bg-secondary) transition-colors text-(--text-secondary)"
                    aria-label="Dismiss"
                    type="button"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default VerificationBadge;
