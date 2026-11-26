// app/components/IdentityVerificationFlow.tsx
"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import confetti from "canvas-confetti";
import {
  Check,
  Building2,
  Lock,
  Copy,
  Loader2,
  AlertCircle,
  Info,
  WifiOff,
  BadgeCheck,
  Clock,
  Globe2,
} from "lucide-react";
import { Button } from "@/app/components/ui/button";
import { Input } from "@/app/components/ui/input";
import { Label } from "@/app/components/ui/label";
import ProfileVerificationFlow, {
  PROFILE_STEPS,
  type ProfileStep,
} from "@/app/verification/_components/ProfileVerificationFlow";
import SelfieCapture from "@/app/verification/_components/SelfieCapture";
import { useUserContextData } from "@/app/context/userData";
import Swal from "sweetalert2";
import { cn } from "@/lib/utils";
import { api, ApiError, fetchKycStatus } from "@/lib/kyc/api-client"; 
import { compressSelfie } from "@/lib/image-compress";
import type { KycStatus } from "@/lib/kyc/status";
import { getSafeVerificationRedirect } from "@/lib/kyc/routes";

// The SERVER decides which step is next (GET /api/verify/status).
// This component only renders it and never infers progress from client state.
type Step =
  | "loading"
  | ProfileStep
  | 1
  | 2
  | 3
  | "provisioning"
  | "success"
  | "review"
  | "region";

interface AccountDetails {
  accountNumber: string;
  accountName: string;
  bankName: string;
  provider: string;
  accountType: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const IdentityVerificationFlow = ({
  redirectTo,
}: {
  redirectTo?: string | null;
} = {}) => {
  const router = useRouter();
  const { userData, setUserData } = useUserContextData();
  const exitHref = getSafeVerificationRedirect(redirectTo) ?? "/dashboard";

  const [step, setStep] = useState<Step>("loading");
  const [kyc, setKyc] = useState<KycStatus | null>(null);
  // Steps this user actually has to do, fixed on first load. An existing customer sees "Step 1 of 1".
  type PlanKey = "identity" | "pin" | "business";
  const [plan, setPlan] = useState<PlanKey[] | null>(null);
  const legacyRef = useRef(false); // existing customer: verify only, no PIN / account creation
  const accountHydrationRef = useRef(false); // avoid re-fetching account details on every status refresh
  const totalSteps = plan?.length || 2;
  const stepKey: Record<number, PlanKey> = { 1: "identity", 2: "pin", 3: "business" };

  // Step 1: identity (BVN only)
  const [idNumber, setIdNumber] = useState("");
  const [selfie, setSelfie] = useState<string | null>(null);
  const [identityLoading, setIdentityLoading] = useState(false);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [verifiedName, setVerifiedName] = useState<string | null>(null);
  const [nameMatched, setNameMatched] = useState<boolean | null>(null);
  const [showNameConfirmation, setShowNameConfirmation] = useState(false);

  // Step 2: PIN
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinLoading, setPinLoading] = useState(false);

  // Step 3: CAC
  const [rcNumber, setRcNumber] = useState("");
  const [cacLoading, setCacLoading] = useState(false);
  const [cacError, setCacError] = useState<string | null>(null);
  const [verifiedBusinessName, setVerifiedBusinessName] = useState<string | null>(null);
  const [showBusinessConfirmation, setShowBusinessConfirmation] = useState(false);

  // Provisioning / success
  const [account, setAccount] = useState<AccountDetails | null>(null);
  const [copied, setCopied] = useState(false);
  const [activationChecking, setActivationChecking] = useState(false);

  // Network / retry
  const [networkError, setNetworkError] = useState<string | null>(null);
  const [retryAction, setRetryAction] = useState<(() => void) | null>(null);

  const refreshProfile = async () => {
    try {
      const res = await fetch("/api/user/me", {
        credentials: "include",
        headers: { "Cache-Control": "no-cache" },
      });
      if (res.ok) {
        const fresh = await res.json();
        if (fresh?.id) setUserData(fresh);
      }
    } catch {
      /* non-fatal */
    }
  };

  // A reload after provisioning lands here with no client-side account state.
  // Recover it from the profile cache, or from the alreadyProvisioned response.
  const hydrateAccount = async () => {
    if (account || legacyRef.current || accountHydrationRef.current) return;

    if (userData?.bankAccountNumber) {
      setAccount({
        accountNumber: userData.bankAccountNumber,
        accountName: userData.bankAccountName || "",
        bankName: userData.bankName || "",
        provider: "nomba",
        accountType:
          userData.purpose === "business" ? "business" : "personal",
      });
      return;
    }

    accountHydrationRef.current = true;
    try {
      const data = await api("/api/verify/provision-account", {
        method: "POST",
        body: "{}",
        timeoutMs: 60_000,
      });
      const acc = data?.account;
      if (!acc?.accountNumber) {
        throw new ApiError(
          0,
          "MISSING_ACCOUNT",
          "We couldn't load your account details. Please tap retry.",
          true,
        );
      }
      setAccount({
        accountNumber: acc.accountNumber,
        accountName: acc.accountName || "",
        bankName: acc.bankName || "",
        provider: data.provider || "nomba",
        accountType:
          data.accountType || (userData?.purpose === "business" ? "business" : "personal"),
      });
    } catch (e) {
      accountHydrationRef.current = false;
      const err = e as ApiError;
      setNetworkError(err.message || "We couldn't load your account details.");
      setRetryAction(() => hydrateAccount);
    }
  };

