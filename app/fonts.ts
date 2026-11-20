// app/fonts.ts
// Self-hosted fonts. Next 16's next/font/google fetches from Google at build
// time; Google sometimes returns extensionless /l/font?kit= URLs that break
// Turbopack (vercel/next.js#99114). These are the exact latin woff2 files,
// declared locally so builds and dev never depend on that response.

import localFont from "next/font/local";

// NOTE: next/font/local requires literal values — no shared constant here.
export const spaceGrotesk = localFont({
  src: "./fonts/space-grotesk-latin.woff2",
  weight: "400 700",
  variable: "--font-space-grotesk",
  display: "swap",
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
  ],
});

export const beVietnamPro = localFont({
  src: [
    { path: "./fonts/be-vietnam-pro-400-latin.woff2", weight: "400" },
    { path: "./fonts/be-vietnam-pro-500-latin.woff2", weight: "500" },
    { path: "./fonts/be-vietnam-pro-600-latin.woff2", weight: "600" },
    { path: "./fonts/be-vietnam-pro-700-latin.woff2", weight: "700" },
    { path: "./fonts/be-vietnam-pro-800-latin.woff2", weight: "800" },
    { path: "./fonts/be-vietnam-pro-900-latin.woff2", weight: "900" },
  ],
  variable: "--font-be-vietnam",
  display: "swap",
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
  ],
});

export const archivoNarrow = localFont({
  src: "./fonts/archivo-narrow-latin.woff2",
  weight: "500 700",
  variable: "--font-agrandir-narrow",
  display: "swap",
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
  ],
});
