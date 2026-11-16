// lib/kyc/crypto.ts
// Server-only. Generate keys with:  openssl rand -base64 32
//   KYC_HASH_KEY  -> HMAC key for the "one BVN = one account" hash
//   KYC_ENC_KEY   -> AES-256-GCM key for the stored BVN (use a DIFFERENT value)
import crypto from "crypto";

function key(name: string): Buffer {
  const raw = process.env[name];
  if (!raw) throw new Error(`${name} is not set`);
  const buf = Buffer.from(raw, "base64");
  if (buf.length !== 32) {
    throw new Error(`${name} must be 32 bytes, base64-encoded (openssl rand -base64 32)`);
  }
  return buf;
}

/** Deterministic and non-reversible. Used for duplicate detection. */
export function hashId(kind: "bvn" | "nin", value: string): string {
  return crypto
    .createHmac("sha256", key("KYC_HASH_KEY"))
    .update(`${kind}:${value}`)
    .digest("hex");
}

export function encryptId(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key("KYC_ENC_KEY"), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64")).join(".");
}

export function decryptId(payload: string): string {
  const [iv, tag, enc] = payload.split(".").map((p) => Buffer.from(p, "base64"));
  const d = crypto.createDecipheriv("aes-256-gcm", key("KYC_ENC_KEY"), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
}