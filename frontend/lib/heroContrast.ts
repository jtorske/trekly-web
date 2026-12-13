/**
 * How readable the landing hero's text is over a photo: the photo cropped as
 * the page crops it (object-fit: cover around the focal point), darkened by
 * the page's shade, then measured behind each piece of text against WCAG AA
 * (3:1 for the large headline and the story bars, 4.5:1 for the rest).
 *
 * The shade sits only where text does (app/landing/page.module.css, .hero
 * variables), each layer fading out on the same eased curve (EASE). It is a
 * deep navy multiplied into the photo (mix-blend-mode: multiply), so bright
 * snow darkens to a cool blue instead of greying out:
 * - side (desktop): from the photo's text side (left, or right when the
 *   admin sets it), just behind the headline column;
 * - top (phones, where the headline is centred instead): from the top edge;
 * - foot: from the bottom edge, behind the trail card, the bars and the credit.
 * The trail card and the navbar's links (components/Navbar.module.css,
 * .landing) sit on their own frosted tint; the search bar is solid white, so
 * the photo can't affect it (its placeholder is checked against white in
 * the test).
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

/**
 * The shade at a point of the hero (x, y as fractions of its width and
 * height): how much each channel of the photo is kept, as [r, g, b] factors.
 */
export type Scrim = (x: number, y: number) => [number, number, number];

/** The shade's colour (--shade-rgb), multiplied into the photo. */
export const SHADE_RGB: [number, number, number] = [14, 22, 40];

/** The frosted backing of the trail card and the landing nav links (normal blending). */
export const FROST_RGB: [number, number, number] = [12, 16, 10];

export type TextSide = "left" | "right";

/**
 * The shade's strengths: keep in step with the .hero variables in
 * app/landing/page.module.css (desktop first, then the phone block).
 * Side and top lengths are fractions of the hero's width / height (CSS %);
 * foot lengths are rem.
 */