  const applyStatus = (s: KycStatus) => {
    setKyc(s);
    if (s.legacy) legacyRef.current = true;
    setPlan(
      (p) =>
        p ??
        (["identity", "pin", "business"] as PlanKey[]).filter(
          (k) => s.steps[k] === "todo" || s.steps[k] === "locked",
        ),
    );
    if (s.complete && s.steps.identity === "done") {
      // Legacy users have no wallet-creation step; show the toast once and
      // keep them on the page. They leave via "Go now instead".
      if (legacyRef.current) {
        Swal.fire({
          icon: "success",
          title: "Identity verified",
          text: "Your account is all set.",
          timer: 1800,
          showConfirmButton: false,
        });
      }
      // Restore the account card on reload for users who were provisioned here.
      if (!legacyRef.current) void hydrateAccount();
      // If we're already on the success card, do nothing — the card stays.
      if (step === "success") return;
      // For legacy users (and anyone who lands here without seeing the card),
      // show a minimal confirmation instead of auto-navigating away.
      setStep("success");
      return;
    }
    if (s.blocked === "region") return setStep("region");
    if (s.steps.identity === "review") return setStep("review");
    if (s.next && (PROFILE_STEPS as readonly string[]).includes(s.next)) {
      return setStep(s.next as ProfileStep);
    }
    if (s.next === "identity") return setStep(1);
    if (s.next === "pin") return setStep(2);
    if (s.next === "business") return setStep(3);
    if (s.next === "account") {
      // Safety net: existing users must never be provisioned again.
      if (s.legacy) return setStep("success");
      return void runProvisioning();
    }
    // Unknown state — surface an error instead of falsely claiming success.
    setNetworkError(
      "We couldn't determine your next verification step. Please refresh and try again.",
    );
  };
  const loadStatus = async () => {
    setNetworkError(null);
    try {
      applyStatus(await fetchKycStatus());
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "SESSION_EXPIRED") {
        router.replace("/auth/login");
        return;
      }
      setNetworkError(err.message);
      setRetryAction(() => loadStatus);
    }
  };

  // Runs ONCE on mount. (Not on userData changes: that caused the skipped confirmation screen.)
  useEffect(() => {
    void loadStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Refresh the profile after success, but NEVER navigate away.
  // The user leaves only through an explicit button.
  useEffect(() => {
    if (step !== "success") return;
    void refreshProfile();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const retryable = (err: ApiError, again: () => void) => {
    if (err.code === "NETWORK" || err.retryable) {
      setNetworkError(err.message);
      setRetryAction(() => again);
      return true;
    }
    return false;
  };

  // ─── Step 1: identity ───
  const handleVerifyIdentity = async () => {
    setIdentityError(null);
    setNetworkError(null);
    if (!/^\d{11}$/.test(idNumber)) {
      setIdentityError("BVN must be exactly 11 digits.");
      return;
    }
    if (!selfie) {
      setIdentityError("Please take a selfie first.");
      return;
    }

    setIdentityLoading(true);
    try {
      const data = await api("/api/verify/identity", {
        method: "POST",
        body: JSON.stringify({ idType: "bvn", idNumber, imageBase64: selfie }),
        timeoutMs: 60_000, // no automatic retry: the server charges per provider call
      });
      setVerifiedName(data.verifiedName);
      setNameMatched(data.nameMatched ?? true);
      setShowNameConfirmation(true);
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "UNDER_REVIEW" || err.code === "NEEDS_REVIEW") {
        setStep("review");
      } else if (err.code === "REGION_UNSUPPORTED") {
        setStep("region");
      } else if (!retryable(err, handleVerifyIdentity)) {
        setIdentityError(err.message);
        if (err.code === "LIVENESS_FAILED" || err.code === "FACE_MISMATCH") setSelfie(null); // force a retake
      }
    } finally {
      setIdentityLoading(false);
    }
  };

  const handleNameConfirmed = async () => {
    setShowNameConfirmation(false);
    setUserData({
      ...userData,
      bvnVerification: "verified",
      identityVerified: true,
      ...(legacyRef.current ? { verificationCompleted: true } : { fullName: verifiedName }),
    });
    try {
      applyStatus(await fetchKycStatus());
    } catch {
      setStep(2); // identity is done on the server; PIN is always next
    }
  };

  // ─── Step 2: PIN ───
  const handleSavePin = async () => {
    setPinError(null);
    setNetworkError(null);
    if (!/^\d{4}$/.test(pin)) return setPinError("PIN must be exactly 4 digits");
    if (pin !== confirmPin) return setPinError("PINs do not match");

    setPinLoading(true);
    try {
      await api("/api/verify/pin", { method: "POST", body: JSON.stringify({ pin, confirmPin }) });
      setUserData({ ...userData, pinSet: true });
      applyStatus(await fetchKycStatus());
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "PIN_ALREADY_SET") {
        void loadStatus();
      } else if (!retryable(err, handleSavePin)) {
        setPinError(err.message);
      }
    } finally {
      setPinLoading(false);
    }
  };

  // ─── Step 3: CAC ───
  const handleVerifyCAC = async () => {
    setCacError(null);
    setNetworkError(null);
    if (!rcNumber.trim()) return setCacError("Enter your CAC number");

    setCacLoading(true);
    try {
      const data = await api("/api/verify/business-cac", {
        method: "POST",
        body: JSON.stringify({ rcNumber: rcNumber.trim() }),
        timeoutMs: 60_000,
      });
      setVerifiedBusinessName(data.verifiedBusinessName || null);
      setShowBusinessConfirmation(true);
    } catch (e) {
      const err = e as ApiError;
      if (!retryable(err, handleVerifyCAC)) {
        setCacError(err.message);
        if (err.code === "RATE_LIMITED") {
          Swal.fire({
            icon: "warning",
            title: "Too many attempts",
            text: err.message,
            confirmButtonColor: "#FDC020",
          });
        }
      }
    } finally {
      setCacLoading(false);
    }
  };

  // Existing business account without a CAC number
  const handleNotRegistered = async () => {
    const ok = await Swal.fire({
      icon: "question",
      title: "Not CAC-registered?",
      text: "Your account stays active as a standard business account, with extra review on large transactions. You can add a CAC number later.",
      showCancelButton: true,
      confirmButtonText: "Yes, not registered",
      cancelButtonText: "Cancel",
      confirmButtonColor: "#FDC020",
    });
    if (!ok.isConfirmed) return;
    setCacError(null);
    setCacLoading(true);
    try {
      await api("/api/verify/business-cac", {
        method: "POST",
        body: JSON.stringify({ notRegistered: true }),
      });
      applyStatus(await fetchKycStatus());
    } catch (e) {
      const err = e as ApiError;
      if (!retryable(err, handleNotRegistered)) setCacError(err.message);
    } finally {
      setCacLoading(false);
    }
  };

  const handleBusinessConfirmed = async () => {
    setShowBusinessConfirmation(false);
    try {
      applyStatus(await fetchKycStatus());
    } catch {
      // Existing users already have an account — never provision again.
      if (legacyRef.current) void loadStatus();
      else void runProvisioning();
    }
  };

  // ─── Provisioning (polls while another request is creating the account) ───
  const runProvisioning = async () => {
    setStep("provisioning");
    setNetworkError(null);
    try {
      let data: any = null;
      for (let i = 0; i < 15 && !data; i++) {
        try {
          data = await api("/api/verify/provision-account", {
            method: "POST",
            body: "{}",
            timeoutMs: 60_000,
          });
        } catch (e) {
          if (e instanceof ApiError && e.code === "IN_PROGRESS") {
            await sleep(2000);
            continue;
          }
          throw e;
        }
      }
      if (!data) {
        throw new ApiError(0, "TIMEOUT", "This is taking longer than usual. Tap retry.", true);
      }

      setAccount({
        accountNumber: data.account.accountNumber,
        accountName: data.account.accountName,
        bankName: data.account.bankName,
        provider: data.provider,
        accountType: data.accountType,
      });
      setUserData({ ...userData, ...(data.updates || {}) });
      triggerConfetti();
      setStep("success");
    } catch (e) {
      const err = e as ApiError;
      if (err.step === "identity") return setStep(1);
      if (err.step === "pin") return setStep(2);
      if (err.step === "business") return setStep(3);
      if (err.code === "ACCOUNT_EXISTS") return void loadStatus();
      if (retryable(err, runProvisioning)) return;
      Swal.fire({
        icon: "error",
        title: "Account Creation Failed",
        text: err.message,
        confirmButtonColor: "#FDC020",
      });
      void loadStatus();
    }
  };

  const triggerConfetti = () => {
    const end = Date.now() + 1500;
    const colors = ["#00B64F", "#FDC020", "#191919", "#FFFFFF"];
    const frame = () => {
      confetti({ particleCount: 3, angle: 60, spread: 55, origin: { x: 0 }, colors });
      confetti({ particleCount: 3, angle: 120, spread: 55, origin: { x: 1 }, colors });
      if (Date.now() < end) requestAnimationFrame(frame);
    };
    frame();
  };

  const handleCopy = async () => {
    if (!account) return;
    try {
      await navigator.clipboard.writeText(account.accountNumber);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* ignore */
    }
  };

  const handleActivationCheck = async () => {
    if (activationChecking) return;
    setActivationChecking(true);
    try {
      const res = await fetch("/api/activate-account", {
        method: "POST",
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));

      const status = await fetchKycStatus();
      setKyc(status);

      if (status.activationPaid || data?.activation?.activated) {
        await refreshProfile();
        await Swal.fire({
          icon: "success",
          title: "Account activated",
          text: "Your business account is now active.",
          timer: 1800,
          showConfirmButton: false,
        });
        return;
      }

      await Swal.fire({
        icon: "info",
        title: "Not yet",
        text:
          data?.activation?.reason ||
          data?.error ||
          "We haven't seen your deposit yet. If you just paid, wait a minute and try again.",
        confirmButtonColor: "#FDC020",
      });
    } catch {
      await Swal.fire({
        icon: "warning",
        title: "Couldn't check",
        text: "Please try again in a moment.",
        confirmButtonColor: "#FDC020",
      });
    } finally {
      setActivationChecking(false);
    }
  };

  const stepNumber =
    typeof step === "number"
      ? Math.max(1, (plan?.indexOf(stepKey[step]) ?? step - 1) + 1)
      : totalSteps;

  const moreAfterPin = kyc?.steps.business === "todo" || kyc?.steps.business === "locked";
  const pinLabel = moreAfterPin
    ? "Continue"
    : kyc?.steps.account === "done"
      ? "Finish"
      : "Finish & Create Account";
  const pct = (stepNumber / totalSteps) * 100;

  const errorBox = (msg: string) => (
    <div className="flex items-start gap-2 p-3 rounded-lg bg-red-500/10 border border-red-500/30">
      <AlertCircle className="h-4 w-4 text-red-500 flex-shrink-0 mt-0.5" />
      <p className="text-sm text-red-600 dark:text-red-400">{msg}</p>
    </div>
  );

  const primaryBtn =
    "w-full h-14 squircle-md text-base font-semibold bg-(--color-accent-yellow) text-(--color-ink) hover:opacity-90 disabled:opacity-50 cursor-pointer";

  return (
    <div className="space-y-10">
      {typeof step === "number" && (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-sm">
            <span className="font-semibold text-(--color-accent-yellow) uppercase tracking-widest text-xs">
              Step {stepNumber} of {totalSteps}
            </span>
            <span className="text-(--text-secondary) tabular-nums">
              {stepNumber} / {totalSteps}
            </span>
          </div>
          <div className="h-2 w-full bg-(--bg-secondary) rounded-full overflow-hidden">
            <div
              className="h-full bg-(--color-accent-yellow) rounded-full transition-all duration-500"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}

      {networkError && (
        <div className="flex items-start gap-3 p-4 rounded-lg bg-(--color-accent-yellow)/10 border border-(--color-accent-yellow)/30">
          <WifiOff className="h-5 w-5 text-(--color-accent-yellow) flex-shrink-0 mt-0.5" />
          <div className="flex-1">
            <p className="text-sm text-(--text-primary) font-medium mb-2">{networkError}</p>
            {retryAction && (
              <button
                onClick={() => {
                  const fn = retryAction;
                  setNetworkError(null);
                  setRetryAction(null);
                  fn();
                }}
                className="text-sm font-semibold text-(--color-accent-yellow) hover:underline cursor-pointer"
              >
                Try again
              </button>
            )}
          </div>
        </div>
      )}

      {kyc?.mode === "mock" && step === 1 && (
        <div className="p-4 rounded-lg bg-purple-500/10 border border-purple-500/30 text-sm text-(--text-primary) space-y-1">
          <p className="font-semibold">TEST MODE: no real verification happens.</p>
          <p>
            Success: <code>22222222222</code> · Name mismatch: <code>22222222223</code> · Face mismatch:{" "}
            <code>22222222224</code> · Invalid BVN: <code>22222222225</code> · Provider down:{" "}
            <code>22222222226</code> · Liveness fail: <code>22222222227</code>
          </p>
        </div>
      )}

      {/* LOADING */}
      {step === "loading" && !networkError && (
        <div className="flex justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-(--color-accent-yellow)" />
        </div>
      )}

      {/* PROFILE STEPS — each answer saved on its own, then status refetched */}
      {(PROFILE_STEPS as readonly string[]).includes(step as string) && (
        <ProfileVerificationFlow
          step={step as ProfileStep}
          skipBusiness={kyc?.steps.profile_business === "skipped"}
          onSaved={() => void loadStatus()}
        />
      )}

      {/* REGION (BVN is Nigeria-only) */}
      {step === "region" && (
        <div className="text-center space-y-4 py-12">
          <div className="mx-auto h-16 w-16 rounded-full bg-(--color-accent-yellow)/20 flex items-center justify-center">
            <Globe2 className="h-8 w-8 text-(--color-accent-yellow)" />
          </div>
          <h1 className="text-3xl font-bold text-(--text-primary)">Coming soon to your region</h1>
          <p className="text-(--text-secondary) max-w-md mx-auto">
            Account verification currently needs a Nigerian BVN. Invoicing, bookkeeping and the other
            business tools are available to you now.
          </p>
          <Button onClick={() => router.push(exitHref)} className={primaryBtn}>
            Go to dashboard
          </Button>
        </div>
      )}

      {/* UNDER REVIEW */}
      {step === "review" && (
        <div className="text-center space-y-4 py-12">
          <div className="mx-auto h-16 w-16 rounded-full bg-(--color-accent-yellow)/20 flex items-center justify-center">
            <Clock className="h-8 w-8 text-(--color-accent-yellow)" />
          </div>
          <h1 className="text-3xl font-bold text-(--text-primary)">We&apos;re reviewing your details</h1>
          <p className="text-(--text-secondary) max-w-md mx-auto">
            The name on your BVN differs a lot from the name you signed up with, so our team is taking a
            quick look. We&apos;ll email you as soon as it&apos;s done.
          </p>
          <Button
            onClick={() => router.push(exitHref)}
            variant="outline"
            className="w-full h-12 squircle-md text-sm font-medium border-(--border-color) text-(--text-primary) hover:bg-(--bg-secondary) cursor-pointer"
          >
            Back to dashboard
          </Button>
        </div>
      )}

      {/* STEP 1: IDENTITY */}
      {step === 1 && !showNameConfirmation && (
        <div className="space-y-8">
          <div className="space-y-3">
            <h1 className="text-4xl sm:text-5xl font-bold leading-[1.05] text-(--text-primary)">
              {legacyRef.current ? "Re-verify your identity" : "Verify your identity"}
            </h1>
            <p className="text-lg text-(--text-secondary) max-w-xl">
              {legacyRef.current
                ? "We're upgrading account security. Your account, balance and history stay exactly as they are. Enter your BVN and take a live selfie to re-verify."
                : "Enter your BVN and take a live selfie. We'll match your face to the photo on file."}
            </p>
          </div>

          <div className="squircle-lg bg-(--bg-primary) border border-(--border-color) p-6 sm:p-8 shadow-[var(--shadow-soft)] space-y-6">
            <div className="space-y-2">
              <Label htmlFor="idNumber" className="text-(--text-primary)">
                BVN Number
              </Label>
              <Input
                id="idNumber"
                inputMode="numeric"
                maxLength={11}
                value={idNumber}
                onChange={(e) => {
                  setIdNumber(e.target.value.replace(/\D/g, ""));
                  setIdentityError(null);
                }}
                placeholder="Enter 11 digits"
                disabled={identityLoading}
                className="h-14 squircle-md px-5 text-base tracking-widest border-(--border-color) bg-(--bg-secondary) text-(--text-primary)"
              />
              <p className="text-xs text-(--text-secondary)">Dial *565*0# on your registered phone to see your BVN.</p>
            </div>

            <div className="space-y-2">
              <Label className="text-(--text-primary)">Selfie</Label>
              <SelfieCapture
                onCapture={async (d: string) => setSelfie(await compressSelfie(d).catch(() => d))}
                onClear={() => setSelfie(null)}
                disabled={identityLoading}
                cameraEnabled={idNumber.length === 11}
                disabledHint="Enter your 11-digit BVN above to enable the camera."
              />
            </div>

            <div className="flex items-start gap-2 p-3 rounded-lg bg-(--color-accent-yellow)/10 border border-(--color-accent-yellow)/30">
              <Info className="h-4 w-4 text-(--color-accent-yellow) flex-shrink-0 mt-0.5" />
              <p className="text-sm text-(--text-primary)">
                Use good lighting, face the camera and take the selfie live. Photos of screens or printed
                photos are rejected.
              </p>
            </div>

            {identityError && errorBox(identityError)}

            <Button
              onClick={handleVerifyIdentity}
              disabled={identityLoading || idNumber.length !== 11 || !selfie}
              className={primaryBtn}
            >
              {identityLoading ? (
                <>
                  <Loader2 className="h-5 w-5 mr-2 animate-spin" />
                  Verifying your identity...
                </>
              ) : (
                "Verify Identity"
              )}
            </Button>
          </div>
        </div>
      )}

      {/* STEP 1: NAME CONFIRMATION */}
      {step === 1 && showNameConfirmation && (
        <div className="space-y-8">
          <div className="space-y-3 text-center">
            <div className="mx-auto h-20 w-20 rounded-full bg-(--color-lemon-green)/20 flex items-center justify-center">
              <BadgeCheck className="h-10 w-10 text-(--color-lemon-green)" strokeWidth={3} />
            </div>
            <h1 className="text-4xl sm:text-5xl font-bold leading-[1.05] text-(--text-primary)">
              Identity verified
            </h1>
            <p className="text-lg text-(--text-secondary) max-w-xl mx-auto">
              Here&apos;s the name on record. This is how your name will appear across Zidwell.
            </p>
          </div>

          <div className="squircle-lg bg-(--bg-primary) border-2 border-(--color-lemon-green)/40 p-6 sm:p-8 space-y-5">
            <div className="space-y-1">
              <p className="text-sm font-medium text-(--text-secondary)">Verified Name</p>
              <p className="text-2xl font-bold text-(--text-primary) tracking-tight">{verifiedName}</p>
            </div>
            {nameMatched === false && (
              <div className="flex items-start gap-2 p-3 rounded-lg bg-(--color-accent-yellow)/10 border border-(--color-accent-yellow)/30">
                <AlertCircle className="h-4 w-4 text-(--color-accent-yellow) flex-shrink-0 mt-0.5" />
                <p className="text-sm text-(--text-primary)">
                  The name on your BVN is slightly different from the name on your account.{" "}
                  {legacyRef.current
                    ? "Your account name will not change."
                    : "Your account will use the BVN-verified name above."}
                </p>
              </div>
            )}
          </div>

          <Button onClick={handleNameConfirmed} className={primaryBtn}>
            Continue
          </Button>
        </div>
      )}

      {/* STEP 2: PIN */}
      {step === 2 && (
        <div className="space-y-8">
          <div className="space-y-3">
            <h1 className="text-4xl sm:text-5xl font-bold leading-[1.05] text-(--text-primary)">
              Create your transaction PIN
            </h1>
            <p className="text-lg text-(--text-secondary) max-w-xl">
              You&apos;ll use this 4-digit PIN to authorize withdrawals and payments. Don&apos;t share it
              with anyone.
            </p>
          </div>

          <div className="squircle-lg bg-(--bg-primary) border border-(--border-color) p-6 sm:p-8 shadow-[var(--shadow-soft)] space-y-5">
            <div className="flex items-start gap-4">
              <div className="h-12 w-12 squircle-md bg-(--color-accent-yellow)/20 flex items-center justify-center flex-shrink-0">
                <Lock className="h-6 w-6 text-(--color-accent-yellow)" />
              </div>
              <div>
                <h3 className="font-semibold text-(--text-primary)">Keep it memorable but private</h3>
                <p className="text-sm text-(--text-secondary) mt-1">Avoid 1234, 0000, or your birth year.</p>
              </div>
            </div>

            <div className="space-y-4">
              {[
                { label: "Transaction PIN", value: pin, set: setPin },
                { label: "Confirm PIN", value: confirmPin, set: setConfirmPin },
              ].map((f) => (
                <div key={f.label} className="space-y-2">
                  <Label className="text-(--text-primary)">{f.label}</Label>
                  <Input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    placeholder="••••"
                    value={f.value}
                    onChange={(e) => f.set(e.target.value.replace(/\D/g, ""))}
                    disabled={pinLoading}
                    className="h-14 squircle-md px-5 text-base tracking-[0.5em] text-center border-(--border-color) bg-(--bg-secondary) text-(--text-primary)"
                  />
                </div>
              ))}
            </div>

            {pinError && errorBox(pinError)}

            <Button
              onClick={handleSavePin}
              disabled={pinLoading || pin.length !== 4 || confirmPin.length !== 4}
              className={primaryBtn}
            >
              {pinLoading ? (
                <>
                  <Loader2 className="h-5 w-5 mr-2 animate-spin" />
                  Saving...
                </>
              ) : (
                pinLabel
              )}
            </Button>
          </div>
        </div>
      )}

      {/* STEP 3: CAC */}
      {step === 3 && !showBusinessConfirmation && (
        <div className="space-y-8">
          <div className="space-y-3">
            <h1 className="text-4xl sm:text-5xl font-bold leading-[1.05] text-(--text-primary)">
              Verify your business
            </h1>
            <p className="text-lg text-(--text-secondary) max-w-xl">
              Enter your CAC registration number to verify your business.
            </p>
          </div>

          <div className="squircle-lg bg-(--bg-primary) border border-(--border-color) p-6 sm:p-8 shadow-[var(--shadow-soft)] space-y-5">
            <div className="flex items-start gap-4">
              <div className="h-12 w-12 squircle-md bg-(--color-accent-yellow)/20 flex items-center justify-center flex-shrink-0">
                <Building2 className="h-6 w-6 text-(--color-accent-yellow)" />
              </div>
              <div>
                <h3 className="font-semibold text-(--text-primary)">CAC number</h3>
                <p className="text-sm text-(--text-secondary) mt-1">
                  Found on your CAC certificate, e.g. RC1234567 or BN1234567.
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <Label className="text-(--text-primary)">CAC Number</Label>
              <Input
                placeholder="RC1234567"
                value={rcNumber}
                onChange={(e) => setRcNumber(e.target.value.toUpperCase())}
                disabled={cacLoading}
                className="h-14 squircle-md px-5 text-base border-(--border-color) bg-(--bg-secondary) text-(--text-primary)"
              />
            </div>

            {cacError && errorBox(cacError)}

            <Button onClick={handleVerifyCAC} disabled={cacLoading || !rcNumber.trim()} className={primaryBtn}>
              {cacLoading ? (
                <>
                  <Loader2 className="h-5 w-5 mr-2 animate-spin" />
                  Verifying CAC...
                </>
              ) : (
                "Verify Business"
              )}
            </Button>

            {kyc?.canDeclareUnregistered && (
              <button
                type="button"
                onClick={handleNotRegistered}
                disabled={cacLoading}
                className="w-full text-sm font-medium text-(--text-secondary) hover:text-(--text-primary) underline underline-offset-2 cursor-pointer disabled:opacity-50"
              >
                My business is not CAC-registered
              </button>
            )}
          </div>
        </div>
      )}

      {/* STEP 3: BUSINESS CONFIRMATION */}
      {step === 3 && showBusinessConfirmation && (
        <div className="space-y-8">
          <div className="space-y-3 text-center">
            <div className="mx-auto h-20 w-20 rounded-full bg-(--color-lemon-green)/20 flex items-center justify-center">
              <BadgeCheck className="h-10 w-10 text-(--color-lemon-green)" strokeWidth={3} />
            </div>
            <h1 className="text-4xl sm:text-5xl font-bold leading-[1.05] text-(--text-primary)">
              Business verified
            </h1>
            <p className="text-lg text-(--text-secondary) max-w-xl mx-auto">
              Here&apos;s the company name on record. This is how your business name will appear across
              Zidwell.
            </p>
          </div>
          <div className="squircle-lg bg-(--bg-primary) border-2 border-(--color-lemon-green)/40 p-6 sm:p-8 space-y-5">
            <div className="space-y-1">
              <p className="text-sm font-medium text-(--text-secondary)">Verified Company Name</p>
              <p className="text-2xl font-bold text-(--text-primary) tracking-tight">
                {verifiedBusinessName}
              </p>
            </div>
          </div>
          <Button onClick={handleBusinessConfirmed} className={primaryBtn}>
            Continue
          </Button>
        </div>
      )}

      {/* PROVISIONING */}
      {step === "provisioning" && (
        <div className="text-center space-y-6 py-16">
          <div className="mx-auto h-16 w-16 rounded-full bg-(--color-accent-yellow)/20 flex items-center justify-center">
            <Loader2 className="h-8 w-8 animate-spin text-(--color-accent-yellow)" />
          </div>
          <div className="space-y-2">
            <h2 className="text-2xl font-bold text-(--text-primary)">Creating your account...</h2>
            <p className="text-(--text-secondary)">
              This takes a few seconds. Don&apos;t close this page.
            </p>
          </div>
        </div>
      )}

      {/* SUCCESS — NEW BUSINESS USER AWAITING ACTIVATION */}
      {step === "success" && account && kyc?.activationRequired && !kyc?.activationPaid && (
        <div className="space-y-8 text-center">
          <div className="mx-auto h-20 w-20 rounded-full bg-(--color-accent-yellow)/20 flex items-center justify-center">
            <BadgeCheck className="h-10 w-10 text-(--color-accent-yellow)" strokeWidth={3} />
          </div>
          <div className="space-y-2">
            <h1 className="text-4xl font-bold text-(--text-primary)">
              Almost there — activate your account
            </h1>
            <p className="text-lg text-(--text-secondary) max-w-xl mx-auto">
              Deposit{" "}
              <strong>
                ₦{(kyc?.activationMinDeposit ?? 2000).toLocaleString()} or more
              </strong>{" "}
              into the account below.{" "}
              <strong>
                ₦{(kyc?.activationFee ?? 1000).toLocaleString()} will be deducted; the
                rest stays in your wallet.
              </strong>
            </p>
          </div>

          <div className="squircle-lg bg-(--bg-primary) border border-(--border-color) p-6 sm:p-8 shadow-[var(--shadow-soft)] space-y-5 text-left">
            <div className="space-y-1">
              <p className="text-sm text-(--text-secondary) font-medium">Bank Name</p>
              <p className="text-lg font-semibold text-(--text-primary)">{account.bankName}</p>
            </div>
            <div className="space-y-1">
              <p className="text-sm text-(--text-secondary) font-medium">Account Name</p>
              <p className="text-lg font-semibold text-(--text-primary)">{account.accountName}</p>
            </div>
            <div className="space-y-2">
              <p className="text-sm text-(--text-secondary) font-medium">Account Number</p>
              <div className="flex items-center gap-3 flex-wrap">
                <p className="text-2xl font-bold tracking-widest text-(--text-primary)">
                  {account.accountNumber}
                </p>
                <button
                  onClick={handleCopy}
                  className={cn(
                    "h-10 px-4 squircle-md text-sm font-semibold flex items-center gap-2 transition-colors cursor-pointer",
                    copied
                      ? "bg-(--color-lemon-green) text-white"
                      : "bg-(--bg-secondary) text-(--text-primary) border border-(--border-color)",
                  )}
                >
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <Button
              onClick={handleActivationCheck}
              disabled={activationChecking}
              className={primaryBtn}
            >
              {activationChecking ? (
                <>
                  <Loader2 className="h-5 w-5 mr-2 animate-spin" />
                  Checking…
                </>
              ) : (
                "I've made the deposit"
              )}
            </Button>
            <Button
              onClick={() => router.push(exitHref)}
              variant="outline"
              className="w-full h-12 squircle-md text-sm font-medium border-(--border-color) text-(--text-primary) hover:bg-(--bg-secondary) cursor-pointer"
            >
              Go to dashboard instead
            </Button>
          </div>
        </div>
      )}

      {/* SUCCESS — ACCOUNT READY */}
      {step === "success" && account && (!kyc?.activationRequired || kyc?.activationPaid) && (
        <div className="space-y-8 text-center">
          <div className="mx-auto h-20 w-20 rounded-full bg-(--color-lemon-green)/20 flex items-center justify-center">
            <Check className="h-10 w-10 text-(--color-lemon-green)" strokeWidth={3} />
          </div>
          <div className="space-y-2">
            <h1 className="text-4xl font-bold text-(--text-primary)">You&apos;re verified!</h1>
            <p className="text-(--text-secondary)">Your Zidwell account is ready to use.</p>
          </div>

          <div className="squircle-lg bg-(--bg-primary) border border-(--border-color) p-6 sm:p-8 shadow-[var(--shadow-soft)] space-y-5 text-left">
            <div className="space-y-1">
              <p className="text-sm text-(--text-secondary) font-medium">Bank Name</p>
              <p className="text-lg font-semibold text-(--text-primary)">{account.bankName}</p>
            </div>
            <div className="space-y-1">
              <p className="text-sm text-(--text-secondary) font-medium">Account Name</p>
              <p className="text-lg font-semibold text-(--text-primary)">{account.accountName}</p>
            </div>
            <div className="space-y-2">
              <p className="text-sm text-(--text-secondary) font-medium">Account Number</p>
              <div className="flex items-center gap-3 flex-wrap">
                <p className="text-2xl font-bold tracking-widest text-(--text-primary)">
                  {account.accountNumber}
                </p>
                <button
                  onClick={handleCopy}
                  className={cn(
                    "h-10 px-4 squircle-md text-sm font-semibold flex items-center gap-2 transition-colors cursor-pointer",
                    copied
                      ? "bg-(--color-lemon-green) text-white"
                      : "bg-(--bg-secondary) text-(--text-primary) border border-(--border-color)",
                  )}
                >
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
            <div className="text-xs text-(--text-secondary) pt-2 border-t border-(--border-color)">
              Provider: <span className="font-semibold uppercase">{account.provider}</span>
              {" · "}Type:{" "}
              <span className="font-semibold capitalize">{account.accountType.replace(/_/g, " ")}</span>
            </div>
          </div>

          <Button
            onClick={() => router.push(exitHref)}
            className={primaryBtn}
          >
            Go to dashboard
          </Button>
        </div>
      )}

      {/* SUCCESS — LEGACY USER / NO NEW ACCOUNT. Never show this unless the
          server confirms identity is actually verified. */}
      {step === "success" && !account && kyc?.complete && kyc.steps.identity === "done" && (
        <div className="text-center space-y-6 py-12">
          <div className="mx-auto h-20 w-20 rounded-full bg-(--color-lemon-green)/20 flex items-center justify-center">
            <BadgeCheck className="h-10 w-10 text-(--color-lemon-green)" strokeWidth={3} />
          </div>
          <div className="space-y-2">
            <h1 className="text-4xl font-bold text-(--text-primary)">You&apos;re verified!</h1>
            <p className="text-(--text-secondary) max-w-md mx-auto">
              Your identity has been re-verified. Your account, balance and history are unchanged.
            </p>
          </div>
          <Button
            onClick={() => router.push(exitHref)}
            className={primaryBtn}
          >
            Go to dashboard
          </Button>
        </div>
      )}

      {/* Safety net: never render a blank success screen for an unfinished flow. */}
      {step === "success" &&
        !account &&
        (!kyc?.complete || kyc.steps.identity !== "done") &&
        !networkError && (
          <div className="text-center space-y-6 py-12">
            {errorBox("Verification isn't complete yet. Let's continue.")}
            <Button onClick={() => void loadStatus()} className={primaryBtn}>
              Check status again
            </Button>
          </div>
        )}
    </div>
  );
};

export default IdentityVerificationFlow;
