/**
 * How readable the landing hero's text is over a photo: the photo cropped as
 * the page crops it (object-fit: cover around the focal point), darkened by
 * the page's scrim, then measured behind each piece of text against WCAG AA
 * (3:1 for the large headline, 4.5:1 for the rest).
 *
 * The scrim has three layers (app/landing/page.module.css, .hero variables):
 * - base: a light black wash over the whole photo;
 * - band: a dark band, full width, behind the text block, its top and
 *   bottom feathered (phones: the headline, subtext and search; wider
 *   screens: the whole block down to the demo link);
 * - foot: a fade up from the bottom for the demo link and the photo credit.
 * The navbar draws its own dark gradient behind the logo and links. The
 * buttons and place chips have solid fills, so the photo can't affect them.
 *
 * Used by lib/heroContrast.test.ts (every built-in photo must pass) and the
 * admin page (/admin/landing-hero), which warns about a photo that doesn't.
 */

export interface Viewport {
  width: number;
  height: number;
}

/** A box on the hero, as fractions of its width and height. */
export interface TextBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Black at these alphas, top to bottom: [y as a fraction of the hero, alpha]. */
export type Scrim = [number, number][];

/** The scrim's strengths: keep in step with the .hero variables in app/landing/page.module.css. */
export const SCRIM = {
  base: 0.07,
  band: 0.56,
  foot: 0.8,
  /** rem: the band's feathered edge (2.5rem under 768 px). */
  feather: 6,
  phoneFeather: 2.5,
  /** rem: how far up the foot fade reaches (phones: over the place chips' label too). */
  footHeight: 11,
  phoneFootHeight: 19,
} as const;

const REM = 16;

/** A piece of hero text and the contrast it needs. */
export interface HeroText {
  name: "headline" | "subtext" | "popular label" | "demo link" | "photo credit";
  box: TextBox;
  /** WCAG AA: 3 for large text, 4.5 otherwise. */
  min: number;
  /** The text colour's opacity over the photo (summer cream at 92% for the subtext). */
  opacity: number;
}

export interface Preview {
  name: "desktop" | "phone";
  /** The hero's size at this width (on phones it's as tall as its content). */
  viewport: Viewport;
  /** Where the dark band sits, before feathering. */
  band: TextBox;
  feather: number;
  /** rem */
  footHeight: number;
  texts: HeroText[];
  scrim: Scrim;
}

/**
 * The layers as one top-to-bottom gradient. `band` is in fractions of
 * `height` (px); between samples it's linear, like CSS.
 */
export function heroScrim(
  height: number,
  band: { top: number; bottom: number },
  featherRem: number,
  footHeightRem: number,
): Scrim {
  const feather = (featherRem * REM) / height;
  const footHeight = (footHeightRem * REM) / height;
  // The band's CSS: transparent, 35% at 45% of the feather, full at the feather.
  const bandAlpha = (y: number) => {
    const top = band.top - feather;
    const bottom = band.bottom + feather;
    if (y <= top || y >= bottom) return 0;
    const into = Math.min(y - top, bottom - y);
    if (into >= feather) return SCRIM.band;
    const knee = feather * 0.45;
    return into <= knee
      ? (SCRIM.band * 0.35 * into) / knee
      : SCRIM.band * (0.35 + (0.65 * (into - knee)) / (feather - knee));
  };
  // The foot's CSS: full at the bottom, half at 45% of its height, none at its top.
  const footAlpha = (y: number) => {
    const up = 1 - y;
    if (up >= footHeight) return 0;
    const knee = footHeight * 0.45;
    return up <= knee
      ? SCRIM.foot * (1 - (0.5 * up) / knee)
      : SCRIM.foot * 0.5 * (1 - (up - knee) / (footHeight - knee));
  };
  const steps = 240;
  const scrim: Scrim = [];
  for (let i = 0; i <= steps; i++) {
    const y = i / steps;
    const alpha = 1 - (1 - SCRIM.base) * (1 - bandAlpha(y)) * (1 - footAlpha(y));
    scrim.push([y, alpha]);
  }
  return scrim;
}

function preview(
  name: Preview["name"],
  viewport: Viewport,
  band: TextBox,
  feather: number,
  footHeight: number,
  texts: HeroText[],
): Preview {
  return { name, viewport, band, feather, footHeight, texts, scrim: heroScrim(viewport.height, band, feather, footHeight) };
}

/**
 * Measured from the landing page (winter words, demo link and credit shown):
 * 1440 x 900, and a 390 x 844 phone, where the hero is one screen tall with
 * the text at the bottom.
 */