export const SCRIM = {
  side: 0.62,
  sideSolid: 0.32,
  sideEnd: 0.5,
  foot: 0.63,
  footSolid: 4,
  footEnd: 9,
  /** The trail card's own dark tint under its blur; the navbar's links on / use the same. */
  card: 0.62,
  phoneTop: 0.62,
  phoneTopSolid: 0.38,
  phoneTopEnd: 0.6,
  phoneFoot: 0.63,
  phoneFootSolid: 4.5,
  phoneFootEnd: 10,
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

/** One edge fade: full `alpha` from its edge to `solid` px, then EASE to nothing at `end` px. */
export interface Layer {
  from: "left" | "right" | "top" | "bottom";
  alpha: number;
  solid: number;
  end: number;
}

/** The layer's alpha at (x, y), fractions of the viewport. */
function layerAlpha(layer: Layer, viewport: Viewport, x: number, y: number): number {
  const d =
    layer.from === "left"
      ? x * viewport.width
      : layer.from === "right"
        ? (1 - x) * viewport.width
        : layer.from === "top"
          ? y * viewport.height
          : (1 - y) * viewport.height;
  if (d <= layer.solid) return layer.alpha;
  return layer.alpha * ease((d - layer.solid) / (layer.end - layer.solid));
}

/**
 * Every layer multiplied in: navy at alpha `a` over a pixel under
 * multiply keeps 1 - a(1 - navy) of each channel, and layers multiply.
 */
export function heroScrim(viewport: Viewport, layers: Layer[]): Scrim {
  const navy = SHADE_RGB.map((c) => c / 255);
  return (x, y) =>
    layers.reduce(
      (keep, layer) => {
        const a = layerAlpha(layer, viewport, x, y);
        return keep.map((k, i) => k * (1 - a * (1 - navy[i]))) as [number, number, number];
      },
      [1, 1, 1] as [number, number, number],
    );
}

/** The darkest share a shade keeps of any channel at a point (0 = black, 1 = untouched). */
export function shadeStrength(scrim: Scrim, x: number, y: number): number {
  return 1 - Math.max(...scrim(x, y));
}

/** A layer as a CSS gradient in px (the admin preview draws the page's shade from these, multiplied). */
export function layerGradient(layer: Layer): string {
  const direction = { left: "to right", right: "to left", top: "to bottom", bottom: "to top" }[layer.from];
  const px = (n: number) => `${+n.toFixed(1)}px`;
  const navy = SHADE_RGB.join(" ");
  const stops = EASE.map(
    ([t, k]) => `rgb(${navy} / ${+(layer.alpha * k).toFixed(3)}) ${px(layer.solid + (layer.end - layer.solid) * t)}`,
  );
  return `linear-gradient(${direction}, rgb(${navy} / ${layer.alpha}) 0px, ${stops.join(", ")})`;
}

/** A piece of hero text and the contrast it needs. */
export interface HeroText {
  name: "nav links" | "headline" | "map link" | "trail card" | "story bars" | "legal links" | "photo credit";
  box: TextBox;
  /** WCAG AA: 3 for large text and the bars, 4.5 otherwise. */
  min: number;
  /** The text colour. */
  rgb: [number, number, number];
  /** A frosted backing under the text, on top of the shade (FROST_RGB at this alpha). */
  tint?: number;
}

export interface Preview {
  name: "desktop" | "phone";
  /** The side the headline sits on (desktop; phones centre it). */
  side: TextSide;
  viewport: Viewport;
  texts: HeroText[];
  layers: Layer[];
  /** The model: the shade at any point (for the checks). */
  scrim: Scrim;
  /** The shade as the page draws it, as a CSS background (the admin preview). */
  background: string;
}

interface Boxes {
  headline: TextBox;
  nav: TextBox;
  map: TextBox;
  card: TextBox;
  bars: TextBox;
  legal: TextBox;
  credit: TextBox;
}

/**
 * Where each text sits on the page (measured in headless Chrome, 2026-12-13,
 * winter words, a linked trail's card with its weather line). The credit is
 * widened for longer ones; on phones it can take two lines.
 */
const BOXES: Record<Preview["name"], Boxes> = {
  desktop: {
    headline: { left: 0.06, top: 0.253, right: 0.42, bottom: 0.473 },
    nav: { left: 0.885, top: 0.033, right: 0.975, bottom: 0.06 },
    map: { left: 0.06, top: 0.597, right: 0.154, bottom: 0.622 },
    card: { left: 0.06, top: 0.796, right: 0.269, bottom: 0.973 },
    bars: { left: 0.472, top: 0.954, right: 0.572, bottom: 0.96 },
    legal: { left: 0.926, top: 0.953, right: 0.983, bottom: 0.973 },
    credit: { left: 0.7, top: 0.929, right: 0.983, bottom: 0.949 },
  },
  phone: {
    headline: { left: 0.062, top: 0.12, right: 0.938, bottom: 0.228 },
    nav: { left: 0.607, top: 0.023, right: 0.915, bottom: 0.049 },
    map: { left: 0.327, top: 0.342, right: 0.673, bottom: 0.369 },
    card: { left: 0.041, top: 0.728, right: 0.959, bottom: 0.917 },
    bars: { left: 0.345, top: 0.939, right: 0.655, bottom: 0.943 },
    legal: { left: 0.041, top: 0.964, right: 0.253, bottom: 0.986 },
    credit: { left: 0.3, top: 0.94, right: 0.959, bottom: 0.986 },
  },
};

const WHITE: [number, number, number] = [255, 255, 255];
/** --summer-cream (#fefae0): the navbar's links over the photo. */
const CREAM: [number, number, number] = [0xfe, 0xfa, 0xe0];

/** The headline first: the busyness check reads texts[0]. */
function texts(b: Boxes): HeroText[] {
  return [
    { name: "headline", box: b.headline, min: 3, rgb: WHITE },
    { name: "nav links", box: b.nav, min: 4.5, rgb: CREAM, tint: SCRIM.card },
    { name: "map link", box: b.map, min: 4.5, rgb: WHITE },
    { name: "trail card", box: b.card, min: 4.5, rgb: WHITE, tint: SCRIM.card },
    { name: "story bars", box: b.bars, min: 3, rgb: WHITE },
    { name: "legal links", box: b.legal, min: 4.5, rgb: WHITE },
    { name: "photo credit", box: b.credit, min: 4.5, rgb: WHITE },
  ];
}

/** A box mirrored left to right. */
function mirror(box: TextBox): TextBox {
  return { left: 1 - box.right, top: box.top, right: 1 - box.left, bottom: box.bottom };
}

function preview(name: Preview["name"], viewport: Viewport, layers: Layer[], side: TextSide = "left"): Preview {
  const boxes = BOXES[name];
  // Text on the right: the headline column (headline, map link) moves across.
  const placed = side === "right" ? { ...boxes, headline: mirror(boxes.headline), map: mirror(boxes.map) } : boxes;
  return {
    name,
    side,
    viewport,
    texts: texts(placed),
    layers,
    scrim: heroScrim(viewport, layers),
    background: layers.filter((layer) => layer.alpha > 0).map(layerGradient).join(", "),
  };
}

const DESKTOP_VIEWPORT = { width: 1440, height: 900 };
const PHONE_VIEWPORT = { width: 390, height: 844 };

function desktop(side: TextSide): Preview {
  return preview(
    "desktop",
    DESKTOP_VIEWPORT,
    [
      {
        from: side,
        alpha: SCRIM.side,
        solid: SCRIM.sideSolid * DESKTOP_VIEWPORT.width,
        end: SCRIM.sideEnd * DESKTOP_VIEWPORT.width,
      },
      { from: "bottom", alpha: SCRIM.foot, solid: SCRIM.footSolid * REM, end: SCRIM.footEnd * REM },
    ],
    side,
  );
}

/** The page at 1440 x 900 with the text on `side`, and a 390 x 844 phone (always centred). */
export function previewsFor(side: TextSide = "left"): Preview[] {
  return [desktop(side), PREVIEWS[1]];
}

/** The landing page at 1440 x 900 (text on the left), and a 390 x 844 phone. */
export const PREVIEWS: Preview[] = [
  desktop("left"),
  preview("phone", PHONE_VIEWPORT, [
    {
      from: "top",
      alpha: SCRIM.phoneTop,
      solid: SCRIM.phoneTopSolid * PHONE_VIEWPORT.height,
      end: SCRIM.phoneTopEnd * PHONE_VIEWPORT.height,
    },
    { from: "bottom", alpha: SCRIM.phoneFoot, solid: SCRIM.phoneFootSolid * REM, end: SCRIM.phoneFootEnd * REM },
  ]),
];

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
 * The shade multiplied into a pixel, then the frosted backing over that (if
 * any), the way the browser blends (in gamma-encoded sRGB): returns
 * [text, background] luminance.
 */
function blend(
  rgb: [number, number, number],
  keep: [number, number, number],
  tint: number,
  text: [number, number, number],
): [number, number] {
  const bg = rgb.map((c, i) => c * keep[i] * (1 - tint) + FROST_RGB[i] * tint) as [number, number, number];
  return [relativeLuminance(...text), relativeLuminance(...bg)];
}

/**
 * `pixels` is RGBA (ImageData.data) of the image at `image` size; a small
 * rendition is plenty. `tint` is extra black under the text (the card's).
 */
export function checkReadability(
  pixels: ArrayLike<number>,
  image: Viewport,
  viewport: Viewport,
  box: TextBox,
  focalX: number,
  focalY: number,
  scrim: Scrim,
  { rgb = [255, 255, 255], tint = 0 }: { rgb?: [number, number, number]; tint?: number } = {},
): ContrastResult {
  const { x: ox, y: oy, scale } = visibleRect(image, viewport, focalX, focalY);
  const steps = 48;
  const ratios: number[] = [];
  const grid: number[][] = [];
  for (let j = 0; j < steps; j++) {
    const vy = box.top + ((box.bottom - box.top) * (j + 0.5)) / steps;
    const row: number[] = [];
    for (let i = 0; i < steps; i++) {
      const vx = box.left + ((box.right - box.left) * (i + 0.5)) / steps;
      const keep = scrim(vx, vy);
      const px = Math.min(image.width - 1, Math.max(0, Math.floor(ox + (vx * viewport.width) / scale)));
      const py = Math.min(image.height - 1, Math.max(0, Math.floor(oy + (vy * viewport.height) / scale)));
      const k = (py * image.width + px) * 4;
      const [text, bg] = blend([pixels[k], pixels[k + 1], pixels[k + 2]], keep, tint, rgb);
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
  { credited = true, carded = true, side = "left" }: { credited?: boolean; carded?: boolean; side?: TextSide } = {},
): TextCheck[] {
  const checks: TextCheck[] = [];
  for (const { name, viewport, texts, scrim } of previewsFor(side)) {
    for (const text of texts) {
      if (text.name === "photo credit" && !credited) continue;
      if (text.name === "trail card" && !carded) continue;
      const { contrast } = checkReadability(pixels, image, viewport, text.box, focalX, focalY, scrim, text);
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
  side: TextSide = "left",
): string[] {
  const warnings: string[] = [];
  const fix = "Try the other text side, another focal point, or another photo.";
  for (const check of heroTextChecks(pixels, image, focalX, focalY, { side })) {
    if (!check.passes) {
      warnings.push(
        `On ${check.preview}, the photo is too bright behind the ${check.text} (contrast ${check.contrast.toFixed(1)}:1, ` +
          `needs ${check.min}:1): don't use it as is. ${fix}`,
      );
    }
  }
  for (const { name, viewport, texts, scrim } of previewsFor(side)) {
    const { busyness } = checkReadability(pixels, image, viewport, texts[0].box, focalX, focalY, scrim);
    if (busyness > MAX_BUSYNESS) warnings.push(`On ${name}, the photo is busy behind the headline; the text may be hard to read. ${fix}`);
  }
  return warnings;
}

/** The side with no warnings (contrast or busyness), preferring `preferred`; null when neither. */
export function readableSide(
  pixels: ArrayLike<number>,
  image: Viewport,
  focalX: number,
  focalY: number,
  preferred: TextSide = "left",
): TextSide | null {
  const other: TextSide = preferred === "left" ? "right" : "left";
  for (const side of [preferred, other]) {
    if (readabilityWarnings(pixels, image, focalX, focalY, side).length === 0) return side;
  }
  return null;
}
