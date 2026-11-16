// lib/phone.ts
// Returns E.164 (+2348012345678) or null when the number is not plausible.
export function normalizePhone(raw: string): string | null {
  const s = String(raw ?? "").trim();
  let d = s.replace(/\D/g, "");

  if (s.startsWith("+")) {
    if (d.startsWith("2340")) d = "234" + d.slice(4); // "+234 0803..." typo
    return d.length >= 8 && d.length <= 15 ? `+${d}` : null;
  }
  if (/^0\d{10}$/.test(d)) return `+234${d.slice(1)}`; // 08012345678
  if (/^234\d{10}$/.test(d)) return `+${d}`;           // 2348012345678
  if (/^\d{10}$/.test(d)) return `+234${d}`;           // 8012345678
  return null;
}