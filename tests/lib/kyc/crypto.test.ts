// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { decryptId, encryptId, hashId } from "@/lib/kyc/crypto";

const validKey = (seed: number) => Buffer.alloc(32, seed).toString("base64");
const ORIGINAL = {
  KYC_HASH_KEY: process.env.KYC_HASH_KEY,
  KYC_ENC_KEY: process.env.KYC_ENC_KEY,
};

beforeAll(() => {
  process.env.KYC_HASH_KEY = validKey(7);
  process.env.KYC_ENC_KEY = validKey(9);
});

afterAll(() => {
  process.env.KYC_HASH_KEY = ORIGINAL.KYC_HASH_KEY;
  process.env.KYC_ENC_KEY = ORIGINAL.KYC_ENC_KEY;
});

describe("hashId", () => {
  it("produces a deterministic 64-char hex digest", () => {
    const a = hashId("bvn", "12345678901");
    const b = hashId("bvn", "12345678901");

    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("differs when the value differs", () => {
    expect(hashId("bvn", "12345678901")).not.toBe(hashId("bvn", "12345678902"));
  });

  it("segregates BVN and NIN namespaces", () => {
    expect(hashId("bvn", "12345678901")).not.toBe(hashId("nin", "12345678901"));
  });
});

describe("encryptId / decryptId", () => {
  it("round-trips the value", () => {
    const plain = "12345678901";
    expect(decryptId(encryptId(plain))).toBe(plain);
  });

  it("round-trips unicode and long values", () => {
    const plain = "BVN-✓-".repeat(50);
    expect(decryptId(encryptId(plain))).toBe(plain);
  });

  it("emits iv.tag.ciphertext as base64 parts", () => {
    const parts = encryptId("12345678901").split(".");

    expect(parts).toHaveLength(3);
    expect(Buffer.from(parts[0], "base64")).toHaveLength(12);
    expect(Buffer.from(parts[1], "base64")).toHaveLength(16);
  });

  it("never produces the same ciphertext twice (random IV)", () => {
    expect(encryptId("12345678901")).not.toBe(encryptId("12345678901"));
  });

  it("rejects a tampered ciphertext", () => {
    const parts = encryptId("12345678901").split(".");
    const cipher = Buffer.from(parts[2], "base64");
    cipher[0] = cipher[0] ^ 0xff;
    const tampered = [parts[0], parts[1], cipher.toString("base64")].join(".");

    expect(() => decryptId(tampered)).toThrow();
  });
});

describe("key validation", () => {
  it("requires the hash key to be set", () => {
    const saved = process.env.KYC_HASH_KEY;
    delete process.env.KYC_HASH_KEY;

    expect(() => hashId("bvn", "12345678901")).toThrow(/KYC_HASH_KEY is not set/);

    process.env.KYC_HASH_KEY = saved;
  });

  it("requires exactly 32 bytes", () => {
    const saved = process.env.KYC_ENC_KEY;
    process.env.KYC_ENC_KEY = crypto.randomBytes(16).toString("base64");

    expect(() => encryptId("123")).toThrow(/must be 32 bytes/);

    process.env.KYC_ENC_KEY = saved;
  });
});
