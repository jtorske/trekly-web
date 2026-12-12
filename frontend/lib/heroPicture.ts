/**
 * The landing hero's <picture>: which files each screen gets.
 *
 * Admin photos come with their own renditions (backend app/landing_hero.py),
 * served straight from Storage, not re-encoded by next/image:
 * - wide and square-ish screens: the photo as shot, 1280-3840 px. Its sizes
 *   is the width the photo really paints at: object-fit: cover makes it
 *   max(100vw, aspect x 100vh) wide, and the slow zoom (KEN_BURNS_ZOOM) up to
 *   6% more. So 1920 x 1080 at DPR 1 gets 2560 px (2035 needed), at DPR 2
 *   the 3840 px file; 1440 x 900 at DPR 2 the 3200 px one (cover makes a
 *   5:3 photo 1509 px wide there, 1600 with the zoom);
 * - portrait screens (taller than 4:5): a 9:16 crop around the focal point.
 *   Phones (<= 500 CSS px) are asked for 1080 px whatever their DPR, which
 *   keeps them sharp and well under 150 KB; tablets get the 1440 px crop.
 * Each as AVIF with a WebP fallback.
 */
import type { HeroRendition, HeroSources } from "./landingPhotos";

export const PORTRAIT_MEDIA = "(max-aspect-ratio: 4/5)";
export const LANDSCAPE_MEDIA = "not all and (max-aspect-ratio: 4/5)";
/** The hero's slow zoom at its widest (app/landing/page.module.css .slideShown). */
export const KEN_BURNS_ZOOM = 1.06;
/** Before a photo's size is known: the screen's width plus the zoom. */
export const LANDSCAPE_SIZES = `calc(100vw * ${KEN_BURNS_ZOOM})`;
/** A 9:16 crop covering the hero is as wide as the screen or 9/16 of its height, whichever is more. */
export const PORTRAIT_SIZES = "(max-width: 500px) 360px, max(100vw, 56.25vh)";
/** The <img> fallback for browsers without srcset: about the size most screens pick. */
const FALLBACK_WIDTH = 1920;

/**
 * The landscape files' sizes: as wide as the screen, or as the photo at the
 * screen's height when the screen is narrower than the photo (cover), times
 * the zoom. Phones never use these files (the portrait crop's source comes
 * first and matches them).
 */
export function landscapeSizes(renditions: HeroRendition[]): string {
  const widest = renditions.reduce<HeroRendition | null>((a, r) => (!a || r.w > a.w ? r : a), null);
  if (!widest || !widest.h) return LANDSCAPE_SIZES;
  const tall = Math.round((widest.w / widest.h) * 1000) / 10;
  return `calc(max(100vw, ${tall}vh) * ${KEN_BURNS_ZOOM})`;
}

export function srcSet(renditions: HeroRendition[], format: "avif" | "webp"): string {
  return renditions
    .filter((r) => r[format])
    .map((r) => `${r[format]} ${r.w}w`)
    .join(", ");
}

/** True when every rendition has an AVIF copy (else only WebP is offered, so no size is skipped). */
export function hasAvif(renditions: HeroRendition[]): boolean {
  return renditions.length > 0 && renditions.every((r) => Boolean(r.avif));
}

export function fallbackSrc(sources: HeroSources, format: "avif" | "webp" = "webp"): string {
  const sorted = [...sources.landscape].sort((a, b) => Math.abs(a.w - FALLBACK_WIDTH) - Math.abs(b.w - FALLBACK_WIDTH));
  return sorted[0][format] ?? sorted[0].webp;
}

export interface PictureSource {
  media?: string;
  type: "image/avif" | "image/webp";
  srcSet: string;
  sizes: string;
}

/** The <source> elements, in the order the browser should try them. */
export function pictureSources(sources: HeroSources): PictureSource[] {
  const out: PictureSource[] = [];
  if (sources.portrait.length > 0) {
    if (hasAvif(sources.portrait)) {
      out.push({ media: PORTRAIT_MEDIA, type: "image/avif", srcSet: srcSet(sources.portrait, "avif"), sizes: PORTRAIT_SIZES });
    }
    out.push({ media: PORTRAIT_MEDIA, type: "image/webp", srcSet: srcSet(sources.portrait, "webp"), sizes: PORTRAIT_SIZES });
  }
  if (hasAvif(sources.landscape)) {
    out.push({ type: "image/avif", srcSet: srcSet(sources.landscape, "avif"), sizes: landscapeSizes(sources.landscape) });
  }
  return out;
}

/**
 * What to preload for the first slide: one AVIF (or WebP) set per screen
 * shape, so each browser fetches only the file its <picture> will use.
 */
export function preloads(sources: HeroSources): { href: string; type: string; media: string; srcSet: string; sizes: string }[] {
  const pick = (renditions: HeroRendition[]) => (hasAvif(renditions) ? "avif" : "webp");
  const out = [];
  const landscapeMedia = sources.portrait.length > 0 ? LANDSCAPE_MEDIA : "all";
  const lf = pick(sources.landscape);
  out.push({
    href: fallbackSrc(sources, lf),
    type: `image/${lf}`,
    media: landscapeMedia,
    srcSet: srcSet(sources.landscape, lf),
    sizes: landscapeSizes(sources.landscape),
  });
  if (sources.portrait.length > 0) {
    const pf = pick(sources.portrait);
    out.push({
      href: sources.portrait[0][pf] ?? sources.portrait[0].webp,
      type: `image/${pf}`,
      media: PORTRAIT_MEDIA,
      srcSet: srcSet(sources.portrait, pf),
      sizes: PORTRAIT_SIZES,
    });
  }
  return out;
}
