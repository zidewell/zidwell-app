// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ORIGINAL_ENV = {
  PREMBLY_SECRET_KEY: process.env.PREMBLY_SECRET_KEY,
  KYC_MODE: process.env.KYC_MODE,
  KYC_DEBUG: process.env.KYC_DEBUG,
};

beforeAll(() => {
  process.env.PREMBLY_SECRET_KEY = "test-key";
  delete process.env.KYC_MODE; // live mode
  delete process.env.KYC_DEBUG;
});

afterAll(() => {
  for (const [k, v] of Object.entries(ORIGINAL_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

import { verifyBVNWithFace } from "@/lib/prembly";

function mockFetch(status: number, payload: any) {
  const fn = vi.fn().mockResolvedValue({
    status,
    text: async () => JSON.stringify(payload),
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

// The real return is a union (down vs verified); tests only inspect the
// verified branch after asserting ok/down, so keep the helper permissive.
const call = async (): Promise<any> =>
  verifyBVNWithFace({ number: "12345678901", imageBase64: "data:image/jpeg;base64,AAAA" });

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("verifyBVNWithFace — documented v1/v2 shape", () => {
  it("reads top-level face_data and bvn_data", async () => {
    mockFetch(200, {
      status: true,
      detail: "Verification Successfull",
      face_data: { status: true, message: "Face Match" },
      bvn_data: { firstName: "Ibrahim", middleName: "Abbalolo", lastName: "Lawal" },
      verification: { status: "VERIFIED", reference: "ref-123" },
    });

    const r = await call();

    expect(r.ok).toBe(true);
    expect(r.faceMatched).toBe(true);
    expect(r.verifiedName).toBe("IBRAHIM ABBALOLO LAWAL");
    expect(r.reference).toBe("ref-123");
  });

  it("survives a response with no confidence field", async () => {
    mockFetch(200, {
      status: true,
      face_data: { status: true, message: "Face Match" },
      bvn_data: { firstName: "Ada", lastName: "Obi" },
    });

    const r = await call();

    expect(r.faceMatched).toBe(true);
    expect(r.faceConfidence).toBeNull();
  });

  it("supports snake_case bio fields", async () => {
    mockFetch(200, {
      status: true,
      face_data: { status: true },
      bvn_data: { first_name: "Ada", middle_name: "N", last_name: "Obi" },
    });

    expect((await call()).verifiedName).toBe("ADA N OBI");
  });

  it("does not let empty bvn_data fields erase real names from data", async () => {
    mockFetch(200, {
      status: true,
      data: { firstName: "Ibrahim", lastName: "Lawal" },
      bvn_data: { firstName: "", middleName: "", lastName: "" },
      face_data: { status: true },
    });

    expect((await call()).verifiedName).toBe("IBRAHIM LAWAL");
  });

  it("falls back to snake_case when the camelCase field is blank", async () => {
    mockFetch(200, {
      status: true,
      data: { firstName: "", first_name: "Ada", lastName: "Obi" },
      face_data: { status: true },
    });

    expect((await call()).verifiedName).toBe("ADA OBI");
  });
});

describe("verifyBVNWithFace — wrapped shape", () => {
  it("reads face_data nested under data", async () => {
    mockFetch(200, {
      status: true,
      data: {
        firstName: "Ada",
        lastName: "Obi",
        face_data: { status: true, confidence: 98.5 },
        verification: { reference: "ref-9" },
      },
    });

    const r = await call();

    expect(r.faceMatched).toBe(true);
    expect(r.faceConfidence).toBe(98.5);
    expect(r.reference).toBe("ref-9");
  });

  it("handles bio under data with face_data at the top level (the production case)", async () => {
    mockFetch(200, {
      status: true,
      data: { firstName: "Ibrahim", middleName: "Abbalolo", lastName: "Lawal" },
      face_data: { status: true, message: "Face Match" },
      verification: { status: "VERIFIED", reference: "5d01ed6b" },
    });

    const r = await call();

    expect(r.ok).toBe(true);
    expect(r.faceMatched).toBe(true);
    expect(r.verifiedName).toBe("IBRAHIM ABBALOLO LAWAL");
    expect(r.reference).toBe("5d01ed6b");
    expect(r.faceSource).toBe("face_data");
  });
});

describe("verifyBVNWithFace — coercions", () => {
  it("accepts string booleans and numeric strings", async () => {
    mockFetch(200, {
      status: "true",
      face_data: { status: "true", confidence: "97.2" },
      bvn_data: { firstName: "Ada" },
      response_code: "00",
    });

    const r = await call();

    expect(r.faceMatched).toBe(true);
    expect(r.faceConfidence).toBe(97.2);
  });

  it("accepts a match message when the status flag is absent", async () => {
    mockFetch(200, {
      status: true,
      face_data: { message: "Face Match" },
      bvn_data: { firstName: "Ada" },
    });

    expect((await call()).faceMatched).toBe(true);
  });

  it("does not treat a failure message as a match", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mockFetch(200, {
      status: true,
      face_data: { message: "Face Match Failed" },
      bvn_data: { firstName: "Ada" },
    });

    expect((await call()).faceMatched).toBe(false);
  });

  it("reads confidence from match_score / score", async () => {
    mockFetch(200, {
      status: true,
      face_data: { status: true, match_score: 88 },
      bvn_data: { firstName: "Ada" },
    });
    expect((await call()).faceConfidence).toBe(88);

    mockFetch(200, {
      status: true,
      match: { status: true, score: 0.91 },
      data: { firstName: "Ada" },
    });
    expect((await call()).faceConfidence).toBe(0.91);
  });
});

describe("verifyBVNWithFace — failures", () => {
  it("reports a face mismatch", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mockFetch(200, {
      status: true,
      face_data: { status: false, message: "Face Match Failed" },
      bvn_data: { firstName: "Ada" },
    });

    const r = await call();

    expect(r.ok).toBe(true);
    expect(r.faceMatched).toBe(false);
  });

  it("is conservative when face_data is missing entirely", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mockFetch(200, { status: true, bvn_data: { firstName: "Ada" } });

    const r = await call();

    expect(r.ok).toBe(true);
    expect(r.faceMatched).toBe(false);
    expect(r.faceSource).toBe("none");
  });

  it("rejects a non-successful provider status", async () => {
    mockFetch(200, { status: false, detail: "BVN not found" });

    const r = await call();

    expect(r.ok).toBe(false);
    expect(r.faceMatched).toBe(false);
  });

  it("rejects a failed verification block", async () => {
    mockFetch(200, {
      status: true,
      verification: { status: "FAILED" },
      face_data: { status: true },
    });

    expect((await call()).ok).toBe(false);
  });

  it("rejects a non-00 response_code", async () => {
    mockFetch(200, { status: true, response_code: "01", face_data: { status: true } });
    expect((await call()).ok).toBe(false);
  });

  it("treats 5xx as provider down", async () => {
    mockFetch(500, { status: false });

    const r = await call();

    expect(r).toMatchObject({ ok: false, down: true });
  });

  it("treats 4xx as a rejection, not an outage", async () => {
    mockFetch(401, { status: false, detail: "Invalid key" });

    const r = await call();

    expect(r).toMatchObject({ ok: false, down: false });
  });

  it("treats a non-JSON 200 as down", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ status: 200, text: async () => "<html>gateway</html>" }),
    );

    expect(await call()).toMatchObject({ ok: false, down: true });
  });
});
