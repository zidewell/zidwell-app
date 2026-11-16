// app/components/ProfileStep.tsx
// "Complete your profile": the details the new signup collects and older accounts never gave us.
// Rendered by IdentityVerificationFlow as the first step when GET /api/verify/status says profile = todo.
"use client";

import { useState } from "react";
import { Check, Building2, User, AlertCircle, Loader2, Info } from "lucide-react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { cn } from "@/lib/utils";
import { api, ApiError } from "@/lib/kyc/api-client";
import { BUSINESS_TYPES, TEAM_SIZES, HEARD_FROM, ATTRACTIONS } from "@/lib/kyc/profile-options";

type Props = {
  prefill?: { businessName: string; isRegistered: boolean | null };
  onSaved: () => void | Promise<void>;
};

const Pill = ({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: React.ReactNode }) => (
  <button
    type="button"
    onClick={onClick}
    aria-pressed={selected}
    className={cn(
      "min-h-12 px-4 py-2 squircle-md border text-left text-sm font-medium transition-all cursor-pointer flex items-center justify-between gap-3",
      selected
        ? "border-(--color-accent-yellow) bg-(--color-accent-yellow)/5 text-(--text-primary)"
        : "border-(--border-color) bg-(--bg-primary) text-(--text-primary) hover:border-(--text-secondary)/40",
    )}
  >
    <span>{children}</span>
    {selected && <Check className="h-4 w-4 text-(--color-accent-yellow) shrink-0" strokeWidth={3} />}
  </button>
);

