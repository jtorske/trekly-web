/**
 * The landing hero's <picture>: which files each screen gets.
 *
 * Admin photos come with their own renditions (backend app/landing_hero.py),
 * served straight from Storage, not re-encoded by next/image:
 * - wide and square-ish screens: the photo as shot, 640-3200 px, sizes="100vw"
 *   (1440 px at DPR 2 gets the 3200 px file);
 * - portrait screens (taller than 4:5): a 9:16 crop around the focal point.
 *   Phones (<= 500 CSS px) are asked for 1080 px whatever their DPR, which
 *   keeps them sharp and well under 150 KB; tablets get the 1440 px crop.
 * Each as AVIF with a WebP fallback.
 */
import type { HeroRendition, HeroSources } from "./landingPhotos";

export const PORTRAIT_MEDIA = "(max-aspect-ratio: 4/5)";
export const LANDSCAPE_MEDIA = "not all and (max-aspect-ratio: 4/5)";
export const LANDSCAPE_SIZES = "100vw";
/** A 9:16 crop covering the hero is as wide as the screen or 9/16 of its height, whichever is more. */
export const PORTRAIT_SIZES = "(max-width: 500px) 360px, max(100vw, 56.25vh)";
/** The <img> fallback for browsers without srcset: about the size most screens pick. */
const FALLBACK_WIDTH = 1600;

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
    out.push({ type: "image/avif", srcSet: srcSet(sources.landscape, "avif"), sizes: LANDSCAPE_SIZES });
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
    sizes: LANDSCAPE_SIZES,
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
