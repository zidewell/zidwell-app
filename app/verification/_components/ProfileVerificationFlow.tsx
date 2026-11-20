// app/verification/_components/ProfileVerificationFlow.tsx
// The onboarding questions old accounts never answered, implemented as real
// verification steps. Every step is saved on its own through
// POST /api/verify/profile with a `section`, then the parent re-reads
// GET /api/verify/status — exactly how identity / PIN / CAC work.

"use client";

import { useState, type ReactNode } from "react";
import {
  AlertCircle,
  Loader2,
} from "lucide-react";
import { Button } from "@/app/components/ui/button";
import { Input } from "@/app/components/ui/input";
import { Label } from "@/app/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/app/components/ui/select";
import { api, ApiError } from "@/lib/kyc/api-client";
import { cn } from "@/lib/utils";
import {
  PURPOSES,
  BUSINESS_TYPES,
  TEAM_SIZES,
  HEARD_FROM,
  ATTRACTIONS,
} from "@/lib/kyc/profile-options";

export const PROFILE_STEPS = [
  "profile_region",
  "profile_purpose",
  "profile_business",
  "profile_preferences",
] as const;
export type ProfileStep = (typeof PROFILE_STEPS)[number];

interface ProfileVerificationFlowProps {
  step: ProfileStep;
  // Server says the business step doesn't apply (personal account).
  skipBusiness?: boolean;
  // Called after a successful save so the server can choose the next step.
  onSaved: () => void;
}

