/**
 * How readable the landing hero's text is over a photo: the photo cropped as
 * the page crops it (object-fit: cover around the focal point), darkened by
 * the page's scrim, then measured behind each piece of text against WCAG AA
 * (3:1 for the large headline, 4.5:1 for the rest).
 *
 * The scrim has four layers (app/landing/page.module.css, .hero variables),
 * each fading out on the same eased curve (EASE) so it reads as shade:
 * - base: a black wash over the whole photo (none since 2026-12-12);
 * - top: behind the navbar's logo and links (the bar draws nothing itself on /);
 * - band: behind the headline, search bar and map link. On the page it's a
 *   radial shade round that block; its profile through the centre (where the
 *   text is) is at least this model's: full strength over the block, then
 *   the eased fade over `feather`;
 * - foot: behind Privacy · Terms and the photo credit.
 * The search bar is solid white, so the photo can't affect it (its
 * placeholder is checked against white in the test).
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
  base: 0,
  top: 0.62,
  /** rem: full strength from the top edge this far, then the eased fade to topHeight. */
  topSolid: 2,
  topHeight: 7.5,
  band: 0.56,
  /** rem: the band's feathered edge (5rem under 640 px). */
  feather: 6,
  phoneFeather: 5,
  /** rem: how far the radial shade reaches past the block on each side (6rem under 640 px). */
  spread: 12,
  phoneSpread: 6,
  foot: 0.58,
  footSolid: 2.5,
  footHeight: 7,
  /** Phones: the foot can take two lines. */
  phoneFootSolid: 3.5,
  phoneFootHeight: 8,
} as const;

/**
 * The fade every layer uses, as [distance through the fade (0-1), share of
 * full strength]: an ease, so the shade has no visible edge. The CSS writes
 * the same stops.
 */
export const EASE: [number, number][] = [
  [0, 1],
  [0.15, 0.95],
  [0.3, 0.84],
  [0.45, 0.66],
  [0.6, 0.45],
  [0.75, 0.24],
  [0.9, 0.07],
  [1, 0],
];

function ease(t: number): number {
  if (t <= 0) return 1;
  if (t >= 1) return 0;
  for (let i = 1; i < EASE.length; i++) {
    const [t1, k1] = EASE[i];
    if (t <= t1) {
      const [t0, k0] = EASE[i - 1];
      return k0 + ((k1 - k0) * (t - t0)) / (t1 - t0);
    }
  }
  return 0;
}

const REM = 16;

/** A piece of hero text and the contrast it needs. */
export interface HeroText {
  name: "nav links" | "headline" | "map link" | "legal links" | "photo credit";
  box: TextBox;
  /** WCAG AA: 3 for large text, 4.5 otherwise. */
  min: number;
  /** The text colour's opacity over the photo. */
  opacity: number;
}

export interface Preview {
  name: "desktop" | "phone";
  viewport: Viewport;
  /** Where the dark band sits, before feathering: the page's .lead block. */
  band: TextBox;
  texts: HeroText[];
  /** The model: every layer as one top-to-bottom profile (for the checks). */
  scrim: Scrim;
  /** The scrim as the page draws it, as a CSS background (the admin preview). */
  background: string;
}

interface ScrimSizes {
  feather: number;
  spread: number;
  footSolid: number;
  footHeight: number;
}

/** An edge layer's share of its strength `d` rem from its edge. */
function edge(d: number, solid: number, height: number): number {
  return d <= solid ? 1 : ease((d - solid) / (height - solid));
}

/**
 * The layers as one top-to-bottom gradient. `band` is in fractions of
 * `height` (px); between samples it's linear, like CSS.
 */
export function heroScrim(
  height: number,
  band: { top: number; bottom: number },
  sizes: Omit<ScrimSizes, "spread">,
  { withBand = true }: { withBand?: boolean } = {},
): Scrim {
  const rem = (y: number) => (y * height) / REM;
  const feather = (sizes.feather * REM) / height;
  const bandAlpha = (y: number) => {
    const into = Math.min(y - (band.top - feather), band.bottom + feather - y);
    if (!withBand || into <= 0) return 0;
    return into >= feather ? SCRIM.band : SCRIM.band * ease(1 - into / feather);
  };
  const steps = 480;
  const scrim: Scrim = [];
  for (let i = 0; i <= steps; i++) {
    const y = i / steps;
    const top = SCRIM.top * edge(rem(y), SCRIM.topSolid, SCRIM.topHeight);
    const foot = SCRIM.foot * edge(rem(1 - y), sizes.footSolid, sizes.footHeight);
    const alpha = 1 - (1 - SCRIM.base) * (1 - top) * (1 - bandAlpha(y)) * (1 - foot);
    scrim.push([y, alpha]);
  }
  return scrim;
}

