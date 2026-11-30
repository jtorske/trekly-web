/**
 * Trekly's two typefaces, served from the repo (next/font/local) instead of
 * fetched from Google at build time: that fetch failed Vercel builds now and
 * then ("next/font/google queries have exactly one entry").
 *
 * The files are the ones next/font/google used to download, unchanged:
 * variable WOFF2s split by character set (Latin, Latin Extended, Vietnamese),
 * each with the same unicode-range Google gave it, so a page still only
 * downloads the sets its text uses. One loader per set, because a loader's
 * unicode-range applies to all its files. Licences: app/fonts/*\/OFL.txt
 * (SIL Open Font License 1.1).
 *
 * - Fraunces (headings): 500 and 600, normal and italic. Not preloaded, so it
 *   doesn't compete with a page's main photo (see a534747).
 * - DM Sans (body): 400 to 600. Its Latin file is preloaded.
 *
 * The size-matched fallbacks ("Fraunces Fallback", "DM Sans Fallback") are in
 * globals.css with the exact overrides next/font/google generated, and
 * layout.tsx strings the sets and fallback into --font-display/--font-sans.
 */
import localFont from "next/font/local";

export const frauncesLatin = localFont({
  src: [
    { path: "./fonts/fraunces/Fraunces-normal-latin.woff2", weight: "500 600", style: "normal" },
    { path: "./fonts/fraunces/Fraunces-italic-latin.woff2", weight: "500 600", style: "italic" },
  ],
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
  ],
  display: "swap",
  preload: false,
  adjustFontFallback: false,
});

export const frauncesLatinExt = localFont({
  src: [
    { path: "./fonts/fraunces/Fraunces-normal-latin-ext.woff2", weight: "500 600", style: "normal" },
    { path: "./fonts/fraunces/Fraunces-italic-latin-ext.woff2", weight: "500 600", style: "italic" },
  ],
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
  display: "swap",
  preload: false,
  adjustFontFallback: false,
});

export const frauncesVietnamese = localFont({
  src: [
    { path: "./fonts/fraunces/Fraunces-normal-vietnamese.woff2", weight: "500 600", style: "normal" },
    { path: "./fonts/fraunces/Fraunces-italic-vietnamese.woff2", weight: "500 600", style: "italic" },
  ],
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0102-0103, U+0110-0111, U+0128-0129, U+0168-0169, U+01A0-01A1, U+01AF-01B0, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0329, U+1EA0-1EF9, U+20AB",
    },
  ],
  display: "swap",
  preload: false,
  adjustFontFallback: false,
});

export const dmSansLatin = localFont({
  src: [{ path: "./fonts/dm-sans/DMSans-normal-latin.woff2", weight: "400 600", style: "normal" }],
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
  ],
  display: "swap",
  preload: true,
  adjustFontFallback: false,
});

export const dmSansLatinExt = localFont({
  src: [{ path: "./fonts/dm-sans/DMSans-normal-latin-ext.woff2", weight: "400 600", style: "normal" }],
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
  display: "swap",
  preload: false,
  adjustFontFallback: false,
});

/** The first family name a loader generated ("'__frauncesLatin_1a2b3c'"). */
function family(font: { style: { fontFamily: string } }): string {
  return font.style.fontFamily.split(",")[0].trim();
}

/**
 * The values for --font-display and --font-sans: every character set, then
 * the size-matched fallback, the same order the Google stack had.
 */
export const fontVariables = {
  "--font-display": [frauncesLatin, frauncesLatinExt, frauncesVietnamese].map(family).concat("'Fraunces Fallback'").join(", "),
  "--font-sans": [dmSansLatin, dmSansLatinExt].map(family).concat("'DM Sans Fallback'").join(", "),
} as Record<string, string>;