export const PREVIEWS: Preview[] = [
  preview("desktop", { width: 1440, height: 900 }, { left: 0, top: 0.276, right: 1, bottom: 0.706 }, SCRIM.feather, SCRIM.footHeight, [
    { name: "headline", box: { left: 0.19, top: 0.276, right: 0.81, bottom: 0.346 }, min: 3, opacity: 1 },
    { name: "subtext", box: { left: 0.267, top: 0.355, right: 0.733, bottom: 0.433 }, min: 4.5, opacity: 0.92 },
    { name: "popular label", box: { left: 0.257, top: 0.629, right: 0.3, bottom: 0.649 }, min: 4.5, opacity: 1 },
    { name: "demo link", box: { left: 0.38, top: 0.682, right: 0.62, bottom: 0.706 }, min: 4.5, opacity: 0.92 },
    { name: "photo credit", box: { left: 0.805, top: 0.973, right: 0.992, bottom: 0.991 }, min: 4.5, opacity: 0.85 },
  ]),
  preview("phone", { width: 390, height: 844 }, { left: 0, top: 0.479, right: 1, bottom: 0.728 }, SCRIM.phoneFeather, SCRIM.phoneFootHeight, [
    { name: "headline", box: { left: 0.062, top: 0.479, right: 0.938, bottom: 0.571 }, min: 3, opacity: 1 },
    { name: "subtext", box: { left: 0.062, top: 0.585, right: 0.938, bottom: 0.642 }, min: 4.5, opacity: 0.92 },
    { name: "popular label", box: { left: 0.062, top: 0.848, right: 0.22, bottom: 0.869 }, min: 4.5, opacity: 1 },
    { name: "demo link", box: { left: 0.15, top: 0.908, right: 0.85, bottom: 0.934 }, min: 4.5, opacity: 0.92 },
    { name: "photo credit", box: { left: 0.041, top: 0.964, right: 0.959, bottom: 0.984 }, min: 4.5, opacity: 0.85 },
  ]),
];

/** --summer-cream (#fefae0), the hero's text colour in both seasons. */
const TEXT_RGB: [number, number, number] = [0xfe, 0xfa, 0xe0];

/**
 * Behind each text, the brightest tenth of the photo is what's measured:
 * the text shadow carries the odd brighter speck.
 */
const PERCENTILE = 0.9;

/**
 * Above this (mean brightness change between neighbours, 0-1, after the
 * scrim) a photo reads as busy behind the headline. 0.075 before the scrim
 * was modelled the way browsers blend (2026-12); scaled to match.
 */
