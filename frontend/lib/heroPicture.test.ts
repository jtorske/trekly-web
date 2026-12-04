import test from "node:test";
import assert from "node:assert/strict";
import {
  fallbackSrc,
  LANDSCAPE_MEDIA,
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
  landscape: [640, 1080, 1600, 2400, 3200].map((w) => r(w, Math.round(w / 1.5))),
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
  assert.equal(sources[2].sizes, "100vw");
  assert.ok(srcSet(SOURCES.landscape, "webp").includes(`${BASE}-l3200.webp 3200w`));
  assert.equal(fallbackSrc(SOURCES), `${BASE}-l1600.webp`);
});

test("hero picture: 1440 px at DPR 2 gets the 3200 px file, 1440 at DPR 1 1600, 1920 at DPR 1 2400", () => {
  const landscape = srcSet(SOURCES.landscape, "avif");
  assert.equal(pick(landscape, 1440, 2), 3200);
  assert.equal(pick(landscape, 1440, 1), 1600);
  assert.equal(pick(landscape, 1920, 1), 2400);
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
  assert.equal(wide.href, `${BASE}-l1600.avif`);
  assert.equal(wide.sizes, "100vw");
  assert.equal(tall.media, PORTRAIT_MEDIA);
  assert.equal(tall.type, "image/avif");
  assert.equal(tall.sizes, PORTRAIT_SIZES);
  const webpOnly = { ...SOURCES, landscape: SOURCES.landscape.map((x) => ({ ...x, avif: null })), portrait: [] };
  const only = preloads(webpOnly);
  assert.equal(only.length, 1);
  assert.equal(only[0].media, "all");
  assert.equal(only[0].type, "image/webp");
  assert.equal(only[0].href, `${BASE}-l1600.webp`);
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
