import test from "node:test";
import assert from "node:assert/strict";
import {
  fallbackSrc,
  KEN_BURNS_ZOOM,
  LANDSCAPE_MEDIA,
  landscapeSizes,
  PORTRAIT_MEDIA,
  PORTRAIT_SIZES,
  pictureSources,
  preloads,
  srcSet,
} from "./heroPicture.ts";
import { photoFromApi, type ApiHeroImage, type HeroRendition, type HeroSources } from "./landingPhotos.ts";

const BASE = "https://x.supabase.co/storage/v1/object/public/trail-photos/landing/a";
const r = (w: number, h: number, kind = "l", avif = true): HeroRendition => {
  const name = kind === "l" ? `${kind}${w}` : `${kind}${w}x${h}`;
  return { w, h, webp: `${BASE}-${name}.webp`, avif: avif ? `${BASE}-${name}.avif` : null };
};
const SOURCES: HeroSources = {
  landscape: [1280, 1920, 2560, 3200, 3840].map((w) => r(w, Math.round(w / 1.5))),
  portrait: [r(1080, 1920, "p"), r(1440, 2560, "p")],
  portraitPosition: "26.7% 30%",
};

/** What a browser picks from a srcset: the smallest candidate covering slot × DPR (else the largest). */
function pick(set: string, slotPx: number, dpr: number): number {
  const widths = set.split(", ").map((c) => Number(c.split(" ")[1].replace("w", ""))).sort((a, b) => a - b);
  return widths.find((w) => w >= slotPx * dpr) ?? widths[widths.length - 1];
}

test("hero picture: tall screens try the portrait crop first, then the landscape AVIF; the img is WebP", () => {
  const sources = pictureSources(SOURCES);
  assert.deepEqual(sources.map((s) => [s.media ?? "all", s.type]), [
    [PORTRAIT_MEDIA, "image/avif"],
    [PORTRAIT_MEDIA, "image/webp"],
    ["all", "image/avif"],
  ]);
  assert.equal(sources[2].sizes, "calc(max(100vw, 150vh) * 1.06)");
  assert.ok(srcSet(SOURCES.landscape, "webp").includes(`${BASE}-l3840.webp 3840w`));
  assert.equal(fallbackSrc(SOURCES), `${BASE}-l1920.webp`);
});

/** The landscape slot in CSS px: the photo covering a w x h screen, zoomed. */
const slot = (aspect: number, w: number, h: number) => Math.max(w, aspect * h) * KEN_BURNS_ZOOM;

test("hero picture: sizes counts the cover crop and the 1.06 zoom, so big screens get a size up", () => {
  const landscape = srcSet(SOURCES.landscape, "avif");
  // 1920 x 1080: 2035 px painted at DPR 1 -> 2560 (100vw alone would stop at 1920); DPR 2 -> 3840.
  assert.equal(pick(landscape, slot(1.5, 1920, 1080), 1), 2560);
  assert.equal(pick(landscape, slot(1.5, 1920, 1080), 2), 3840);
  // 1440 x 900: 1526 px -> 1920 at DPR 1, 3200 at DPR 2.
  assert.equal(pick(landscape, slot(1.5, 1440, 900), 1), 1920);
  assert.equal(pick(landscape, slot(1.5, 1440, 900), 2), 3200);
  // A 5:3 photo on 1440 x 900 is height-bound: 1509 px before the zoom.
  assert.equal(landscapeSizes([r(3840, 2290)]), "calc(max(100vw, 167.7vh) * 1.06)");
  assert.equal(landscapeSizes([]), "calc(100vw * 1.06)");
});

test("hero picture: phones get the 1080 px crop at any DPR (a 360 px slot), tablets the 1440 px one", () => {
  assert.ok(PORTRAIT_SIZES.startsWith("(max-width: 500px) 360px"));
  const portrait = srcSet(SOURCES.portrait, "avif");
  assert.equal(pick(portrait, 360, 3), 1080);
  assert.equal(pick(portrait, 360, 2), 1080);
  // An 820 x 1180 tablet: max(820, 1180 x 9/16 = 664) = 820 px at DPR 2.
  assert.equal(pick(portrait, 820, 2), 1440);
});

test("hero picture: preloads one set per screen shape, AVIF when every size has it", () => {
  const [wide, tall] = preloads(SOURCES);
  assert.equal(wide.media, LANDSCAPE_MEDIA);
  assert.equal(wide.type, "image/avif");
  assert.equal(wide.href, `${BASE}-l1920.avif`);
  assert.equal(wide.sizes, landscapeSizes(SOURCES.landscape));
  assert.equal(tall.media, PORTRAIT_MEDIA);
  assert.equal(tall.type, "image/avif");
  assert.equal(tall.sizes, PORTRAIT_SIZES);
  const webpOnly = { ...SOURCES, landscape: SOURCES.landscape.map((x) => ({ ...x, avif: null })), portrait: [] };
  const only = preloads(webpOnly);
  assert.equal(only.length, 1);
  assert.equal(only[0].media, "all");
  assert.equal(only[0].type, "image/webp");
  assert.equal(only[0].href, `${BASE}-l1920.webp`);
  assert.deepEqual(pictureSources(webpOnly), []);
});

test("hero picture: the API's sources are mapped and sorted, unsafe links dropped; older photos have none", () => {
  const api: ApiHeroImage = {
    id: "a", url: `${BASE}-l1600.webp`, medium_url: "", small_url: "", width: 4000, height: 2667, focal_x: 10,
    focal_y: 30, title: null, author: "A", license: "CC0", license_url: null, source_url: null, alt: "x",
    sources: {
      landscape: [r(1600, 1067), r(640, 427), { ...r(1080, 720), webp: "javascript:alert(1)" }],
      portrait: [r(1080, 1920, "p")],
      portrait_x: 26.7,
      portrait_y: 30,
    },
  };
  const photo = photoFromApi(api);
  assert.deepEqual(photo.sources?.landscape.map((x) => x.w), [640, 1600]);
  assert.equal(photo.sources?.portraitPosition, "26.7% 30%");
  assert.equal(photoFromApi({ ...api, sources: null }).sources, null);
});
