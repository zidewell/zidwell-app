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
// Small coercion helpers. Prembly is inconsistent between API
// versions: the same field can be true / "true" / 1, or a number
// encoded as a string.
// ─────────────────────────────────────────────────────────────
function toBool(v: any): boolean | null {
  if (v === true || v === 1) return true;
  if (v === false || v === 0) return false;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (s === "true" || s === "1" || s === "yes" || s === "match" || s === "matched") return true;
    if (s === "false" || s === "0" || s === "no") return false;
  }
  return null;
}

function toNumberOrNull(v: any): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Prembly has shipped two response shapes for bvn_w_face:
 *
 *   v1/v2 docs: { status, detail, face_data: {status, message},
 *                 bvn_data: {firstName…}, verification: {status, reference} }
 *
 *   some accounts: { status, data: {firstName…}, face_data: {…}, verification: {…} }
 *
 * The face block is a SIBLING of the bio data, never nested inside it.
 * Reads must check both places or every verification looks like a mismatch.
 */
function extractFaceBlock(raw: any): { face: any; source: string } {
  const d = raw?.data ?? {};
  const candidates: Array<[string, any]> = [
    ["face_data", raw?.face_data],
    ["data.face_data", d?.face_data],
    ["faceData", raw?.faceData],
    ["data.faceData", d?.faceData],
    ["bvn_data.face_data", raw?.bvn_data?.face_data],
    ["face_match", raw?.face_match],
    ["data.face_match", d?.face_match],
    ["match", raw?.match],
    ["data.match", d?.match],
    ["data.verification.face_data", d?.verification?.face_data],
  ];
  for (const [source, value] of candidates) {
    if (value && typeof value === "object") return { face: value, source };
  }
  return { face: {}, source: "none" };
}

function extractBio(raw: any): any {
  const d = raw?.data ?? {};
  const b = raw?.bvn_data ?? {};
  // Merge without letting an empty string in bvn_data erase a real value in data.
  const merged: any = { ...d };
  for (const [k, v] of Object.entries(b)) {
    const current = merged[k];
    const incoming = typeof v === "string" ? v.trim() : v;
    const currentEmpty =
      current === undefined || current === null || String(current).trim() === "";
    if (incoming !== undefined && incoming !== null && incoming !== "" && currentEmpty) {
      merged[k] = v;
    }
  }
  return merged;
}

/** First non-blank string from the candidates, trimmed. */
function firstString(...values: any[]): string {
  for (const v of values) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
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

  const raw = r.raw ?? {};
  const bio = extractBio(raw);
  const { face, source: faceSource } = extractFaceBlock(raw);
  const verification = raw?.verification ?? raw?.data?.verification ?? {};

  const code = raw?.response_code;
  const vStatus = verification?.status;
  const providerStatus = toBool(raw?.status);

  // Tolerant of sandbox responses that omit optional blocks; strict about explicit failures.
  const found =
    r.httpStatus === 200 &&
    providerStatus !== false &&
    (code === undefined || String(code) === "00") &&
    (vStatus === undefined ||
      vStatus === "" ||
      ["VERIFIED", "SUCCESS", "COMPLETED"].includes(String(vStatus).toUpperCase()));

  const detail = String(raw?.detail ?? raw?.message ?? raw?.data?.detail ?? "");
  const faceStatus = toBool(face?.status ?? face?.match ?? face?.face_match ?? face?.verified);
  const faceMessage = String(face?.message ?? face?.detail ?? "");

  // "Face Match" is Prembly's documented success message; "Face Match Failed" /
  // "No Match" must not be read as a match.
  const messageSaysMatch =
    /face\s*match/i.test(faceMessage) && !/no\s*match|not\s*match|mismatch|fail/i.test(faceMessage);

  const faceMatched = found && (faceStatus === true || (faceStatus === null && messageSaysMatch));

  // Confidence is absent from the documented shape; support the variants when present.
  const faceConfidence = toNumberOrNull(
    face?.confidence ?? face?.match_score ?? face?.score ?? face?.similarity ?? face?.percentage,
  );

  const verifiedName = [
    firstString(bio.firstName, bio.first_name),
    firstString(bio.middleName, bio.middle_name),
    firstString(bio.lastName, bio.last_name),
  ]
    .filter(Boolean)
    .map((s) => s.toUpperCase())
    .join(" ");

  // Diagnostics: keys only (never PII/images) so a mismatch is debuggable from logs.
  if (!faceMatched) {
    console.warn("[PREMBLY] bvn_w_face no face match", {
      httpStatus: r.httpStatus,
      topKeys: Object.keys(raw),
      dataKeys: Object.keys(raw?.data ?? {}),
      bvnDataKeys: Object.keys(raw?.bvn_data ?? {}),
      faceSource,
      faceKeys: Object.keys(face ?? {}),
      faceStatus,
      faceMessage,
      detail,
      verifiedName,
    });
  }
  if (process.env.KYC_DEBUG === "true" || process.env.KYC_DEBUG === "1") {
    const dump = JSON.stringify(stripImages(raw));
    console.log("[PREMBLY] bvn_w_face raw", dump.length > 8000 ? dump.slice(0, 8000) + "…" : dump);
  }

  return {
    ok: found,
    down: false as const,
    faceMatched,
    // RAW provider value. Scale (0-1 or 0-100) is unconfirmed, so don't threshold on it blindly.
    faceConfidence,
    verifiedName,
    reference: (verification?.reference ?? raw?.reference ?? null) as string | null,
    faceSource,
    data: stripImages(bio), // photos removed
  };
}