export default function ProfileStep({ prefill, onSaved }: Props) {
  const [purpose, setPurpose] = useState<"personal" | "business" | "">("");
  const [isRegistered, setIsRegistered] = useState<boolean | null>(prefill?.isRegistered ?? null);
  const [businessName, setBusinessName] = useState(prefill?.businessName ?? "");
  const [businessType, setBusinessType] = useState("");
  const [teamSize, setTeamSize] = useState("");
  const [heardFrom, setHeardFrom] = useState("");
  const [attractions, setAttractions] = useState<string[]>([]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isBusiness = purpose === "business";
  const canSubmit =
    purpose === "personal" ||
    (isBusiness &&
      isRegistered !== null &&
      businessType !== "" &&
      teamSize !== "" &&
      (isRegistered === false || businessName.trim().length > 1));

  const toggle = (a: string) =>
    setAttractions((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));

  const save = async () => {
    if (!canSubmit || loading) return;
    setError(null);
    setLoading(true);
    try {
      await api("/api/verify/profile", {
        method: "POST",
        body: JSON.stringify({
          purpose,
          heardFrom: heardFrom || undefined,
          attractions,
          ...(isBusiness
            ? { isBusinessRegistered: isRegistered, businessName: businessName.trim(), businessType, teamSize }
            : {}),
        }),
      });
      await onSaved();
    } catch (e) {
      setError((e as ApiError).message || "Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <h1 className="text-4xl sm:text-5xl font-bold leading-[1.05] text-(--text-primary)">
          Complete your profile
        </h1>
        <p className="text-lg text-(--text-secondary) max-w-xl">
          We&apos;ve upgraded Zidwell and need a few more details so we can set your account up correctly. Your
          balance and history are not affected.
        </p>
      </div>

      <div className="squircle-lg bg-(--bg-primary) border border-(--border-color) p-6 sm:p-8 shadow-[var(--shadow-soft)] space-y-8">
        {/* personal / business */}
        <div className="space-y-3">
          <Label className="text-base font-semibold text-(--text-primary)">What do you use Zidwell for?</Label>
          <div className="grid sm:grid-cols-2 gap-3">
            {(
              [
                { v: "personal", title: "Personal", Icon: User, text: "Personal finances, payments and savings" },
                { v: "business", title: "Business", Icon: Building2, text: "Run and grow a business" },
              ] as const
            ).map(({ v, title, Icon, text }) => (
              <button
                key={v}
                type="button"
                onClick={() => setPurpose(v)}
                aria-pressed={purpose === v}
                className={cn(
                  "p-4 squircle-md border text-left transition-all cursor-pointer flex items-start gap-3",
                  purpose === v
                    ? "border-(--color-accent-yellow) bg-(--color-accent-yellow)/5"
                    : "border-(--border-color) hover:border-(--text-secondary)/40",
                )}
              >
                <Icon className="h-6 w-6 text-(--color-accent-yellow) shrink-0 mt-0.5" />
                <span>
                  <span className="block font-semibold text-(--text-primary)">{title}</span>
                  <span className="block text-sm text-(--text-secondary)">{text}</span>
                </span>
              </button>
            ))}
          </div>
        </div>

        {/* business details */}
        {isBusiness && (
          <div className="space-y-6">
            <div className="space-y-3">
              <Label className="text-base font-semibold text-(--text-primary)">Is your business CAC-registered?</Label>
              <div className="grid sm:grid-cols-2 gap-3">
                <Pill selected={isRegistered === true} onClick={() => setIsRegistered(true)}>
                  Yes, I have a CAC number
                </Pill>
                <Pill selected={isRegistered === false} onClick={() => setIsRegistered(false)}>
                  No, not registered yet
                </Pill>
              </div>
              {isRegistered === false && (
                <div className="flex items-start gap-2 p-3 rounded-lg bg-(--color-accent-yellow)/10 border border-(--color-accent-yellow)/30">
                  <Info className="h-4 w-4 text-(--color-accent-yellow) shrink-0 mt-0.5" />
                  <p className="text-sm text-(--text-primary)">
                    No problem. Your account stays active as a standard business account, with extra review on large
                    transactions. You can add a CAC number later.
                  </p>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="businessName" className="text-base font-semibold text-(--text-primary)">
                Business name{" "}
                <span className="font-normal text-sm text-(--text-secondary)">
                  ({isRegistered === true ? "as on your CAC certificate" : "optional"})
                </span>
              </Label>
              <Input
                id="businessName"
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
                placeholder="e.g. Zidwell Technologies Ltd"
                disabled={loading}
                className="h-14 squircle-md px-5 text-base border-(--border-color) bg-(--bg-secondary) text-(--text-primary)"
              />
            </div>

            <div className="space-y-3">
              <Label className="text-base font-semibold text-(--text-primary)">What best describes your business?</Label>
              <div className="grid sm:grid-cols-2 gap-3">
                {BUSINESS_TYPES.map((t) => (
                  <Pill key={t} selected={businessType === t} onClick={() => setBusinessType(t)}>
                    {t}
                  </Pill>
                ))}
              </div>
            </div>

            <div className="space-y-3">
              <Label className="text-base font-semibold text-(--text-primary)">Team size</Label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {TEAM_SIZES.map((t) => (
                  <Pill key={t} selected={teamSize === t} onClick={() => setTeamSize(t)}>
                    {t}
                  </Pill>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* optional */}
        {purpose && (
          <div className="space-y-6 pt-2 border-t border-(--border-color)">
            <p className="text-sm text-(--text-secondary) pt-4">Optional: helps us serve you better.</p>

            <div className="space-y-3">
              <Label className="text-base font-semibold text-(--text-primary)">How did you hear about Zidwell?</Label>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {HEARD_FROM.map((h) => (
                  <Pill key={h} selected={heardFrom === h} onClick={() => setHeardFrom(heardFrom === h ? "" : h)}>
                    {h}
                  </Pill>
                ))}
              </div>
            </div>

            <div className="space-y-3">
              <Label className="text-base font-semibold text-(--text-primary)">What attracted you to Zidwell?</Label>
              <div className="grid sm:grid-cols-2 gap-2">
                {ATTRACTIONS.map((a) => (
                  <Pill key={a} selected={attractions.includes(a)} onClick={() => toggle(a)}>
                    {a}
                  </Pill>
                ))}
              </div>
            </div>
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 p-3 rounded-lg bg-red-500/10 border border-red-500/30">
            <AlertCircle className="h-4 w-4 text-red-500 shrink-0 mt-0.5" />
            <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
          </div>
        )}

        <Button
          onClick={save}
          disabled={!canSubmit || loading}
          className="w-full h-14 squircle-md text-base font-semibold bg-(--color-accent-yellow) text-(--color-ink) hover:opacity-90 disabled:opacity-50 cursor-pointer"
        >
          {loading ? (
            <>
              <Loader2 className="h-5 w-5 mr-2 animate-spin" />
              Saving...
            </>
          ) : (
            "Continue"
          )}
        </Button>
      </div>
    </div>
  );
}