const ProfileVerificationFlow = ({
  step,
  skipBusiness = false,
  onSaved,
}: ProfileVerificationFlowProps) => {
  const [form, setForm] = useState({
    region: "nigeria" as "nigeria" | "outside",
    purpose: "" as "" | "personal" | "business",
    heardFrom: "",
    attractions: [] as string[],
    isBusinessRegistered: null as boolean | null,
    businessName: "",
    businessType: "",
    teamSize: "",
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeSteps = PROFILE_STEPS.filter(
    (s) => s !== "profile_business" || (!skipBusiness && form.purpose !== "personal"),
  );
  const stepNumber = Math.max(1, activeSteps.indexOf(step) + 1);

  const primaryBtn =
    "w-full h-14 squircle-md text-base font-semibold bg-(--color-accent-yellow) text-(--color-ink) hover:opacity-90 disabled:opacity-50 cursor-pointer";

  const errorBox = (msg: string) => (
    <div className="flex items-start gap-2 p-3 rounded-lg bg-red-500/10 border border-red-500/30">
      <AlertCircle className="h-4 w-4 text-red-500 flex-shrink-0 mt-0.5" />
      <p className="text-sm text-red-600 dark:text-red-400">{msg}</p>
    </div>
  );

  const toggleAttraction = (value: string) =>
    setForm((p) => ({
      ...p,
      attractions: p.attractions.includes(value)
        ? p.attractions.filter((a) => a !== value)
        : [...p.attractions, value],
    }));

  const canSaveBusiness =
    form.isBusinessRegistered !== null &&
    form.businessType !== "" &&
    form.teamSize !== "" &&
    (form.isBusinessRegistered !== true || form.businessName.trim().length > 1);

  const payloadFor = (): Record<string, unknown> | null => {
    if (step === "profile_region") return { region: form.region };
    if (step === "profile_purpose") {
      return form.purpose ? { purpose: form.purpose } : null;
    }
    if (step === "profile_business") {
      if (!canSaveBusiness) return null;
      return {
        isBusinessRegistered: form.isBusinessRegistered,
        businessName: form.businessName,
        businessType: form.businessType,
        teamSize: form.teamSize,
      };
    }
    if (!form.heardFrom) return null;
    return { heardFrom: form.heardFrom, attractions: form.attractions };
  };

  const save = async () => {
    if (loading) return;
    const payload = payloadFor();
    if (!payload) {
      setError(
        step === "profile_purpose"
          ? "Choose personal or business."
          : step === "profile_business"
            ? "Complete your business details."
            : "Tell us how you heard about us.",
      );
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await api("/api/verify/profile", {
        method: "POST",
        body: JSON.stringify({ section: step.replace("profile_", ""), ...payload }),
      });
      onSaved();
    } catch (e) {
      const err = e as ApiError;
      setError(err.message);
      if (err.code === "NETWORK" || err.retryable) {
        setError(`${err.message} Tap “Save & continue” to try again.`);
      }
    } finally {
      setLoading(false);
    }
  };

  const shell = (title: string, description: string, body: ReactNode) => (
    <div className="space-y-8">
      <div className="space-y-4">
        <div className="flex items-center justify-between text-sm">
          <span className="font-semibold text-(--color-accent-yellow) uppercase tracking-widest text-xs">
            Profile setup · Step {stepNumber} of {activeSteps.length}
          </span>
          <span className="text-(--text-secondary) tabular-nums">
            {stepNumber} / {activeSteps.length}
          </span>
        </div>
        <div className="h-2 w-full bg-(--bg-secondary) rounded-full overflow-hidden">
          <div
            className="h-full bg-(--color-accent-yellow) rounded-full transition-all duration-500"
            style={{ width: `${(stepNumber / activeSteps.length) * 100}%` }}
          />
        </div>
        <div className="space-y-3 pt-2">
          <h1 className="text-4xl sm:text-5xl font-bold leading-[1.05] text-(--text-primary)">
            {title}
          </h1>
          <p className="text-lg text-(--text-secondary) max-w-xl">{description}</p>
        </div>
      </div>

      <div className="squircle-lg bg-(--bg-primary) border border-(--border-color) p-6 sm:p-8 shadow-[var(--shadow-soft)] space-y-6">
        {body}
        {error && errorBox(error)}
        <Button onClick={() => void save()} disabled={loading || !payloadFor()} className={primaryBtn}>
          {loading ? (
            <>
              <Loader2 className="h-5 w-5 mr-2 animate-spin" />
              Saving...
            </>
          ) : (
            "Save & continue"
          )}
        </Button>
      </div>
    </div>
  );

  if (step === "profile_region") {
    return shell(
      "Where are you based?",
      "This helps us show the right verification options for you.",
      <div className="space-y-3">
        <Label className="text-(--text-primary)">Region</Label>
        <div className="grid grid-cols-2 gap-3">
          {(["nigeria", "outside"] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setForm((p) => ({ ...p, region: r }))}
              className={cn(
                "h-12 squircle-md text-sm font-semibold border transition-colors cursor-pointer",
                form.region === r
                  ? "border-(--color-accent-yellow) bg-(--color-accent-yellow)/10 text-(--text-primary)"
                  : "border-(--border-color) bg-(--bg-secondary) text-(--text-secondary) hover:text-(--text-primary)",
              )}
            >
              {r === "nigeria" ? "Nigeria" : "Outside Nigeria"}
            </button>
          ))}
        </div>
        {form.region === "outside" && (
          <p className="text-xs text-(--text-secondary)">
            BVN verification is currently available in Nigeria only. You can still use the other
            business tools.
          </p>
        )}
      </div>,
    );
  }

  if (step === "profile_purpose") {
    return shell(
      "What do you use Zidwell for?",
      "Your answer decides which verification steps you'll see.",
      <div className="space-y-3">
        <Label className="text-(--text-primary)">Purpose</Label>
        <div className="grid grid-cols-2 gap-3">
          {PURPOSES.map((purpose) => (
            <button
              key={purpose}
              type="button"
              onClick={() =>
                setForm((p) => ({
                  ...p,
                  purpose,
                  ...(purpose === "personal"
                    ? {
                        isBusinessRegistered: null,
                        businessName: "",
                        businessType: "",
                        teamSize: "",
                      }
                    : {}),
                }))
              }
              className={cn(
                "h-12 squircle-md text-sm font-semibold border transition-colors cursor-pointer capitalize",
                form.purpose === purpose
                  ? "border-(--color-accent-yellow) bg-(--color-accent-yellow)/10 text-(--text-primary)"
                  : "border-(--border-color) bg-(--bg-secondary) text-(--text-secondary) hover:text-(--text-primary)",
              )}
            >
              {purpose}
            </button>
          ))}
        </div>
      </div>,
    );
  }

  if (step === "profile_business") {
    return shell(
      "Tell us about your business",
      "These details are saved before we continue with identity verification.",
      <div className="space-y-6">
        <div className="space-y-3">
          <Label className="text-(--text-primary)">Is your business CAC-registered?</Label>
          <div className="grid grid-cols-2 gap-3">
            {([true, false] as const).map((val) => (
              <button
                key={String(val)}
                type="button"
                onClick={() => setForm((p) => ({ ...p, isBusinessRegistered: val }))}
                className={cn(
                  "h-12 squircle-md text-sm font-semibold border transition-colors cursor-pointer",
                  form.isBusinessRegistered === val
                    ? "border-(--color-accent-yellow) bg-(--color-accent-yellow)/10 text-(--text-primary)"
                    : "border-(--border-color) bg-(--bg-secondary) text-(--text-secondary) hover:text-(--text-primary)",
                )}
              >
                {val ? "Yes" : "No"}
              </button>
            ))}
          </div>
        </div>

        {form.isBusinessRegistered === true && (
          <div className="space-y-2">
            <Label htmlFor="profileBusinessName" className="text-(--text-primary)">
              Business name (as on CAC certificate)
            </Label>
            <Input
              id="profileBusinessName"
              value={form.businessName}
              onChange={(e) => setForm((p) => ({ ...p, businessName: e.target.value }))}
              placeholder="e.g. Abbalolo Ventures"
              className="h-14 squircle-md px-5 text-base border-(--border-color) bg-(--bg-secondary) text-(--text-primary)"
            />
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label className="text-(--text-primary)">Business type</Label>
            <Select
              value={form.businessType}
              onValueChange={(v) => setForm((p) => ({ ...p, businessType: v }))}
            >
              <SelectTrigger className="h-14 squircle-md border-(--border-color) bg-(--bg-secondary) text-(--text-primary)">
                <SelectValue placeholder="Select type" />
              </SelectTrigger>
              <SelectContent>
                {BUSINESS_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {t}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label className="text-(--text-primary)">Team size</Label>
            <Select
              value={form.teamSize}
              onValueChange={(v) => setForm((p) => ({ ...p, teamSize: v }))}
            >
              <SelectTrigger className="h-14 squircle-md border-(--border-color) bg-(--bg-secondary) text-(--text-primary)">
                <SelectValue placeholder="Select size" />
              </SelectTrigger>
              <SelectContent>
                {TEAM_SIZES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {t}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>,
    );
  }

  return shell(
    "A couple of quick preferences",
    "This helps us understand how people find Zidwell.",
    <div className="space-y-6">
      <div className="space-y-2">
        <Label className="text-(--text-primary)">How did you hear about us?</Label>
        <Select
          value={form.heardFrom}
          onValueChange={(v) => setForm((p) => ({ ...p, heardFrom: v }))}
        >
          <SelectTrigger className="h-14 squircle-md border-(--border-color) bg-(--bg-secondary) text-(--text-primary)">
            <SelectValue placeholder="Select an option" />
          </SelectTrigger>
          <SelectContent>
            {HEARD_FROM.map((h) => (
              <SelectItem key={h} value={h}>
                {h}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-3">
        <Label className="text-(--text-primary)">What attracted you to Zidwell?</Label>
        <div className="flex flex-wrap gap-2">
          {ATTRACTIONS.map((a) => (
            <button
              key={a}
              type="button"
              onClick={() => toggleAttraction(a)}
              className={cn(
                "px-4 h-10 squircle-md text-sm font-medium border transition-colors cursor-pointer",
                form.attractions.includes(a)
                  ? "border-(--color-accent-yellow) bg-(--color-accent-yellow)/10 text-(--text-primary)"
                  : "border-(--border-color) bg-(--bg-secondary) text-(--text-secondary) hover:text-(--text-primary)",
              )}
            >
              {a}
            </button>
          ))}
        </div>
      </div>
    </div>,
  );
};

export default ProfileVerificationFlow;