interface Boxes {
  band: TextBox;
  headline: TextBox;
  nav: TextBox;
  map: TextBox;
  legal: TextBox;
  credit: TextBox;
}

/** Where each text sits on the page (measured in headless Chrome, 2026-12-12, after the larger headline). */
const BOXES: Record<Preview["name"], Boxes> = {
  desktop: {
    band: { left: 0.144, top: 0.347, right: 0.856, bottom: 0.599 },
    headline: { left: 0.222, top: 0.339, right: 0.778, bottom: 0.453 },
    nav: { left: 0.9, top: 0.033, right: 0.983, bottom: 0.058 },
    map: { left: 0.453, top: 0.575, right: 0.547, bottom: 0.598 },
    legal: { left: 0.017, top: 0.963, right: 0.074, bottom: 0.981 },
    credit: { left: 0.75, top: 0.963, right: 0.983, bottom: 0.981 },
  },
  phone: {
    band: { left: 0.062, top: 0.327, right: 0.938, bottom: 0.587 },
    headline: { left: 0.13, top: 0.324, right: 0.87, bottom: 0.445 },
    nav: { left: 0.63, top: 0.023, right: 0.949, bottom: 0.049 },
    map: { left: 0.327, top: 0.562, right: 0.673, bottom: 0.585 },
    legal: { left: 0.041, top: 0.961, right: 0.253, bottom: 0.98 },
    // Room for a credit on two lines.
    credit: { left: 0.3, top: 0.938, right: 0.959, bottom: 0.98 },
  },
};

/** The headline first: the busyness check reads texts[0]. */
function texts(b: Boxes): HeroText[] {
  return [
    { name: "headline", box: b.headline, min: 3, opacity: 1 },
    { name: "nav links", box: b.nav, min: 4.5, opacity: 1 },
    { name: "map link", box: b.map, min: 4.5, opacity: 1 },
    { name: "legal links", box: b.legal, min: 4.5, opacity: 1 },
    { name: "photo credit", box: b.credit, min: 4.5, opacity: 1 },
  ];
}

/** The radial shade's inner share at full strength (page.module.css .lead::before). */
const SHADE_CORE = 0.6;

/**
 * The radial shade behind the headline block, as on the page: an ellipse
 * over the block grown by `spread` sideways and `feather` up and down, full
 * strength over its inner 60%, then the eased fade. Positioned in px.
 */
export function radialShade(viewport: Viewport, band: TextBox, sizes: Pick<ScrimSizes, "feather" | "spread">): string {
  const feather = sizes.feather * REM;
  const spread = sizes.spread * REM;
  const left = band.left * viewport.width - spread;
  const top = band.top * viewport.height - feather;
  const width = (band.right - band.left) * viewport.width + 2 * spread;
  const height = (band.bottom - band.top) * viewport.height + 2 * feather;
  const stops = [
    `rgb(0 0 0 / ${SCRIM.band}) 0%`,
    ...EASE.map(([t, k]) => `rgb(0 0 0 / ${+(SCRIM.band * k).toFixed(3)}) ${+((SHADE_CORE + (1 - SHADE_CORE) * t) * 100).toFixed(2)}%`),
  ];
  const px = (n: number) => `${+n.toFixed(1)}px`;
  return `radial-gradient(closest-side, ${stops.join(", ")}) ${px(left)} ${px(top)} / ${px(width)} ${px(height)} no-repeat`;
}

function preview(name: Preview["name"], viewport: Viewport, band: TextBox, sizes: ScrimSizes, texts: HeroText[]): Preview {
  // The page: the edge layers as one gradient, the radial shade on top.
  const edges = heroScrim(viewport.height, band, sizes, { withBand: false });
  const background = `${radialShade(viewport, band, sizes)}, ${scrimGradient(edges, 160)}`;
  return { name, viewport, band, texts, scrim: heroScrim(viewport.height, band, sizes), background };
}

/**
 * Measured from the landing page (winter words, a credit with its place):
 * 1440 x 900, and a 390 x 844 phone. The band is the headline-to-map-link
 * block (.lead).
 */
export const PREVIEWS: Preview[] = [
  preview(
    "desktop",
    { width: 1440, height: 900 },
    BOXES.desktop.band,
    { feather: SCRIM.feather, spread: SCRIM.spread, footSolid: SCRIM.footSolid, footHeight: SCRIM.footHeight },
    texts(BOXES.desktop),
  ),
  preview(
    "phone",
    { width: 390, height: 844 },
    BOXES.phone.band,
    { feather: SCRIM.phoneFeather, spread: SCRIM.phoneSpread, footSolid: SCRIM.phoneFootSolid, footHeight: SCRIM.phoneFootHeight },
    texts(BOXES.phone),
  ),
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
