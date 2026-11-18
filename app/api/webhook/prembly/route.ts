// app/api/webhook/prembly/route.ts
// Debug receiver for Prembly (Identitypass) webhook events.
//
// Purpose: make it observable what Prembly actually posts, without guessing.
// It logs the event to the server logs (Vercel → Deployments → Functions/Logs)
// and always answers 200 so Prembly does not retry while you are debugging.
//
// Point Prembly's dashboard webhook URL at:
//   https://<your-domain>/api/webhook/prembly
//
// If PREMBLY_WEBHOOK_SECRET is set, the request must carry the same value in
// `x-webhook-secret` (or `?secret=`). Leave it unset while debugging.
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

const TAG = "[webhook/prembly]";

/**
 * Replace images / huge base64 blobs so the log line stays readable and PII
 * (face photos, BVN images) never lands in the log.
 */
function redact(value: any, depth = 0): any {
  if (depth > 8) return "[max depth]";
  if (typeof value === "string") {
    if (/^data:image\//i.test(value)) return `[image data URL removed, ${value.length} chars]`;
    if (value.length > 600 && /^[A-Za-z0-9+/=\s]+$/.test(value)) {
      return `[base64 removed, ${value.length} chars]`;
    }
    if (value.length > 2000) return value.slice(0, 2000) + "…";
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        /image|base64|photo|selfie/i.test(k) ? "[image field removed]" : redact(v, depth + 1),
      ]),
    );
  }
  return value;
}

function summarize(payload: any) {
  return {
    event: payload?.event ?? payload?.event_type ?? payload?.type ?? payload?.webhook_event ?? null,
    status: payload?.status ?? payload?.data?.status ?? null,
    reference:
      payload?.reference ??
      payload?.verification?.reference ??
      payload?.data?.verification?.reference ??
      null,
    bvnLast4: String(payload?.bvn ?? payload?.data?.bvn ?? payload?.bvn_data?.bvn ?? "").slice(-4) || null,
    topKeys: payload && typeof payload === "object" ? Object.keys(payload) : [],
  };
}

export async function POST(req: NextRequest) {
  const expected = process.env.PREMBLY_WEBHOOK_SECRET;
  if (expected) {
    const provided =
      req.headers.get("x-webhook-secret") ??
      req.headers.get("x-prembly-signature") ??
      new URL(req.url).searchParams.get("secret");
    if (provided !== expected) {
      console.warn(`${TAG} ✖ rejected: bad secret`);
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  const rawBody = await req.text();
  let payload: any = null;
  try {
    payload = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    /* keep the raw text for the log */
  }

  const headers = Object.fromEntries(
    [...req.headers.entries()].filter(([k]) => !/authorization|cookie/i.test(k)),
  );

  console.log(`${TAG} ← received`, {
    method: "POST",
    bytes: rawBody.length,
    headers,
    summary: payload ? summarize(payload) : null,
  });

  if (payload) {
    const dump = JSON.stringify(redact(payload), null, 2);
    console.log(`${TAG} payload`, dump.length > 12_000 ? dump.slice(0, 12_000) + "\n…[truncated]" : dump);
  } else {
    console.log(`${TAG} raw (non-JSON)`, rawBody.slice(0, 2000));
  }

  // Always 200: a debug endpoint must not trigger provider retry storms.
  return NextResponse.json({ received: true });
}

export async function GET() {
  return NextResponse.json({
    ok: true,
    endpoint: "/api/webhook/prembly",
    secretConfigured: Boolean(process.env.PREMBLY_WEBHOOK_SECRET),
    hint: "Send a POST here from the Prembly dashboard, then read the server logs.",
  });
}