export const MAX_BUSYNESS = 0.05;

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(r: number, g: number, b: number): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a: number, b: number): number {
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

/** The scrim's alpha at a height (0 top, 1 bottom). */
export function scrimAlpha(y: number, scrim: Scrim): number {
  if (y <= scrim[0][0]) return scrim[0][1];
  for (let i = 1; i < scrim.length; i++) {
    const [y0, a0] = scrim[i - 1];
    const [y1, a1] = scrim[i];
    if (y <= y1) return a0 + ((a1 - a0) * (y - y0)) / (y1 - y0);
  }
  return scrim[scrim.length - 1][1];
}

/** The scrim as a CSS gradient (the admin page's preview draws it from here). */
export function scrimGradient(scrim: Scrim, stops = 40): string {
  const parts: string[] = [];
  for (let i = 0; i <= stops; i++) {
    const y = i / stops;
    parts.push(`rgb(0 0 0 / ${scrimAlpha(y, scrim).toFixed(3)}) ${(y * 100).toFixed(1)}%`);
  }
  return `linear-gradient(to bottom, ${parts.join(", ")})`;
}

/**
 * Which part of an image (in its own pixels) fills a viewport under
 * object-fit: cover with object-position `focalX% focalY%`.
 */
export function visibleRect(
  image: Viewport,
  viewport: Viewport,
  focalX: number,
  focalY: number,
): { x: number; y: number; scale: number } {
  const scale = Math.max(viewport.width / image.width, viewport.height / image.height);
  const overflowX = image.width * scale - viewport.width;
  const overflowY = image.height * scale - viewport.height;
  return { x: (overflowX * focalX) / 100 / scale, y: (overflowY * focalY) / 100 / scale, scale };
}

export interface ContrastResult {
  /** Text against the brightest tenth of the photo behind it, after the scrim. */
  contrast: number;
  busyness: number;
}

/**
 * Black at `alpha` over a pixel, then the text at `opacity` over that, the way
 * the browser blends (in gamma-encoded sRGB): returns [text, background] luminance.
 */
function blend(rgb: [number, number, number], alpha: number, opacity: number): [number, number] {
  const bg = rgb.map((c) => c * (1 - alpha)) as [number, number, number];
  const text = TEXT_RGB.map((c, i) => c * opacity + bg[i] * (1 - opacity)) as [number, number, number];
  return [relativeLuminance(...text), relativeLuminance(...bg)];
}

/**
 * `pixels` is RGBA (ImageData.data) of the image at `image` size; a small
 * rendition is plenty.
 */
export function checkReadability(
  pixels: ArrayLike<number>,
  image: Viewport,
  viewport: Viewport,
  box: TextBox,
  focalX: number,
  focalY: number,
  scrim: Scrim,
  opacity = 1,
): ContrastResult {
  const { x: ox, y: oy, scale } = visibleRect(image, viewport, focalX, focalY);
  const steps = 48;
  const ratios: number[] = [];
  const grid: number[][] = [];
  for (let j = 0; j < steps; j++) {
    const vy = box.top + ((box.bottom - box.top) * (j + 0.5)) / steps;
    const alpha = scrimAlpha(vy, scrim);
    const row: number[] = [];
    for (let i = 0; i < steps; i++) {
      const vx = box.left + ((box.right - box.left) * (i + 0.5)) / steps;
      const px = Math.min(image.width - 1, Math.max(0, Math.floor(ox + (vx * viewport.width) / scale)));
      const py = Math.min(image.height - 1, Math.max(0, Math.floor(oy + (vy * viewport.height) / scale)));
      const k = (py * image.width + px) * 4;
      const [text, bg] = blend([pixels[k], pixels[k + 1], pixels[k + 2]], alpha, opacity);
      ratios.push(contrastRatio(text, bg));
      // Perceptual (gamma) brightness for busyness: equal steps look equal.
      row.push(Math.cbrt(bg));
    }
    grid.push(row);
  }
  // Lowest contrast first: the brightest tenth of the photo starts at the 10th percentile.
  ratios.sort((a, b) => a - b);
  const contrast = ratios[Math.floor(ratios.length * (1 - PERCENTILE))];
  let change = 0;
  let pairs = 0;
  for (let j = 0; j < steps; j++) {
    for (let i = 0; i < steps; i++) {
      if (i + 1 < steps) {
        change += Math.abs(grid[j][i + 1] - grid[j][i]);
        pairs++;
      }
      if (j + 1 < steps) {
        change += Math.abs(grid[j + 1][i] - grid[j][i]);
        pairs++;
      }
    }
  }
  return { contrast, busyness: change / pairs };
}

export interface TextCheck {
  preview: Preview["name"];
  text: HeroText["name"];
  contrast: number;
  min: number;
  passes: boolean;
}

/** Every hero text at both sizes, for a photo at its focal point. */
export function heroTextChecks(
  pixels: ArrayLike<number>,
  image: Viewport,
  focalX: number,
  focalY: number,
  { credited = true }: { credited?: boolean } = {},
): TextCheck[] {
  const checks: TextCheck[] = [];
  for (const { name, viewport, texts, scrim } of PREVIEWS) {
    for (const text of texts) {
      if (text.name === "photo credit" && !credited) continue;
      const { contrast } = checkReadability(pixels, image, viewport, text.box, focalX, focalY, scrim, text.opacity);
      checks.push({ preview: name, text: text.name, contrast, min: text.min, passes: contrast >= text.min });
    }
  }
  return checks;
}

/** The warnings to show for a photo at its focal point, at desktop and phone width. */
export function readabilityWarnings(
  pixels: ArrayLike<number>,
  image: Viewport,
  focalX: number,
  focalY: number,
): string[] {
  const warnings: string[] = [];
  for (const check of heroTextChecks(pixels, image, focalX, focalY)) {
    if (!check.passes) {
      warnings.push(
        `On ${check.preview}, the photo is bright behind the ${check.text} (contrast ${check.contrast.toFixed(1)}:1, ` +
          `needs ${check.min}:1); the text may be hard to read. Try another focal point.`,
      );
    }
  }
  for (const { name, viewport, texts, scrim } of PREVIEWS) {
    const { busyness } = checkReadability(pixels, image, viewport, texts[0].box, focalX, focalY, scrim);
    if (busyness > MAX_BUSYNESS) warnings.push(`On ${name}, the photo is busy behind the headline; the text may be hard to read.`);
  }
  return warnings;
}
