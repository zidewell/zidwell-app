import { describe, expect, it } from "vitest";
import { validateBase64Image } from "@/lib/face-validation";

const MIN = 5 * 1024;
const MAX = 500 * 1024;

const dataUrl = (bytes: number, mime = "jpeg") =>
  `data:image/${mime};base64,${Buffer.alloc(bytes, 1).toString("base64")}`;

describe("validateBase64Image", () => {
  it("accepts a well-sized JPEG", () => {
    expect(validateBase64Image(dataUrl(10 * 1024))).toEqual({ ok: true });
  });

  it("accepts PNG", () => {
    expect(validateBase64Image(dataUrl(10 * 1024, "png"))).toEqual({ ok: true });
  });

  it("accepts the jpg alias", () => {
    expect(validateBase64Image(dataUrl(10 * 1024, "jpg"))).toEqual({ ok: true });
  });

  it("rejects a missing image", () => {
    expect(validateBase64Image("")).toMatchObject({ ok: false, error: "Image is required" });
    expect(validateBase64Image(null as any)).toMatchObject({ ok: false });
  });

  it("rejects unsupported formats", () => {
    const r = validateBase64Image(dataUrl(10 * 1024, "gif"));
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/JPEG or PNG/);

    expect(validateBase64Image("iVBORw0KGgo=").ok).toBe(false);
  });

  it("rejects a blank/corrupted image below 5KB", () => {
    const r = validateBase64Image(dataUrl(MIN - 1));
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/blank or corrupted/);
  });

  it("accepts exactly the minimum size", () => {
    expect(validateBase64Image(dataUrl(MIN)).ok).toBe(true);
  });

  it("rejects images above 500KB", () => {
    const r = validateBase64Image(dataUrl(MAX + 1));
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/too large/);
  });

  it("accepts exactly the maximum size", () => {
    expect(validateBase64Image(dataUrl(MAX)).ok).toBe(true);
  });
});
