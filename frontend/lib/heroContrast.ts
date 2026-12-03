/**
 * A simple readability check for a landing hero photo: how bright and how
 * busy the photo is behind the headline, search box and buttons, after the
 * hero's crop (object-fit: cover around the focal point) and its scrim.
 * Advisory only: the admin page warns, it never blocks.
 */

export interface Viewport {
  width: number;
  height: number;
}

/** Where the headline, subtext and search sit, as fractions of the hero. */
export interface TextBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The .scrim gradient: black at these alphas, top to bottom (app/landing/page.module.css). */
export type Scrim = [number, number][];

const DESKTOP_SCRIM: Scrim = [
  [0, 0.45],
  [0.5, 0.5],
  [0.72, 0.35],
  [1, 0.78],
];
/** Under 768 px the scrim is darker. */
const PHONE_SCRIM: Scrim = [
  [0, 0.5],
  [0.5, 0.6],
  [0.7, 0.4],
  [1, 0.8],
];

/** Measured from the landing page at these sizes. */
export const PREVIEWS: { name: "desktop" | "phone"; viewport: Viewport; text: TextBox; scrim: Scrim }[] = [
  {
    name: "desktop",
    viewport: { width: 1440, height: 900 },
    text: { left: 0.19, top: 0.27, right: 0.81, bottom: 0.66 },
    scrim: DESKTOP_SCRIM,
  },
  {
    name: "phone",
    viewport: { width: 390, height: 844 },
    text: { left: 0.05, top: 0.2, right: 0.95, bottom: 0.68 },
    scrim: PHONE_SCRIM,
  },
];

/** --color-cream (#fefae0), the headline colour. */
const TEXT_LUMINANCE = relativeLuminance(0xfe, 0xfa, 0xe0);

/**
 * Below this against the brightest tenth of the text area: "too bright".
 * Lower than WCAG's 3:1 for large text because the headline also has a
 * text shadow; calibrated on the 2026 pools, where the readable photos
 * measure 2.3-12:1 and fog-and-snow Lake Louise about 2:1.
 */
export const MIN_CONTRAST = 2.2;
/**
 * Mean brightness change between neighbouring samples (cube-root luminance,
 * 0-1) above which it reads as busy; the 2026 pools measure 0.02-0.09.
 */
export const MAX_BUSYNESS = 0.075;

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
export function scrimAlpha(y: number, scrim: Scrim = DESKTOP_SCRIM): number {
  for (let i = 1; i < scrim.length; i++) {
    const [y0, a0] = scrim[i - 1];
    const [y1, a1] = scrim[i];
    if (y <= y1) return a0 + ((a1 - a0) * (y - y0)) / (y1 - y0);
  }
  return scrim[scrim.length - 1][1];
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
  /** Contrast of the headline colour against the brightest tenth of the text area. */
  contrast: number;
  busyness: number;
  tooBright: boolean;
  tooBusy: boolean;
}

/**
 * `pixels` is RGBA (ImageData.data) of the image at `image` size; any size
 * works, a small rendition is plenty.
 */
export function checkReadability(
  pixels: ArrayLike<number>,
  image: Viewport,
  viewport: Viewport,
  text: TextBox,
  focalX: number,
  focalY: number,
  scrim: Scrim = DESKTOP_SCRIM,
): ContrastResult {
  const { x: ox, y: oy, scale } = visibleRect(image, viewport, focalX, focalY);
  const steps = 48;
  const lum: number[] = [];
  const grid: number[][] = [];
  for (let j = 0; j < steps; j++) {
    const vy = text.top + ((text.bottom - text.top) * (j + 0.5)) / steps;
    const dim = 1 - scrimAlpha(vy, scrim);
    const row: number[] = [];
    for (let i = 0; i < steps; i++) {
      const vx = text.left + ((text.right - text.left) * (i + 0.5)) / steps;
      const px = Math.min(image.width - 1, Math.max(0, Math.floor(ox + (vx * viewport.width) / scale)));
      const py = Math.min(image.height - 1, Math.max(0, Math.floor(oy + (vy * viewport.height) / scale)));
      const k = (py * image.width + px) * 4;
      const l = relativeLuminance(pixels[k], pixels[k + 1], pixels[k + 2]) * dim;
      lum.push(l);
      // Perceptual (gamma) brightness for busyness: equal steps look equal.
      row.push(Math.cbrt(l));
    }
    grid.push(row);
  }
  lum.sort((a, b) => a - b);
  const bright = lum[Math.floor(lum.length * 0.9)];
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
  const contrast = contrastRatio(TEXT_LUMINANCE, bright);
  const busyness = change / pairs;
  return { contrast, busyness, tooBright: contrast < MIN_CONTRAST, tooBusy: busyness > MAX_BUSYNESS };
}

/** The warnings to show for a photo at its focal point, at desktop and phone width. */
export function readabilityWarnings(
  pixels: ArrayLike<number>,
  image: Viewport,
  focalX: number,
  focalY: number,
): string[] {
  const warnings: string[] = [];
  for (const { name, viewport, text, scrim } of PREVIEWS) {
    const result = checkReadability(pixels, image, viewport, text, focalX, focalY, scrim);
    if (result.tooBright) {
      warnings.push(`On ${name}, the photo is bright behind the headline (contrast ${result.contrast.toFixed(1)}:1); the text may be hard to read.`);
    }
    if (result.tooBusy) warnings.push(`On ${name}, the photo is busy behind the headline; the text may be hard to read.`);
  }
  return warnings;
}
