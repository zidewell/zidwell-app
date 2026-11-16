// lib/prembly.ts
import { kycMode } from "@/lib/kyc/mode";
import { mockLiveness, mockBvnWithFace, mockCac } from "@/lib/kyc/mock-providers";

const PREMBLY_BASE = "https://api.prembly.com";                         // CAC (existing path)
const PREMBLY_V1 = "https://api.prembly.com/api/v1/verification/api";   // documented v1 paths
const TIMEOUT_MS = 25_000;

// ─────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────
function stripImages(o: any): any {
  if (Array.isArray(o)) return o.map(stripImages);
  if (o && typeof o === "object") {
    return Object.fromEntries(
      Object.entries(o).map(([k, v]) =>
        /image|base64/i.test(k) ? [k, "[removed]"] : [k, stripImages(v)],
      ),
    );
  }
  return o;
}

const debug = (label: string, data?: any) => {
  if (process.env.NODE_ENV !== "production") {
    console.log(`[PREMBLY] ${label}`, data !== undefined ? stripImages(data) : "");
  }
};

type Posted =
  | { kind: "down"; message: string }
  | { kind: "response"; httpStatus: number; raw: any };

async function premblyPost(url: string, body: unknown): Promise<Posted> {
  const apiKey = process.env.PREMBLY_SECRET_KEY;
  if (!apiKey) return { kind: "down", message: "Prembly key not configured" };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let raw: any = null;
    try {
      raw = JSON.parse(text);
    } catch {
      /* non-JSON */
    }
    if (!raw || res.status >= 500) {
      return { kind: "down", message: `Prembly responded ${res.status}` };
    }
    return { kind: "response", httpStatus: res.status, raw };
  } catch (e: any) {
    return {
      kind: "down",
      message: e?.name === "AbortError" ? "Prembly timed out" : e?.message || "Network error",
    };
  } finally {
    clearTimeout(timer);
  }
}

// ─────────────────────────────────────────────────────────────
// CAC Basic verification
// ─────────────────────────────────────────────────────────────
export interface CACBasicParams {
  rcNumber: string;
  companyName?: string;
  companyType?: "RC" | "BN" | "IT" | "LP" | "LLP";
}

export interface CACBasicResult {
  ok: boolean;
  down?: boolean; // provider/network problem (not the user's fault)
  data?: any;
  verification?: { status: string; reference: string };
  error?: string;
  raw?: any;
}

export async function verifyCACBasic(params: CACBasicParams): Promise<CACBasicResult> {
  if (kycMode() === "mock") return mockCac(params.rcNumber) as CACBasicResult;

  const r = await premblyPost(`${PREMBLY_BASE}/verification/cac/basic`, {
    rc_number: params.rcNumber,
    company_name: params.companyName || undefined,
    company_type: params.companyType || "RC",
  });
  if (r.kind === "down") return { ok: false, down: true, error: r.message };

  const raw = r.raw;
  debug("CAC Basic response", raw);

  if (r.httpStatus >= 400) {
    return { ok: false, error: raw?.detail || raw?.message || "CAC verification failed", raw };
  }
  const statusOk =
    raw?.status === true ||
    raw?.verification?.status === "VERIFIED" ||
    raw?.response_code === "00";
  if (!statusOk) {
    return { ok: false, error: raw?.detail || "CAC verification unsuccessful", raw };
  }
  return { ok: true, data: raw?.data, verification: raw?.verification, raw };
}

// ─────────────────────────────────────────────────────────────
// Liveness (anti-spoofing)
// ─────────────────────────────────────────────────────────────
export async function checkLiveness(imageBase64: string, ctx: { bvn?: string } = {}) {
  if (kycMode() === "mock") return mockLiveness(ctx.bvn);

  const r = await premblyPost(`${PREMBLY_V1}/liveliness_check/`, { image: imageBase64 });
  if (r.kind === "down") {
    return { ok: false, down: true as const, percent: 0, error: r.message as string | undefined };
  }
  debug("liveness response", r.raw);

  const d = r.raw?.data ?? {};
  const ok =
    r.httpStatus === 200 && r.raw?.status === true && r.raw?.response_code === "00";
  const percent = Number(d.confidence_in_percentage ?? (Number(d.confidence) || 0) * 100);
  return {
    ok,
    down: false as const,
    percent: ok ? percent : 0,
    error: ok ? undefined : ("Liveness failed" as string | undefined),
  };
}

// ─────────────────────────────────────────────────────────────
// BVN + face match
// We NEVER depend on the provider echoing the BVN back (the sandbox often omits it):
// the BVN we store is the one the user typed, after the provider confirmed it.
// ─────────────────────────────────────────────────────────────
export async function verifyBVNWithFace(p: {
  number: string;
  imageBase64: string;
  signupName?: string | null; // used by mock mode only
}) {
  if (kycMode() === "mock") return mockBvnWithFace({ number: p.number, signupName: p.signupName });

  const r = await premblyPost(`${PREMBLY_V1}/bvn_w_face/`, {
    number: p.number,
    image: p.imageBase64,
  });
  if (r.kind === "down") return { ok: false, down: true as const, error: r.message };
  debug("bvn_w_face response", r.raw);

  const d = r.raw?.data ?? {};
  const face = d.face_data ?? {};

  // Tolerant of sandbox responses that omit optional blocks; strict about explicit failures.
  const vStatus = d.verification?.status ?? r.raw?.verification?.status;
  const code = r.raw?.response_code;
  const found =
    r.httpStatus === 200 &&
    r.raw?.status === true &&
    (code === undefined || code === "00") &&
    (vStatus === undefined || vStatus === "VERIFIED");

  const verifiedName = [d.firstName, d.middleName, d.lastName]
    .filter((s: any) => typeof s === "string" && s.trim())
    .map((s: string) => s.trim().toUpperCase())
    .join(" ");

  return {
    ok: found,
    down: false as const,
    faceMatched: found && face.status === true,
    // RAW provider value. Scale (0-1 or 0-100) is unconfirmed, so don't threshold on it blindly.
    faceConfidence: (typeof face.confidence === "number" ? face.confidence : null) as number | null,
    verifiedName,
    reference: (d.verification?.reference ?? r.raw?.verification?.reference ?? null) as string | null,
    data: stripImages(d), // photos removed
  };
}