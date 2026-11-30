/**
 * Caveat, the Trail Journal's handwriting (notes and polaroid captions),
 * served from the repo like the site fonts (see app/fonts.ts for why). The
 * files are the ones next/font/google used to download: variable WOFF2s
 * (500-600) split by character set, each with Google's unicode-range.
 * Licence: app/fonts/caveat/OFL.txt (SIL Open Font License 1.1). The
 * size-matched "Caveat Fallback" is in globals.css.
 */
import localFont from "next/font/local";

const caveatLatin = localFont({
  src: [{ path: "../fonts/caveat/Caveat-latin.woff2", weight: "500 600", style: "normal" }],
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

const caveatLatinExt = localFont({
  src: [{ path: "../fonts/caveat/Caveat-latin-ext.woff2", weight: "500 600", style: "normal" }],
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

const caveatCyrillic = localFont({
  src: [{ path: "../fonts/caveat/Caveat-cyrillic.woff2", weight: "500 600", style: "normal" }],
  declarations: [{ prop: "unicode-range", value: "U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116" }],
  display: "swap",
  preload: false,
  adjustFontFallback: false,
});

const caveatCyrillicExt = localFont({
  src: [{ path: "../fonts/caveat/Caveat-cyrillic-ext.woff2", weight: "500 600", style: "normal" }],
  declarations: [
    { prop: "unicode-range", value: "U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F" },
  ],
  display: "swap",
  preload: false,
  adjustFontFallback: false,
});

/** --font-hand: every character set, then the size-matched fallback. */
export const handVariable = {
  "--font-hand": [caveatLatin, caveatLatinExt, caveatCyrillic, caveatCyrillicExt]
    .map((font) => font.style.fontFamily.split(",")[0].trim())
    .concat("'Caveat Fallback'")
    .join(", "),
} as Record<string, string>;
