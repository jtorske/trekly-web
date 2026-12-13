import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHeroRotation, heroMode, type HeroConditions } from "./heroRotation.ts";
import {
  DEFAULT_HERO_SETTINGS,
  LANDING_PHOTOS,
  MAX_HERO_PHOTOS,
  WINTER_LANDING_PHOTOS,
  creditLine,
  focalPosition,
  heroSetFor,
  photoFromApi,
  sourceSite,
  type ApiHeroImage,
  type ApiHeroSets,
} from "./landingPhotos.ts";
import { moveItem, tabImages } from "./landingHeroList.ts";
import { CREDIT_LICENSES, licenseOption } from "./heroCredit.ts";
import type { AdminHeroImage } from "./landingHeroAdminApi.ts";

function image(id: string, overrides: Partial<ApiHeroImage> = {}): ApiHeroImage {
  return {
    id,
    url: `https://x.supabase.co/storage/v1/object/public/trail-photos/landing/${id}-full.webp`,
    medium_url: `https://x.supabase.co/storage/v1/object/public/trail-photos/landing/${id}-medium.webp`,
    small_url: `https://x.supabase.co/storage/v1/object/public/trail-photos/landing/${id}-small.webp`,
    width: 1920,
    height: 1280,
    focal_x: 50,
    focal_y: 50,
    title: `Place ${id}`,
    author: `Author ${id}`,
    license: "CC BY-SA 4.0",
    license_url: "https://creativecommons.org/licenses/by-sa/4.0/",
    source_url: `https://commons.wikimedia.org/wiki/File:${id}.jpg`,
    alt: `Photo ${id}`,
    ...overrides,
  };
}

const SETTINGS = { interval_ms: 9000, transition: "crossfade", transition_ms: 800, rotate: true };

function sets(winter: ApiHeroImage[], summer: ApiHeroImage[]): ApiHeroSets {
  return { winter: { settings: SETTINGS, images: winter }, summer: { settings: { ...SETTINGS, rotate: false }, images: summer } };
}

// ---------------------------------------------------------------- season selection

test("the winter set shows in winter, the summer set otherwise", () => {
  const data = sets([image("w1"), image("w2")], [image("s1")]);
  const winter = heroSetFor("winter", data);
  assert.equal(winter.from, "admin");
  assert.deepEqual(winter.photos.map((p) => p.alt), ["Photo w1", "Photo w2"]);
  assert.deepEqual(winter.settings, { intervalMs: 9000, fadeMs: 800, rotate: true });
  for (const season of ["summer", null] as const) {
    const summer = heroSetFor(season, data);
    assert.deepEqual(summer.photos.map((p) => p.alt), ["Photo s1"]);
    assert.equal(summer.settings.rotate, false);
  }
});

test("an empty set, or no answer from the API, falls back to the built-in photos", () => {
  const data = sets([], [image("s1")]);
  assert.deepEqual(heroSetFor("winter", data), { photos: WINTER_LANDING_PHOTOS, settings: DEFAULT_HERO_SETTINGS, from: "built-in" });
  assert.equal(heroSetFor("summer", null).photos, LANDING_PHOTOS);
  assert.equal(heroSetFor("winter", null).photos, WINTER_LANDING_PHOTOS);
  assert.equal(heroSetFor(null, sets([image("w")], [])).photos, LANDING_PHOTOS);
});

test("never more than eight photos", () => {
  const many = Array.from({ length: 11 }, (_, i) => image(`w${i}`));
  assert.equal(heroSetFor("winter", sets(many, [])).photos.length, MAX_HERO_PHOTOS);
});

test("the focal point becomes the object-position", () => {
  assert.equal(focalPosition(50, 65), "50% 65%");
  assert.equal(focalPosition(-5, 120), "0% 100%");
  assert.equal(focalPosition(Number.NaN, 33.333), "50% 33.3%");
  assert.equal(photoFromApi(image("a", { focal_x: 20, focal_y: 70 })).position, "20% 70%");
});

// ---------------------------------------------------------------- credits

test("the credit line names place, author and licence, linking only http(s)", () => {
  assert.deepEqual(creditLine(photoFromApi(image("a"))), {
    place: "Place a",
    author: "Author a",
    authorHref: "https://commons.wikimedia.org/wiki/File:a.jpg",
    site: null,
    siteHref: null,
    license: "CC BY-SA 4.0",
    licenseHref: "https://creativecommons.org/licenses/by-sa/4.0/",
  });
  const own = creditLine(photoFromApi(image("b", { title: null, license: "All rights reserved", license_url: null, source_url: "javascript:alert(1)" })));
  assert.deepEqual(own, { place: null, author: "Author b", authorHref: null, site: null, siteHref: null, license: "All rights reserved", licenseHref: null });
  assert.equal(creditLine(LANDING_PHOTOS[0]), null);
  assert.equal(creditLine(WINTER_LANDING_PHOTOS[1])?.author, "Jack Borno");
});

test("the credit always belongs to the photo on show, changing as each crossfade starts", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const photos = [image("a"), image("b"), image("c"), image("d")].map(photoFromApi);
    let shown = 1;
    const credits: string[] = [];
    const rotation = createHeroRotation({
      count: photos.length,
      start: shown,
      intervalMs: 5000,
      // Each photo has loaded by the time it's asked for.
      onPreload: (i) => rotation.loaded(i),
      onShow: (i) => {
        shown = i;
        credits.push(creditLine(photos[shown])!.author!);
      },
    });
    rotation.play();
    for (let ms = 0; ms < 5000 * 6; ms += 100) {
      mock.timers.tick(100);
      // What HeroCarousel renders: the shown photo and its credit, from one index.
      assert.equal(creditLine(photos[rotation.current()])!.author, photos[shown].credit!.author);
    }
    assert.ok(credits.length >= 4, `rotated ${credits.length} times`);
    // Consecutive credits differ: each crossfade brought a new photo's credit.
    for (let i = 1; i < credits.length; i++) assert.notEqual(credits[i], credits[i - 1]);
  } finally {
    mock.timers.reset();
  }
});

// ---------------------------------------------------------------- motion

const MOVING: HeroConditions = { count: 3, rotate: true, reducedMotion: false, tabVisible: true, onScreen: true };

test("rotates only with motion allowed, rotation on, two or more photos, tab visible and hero on screen", () => {
  assert.equal(heroMode(MOVING), "rotating");
  assert.equal(heroMode({ ...MOVING, reducedMotion: true }), "still", "reduced motion shows one photo");
  assert.equal(heroMode({ ...MOVING, reducedMotion: true, tabVisible: false }), "still");
  assert.equal(heroMode({ ...MOVING, rotate: false }), "still");
  assert.equal(heroMode({ ...MOVING, count: 1 }), "still");
  assert.equal(heroMode({ ...MOVING, tabVisible: false }), "paused");
  assert.equal(heroMode({ ...MOVING, onScreen: false }), "paused");
  assert.equal(heroMode({ ...MOVING, hovered: true }), "paused", "resting on the bars or the card pauses");
  assert.equal(heroMode({ ...MOVING, reducedMotion: true, hovered: false }), "still");
});

// ---------------------------------------------------------------- admin list

function adminImage(id: string, season: AdminHeroImage["season"], sort_order: number): AdminHeroImage {
  return { ...image(id), season, sort_order, source: "commons", active: true, created_at: null, trail_id: null };
}

test("a season tab lists its own and both-season photos in order", () => {
  const all = [adminImage("w2", "winter", 2), adminImage("s", "summer", 0), adminImage("b", "all", 1), adminImage("w0", "winter", 0)];
  assert.deepEqual(tabImages(all, "winter").map((i) => i.id), ["w0", "b", "w2"]);
  assert.deepEqual(tabImages(all, "summer").map((i) => i.id), ["s", "b"]);
});

test("moving a card", () => {
  assert.deepEqual(moveItem(["a", "b", "c", "d"], 0, 2), ["b", "c", "a", "d"]);
  assert.deepEqual(moveItem(["a", "b", "c", "d"], 3, 0), ["d", "a", "b", "c"]);
  const same = ["a", "b"];
  assert.equal(moveItem(same, 0, 5), same);
  assert.equal(moveItem(same, 1, 1), same);
});

test("a photo from another source reads \"Photo: author on Site\", the site linked to the photo's page", () => {
  const page = "https://www.pexels.com/photo/snowy-peaks-12345/";
  const line = creditLine(
    photoFromApi(image("p", { source: "external", author: "Jane Doe", license: "Pexels License", license_url: "https://www.pexels.com/license/", source_url: page })),
  );
  assert.deepEqual(line, {
    place: "Place p",
    author: "Jane Doe",
    authorHref: null,
    site: "Pexels",
    siteHref: page,
    license: "Pexels License",
    licenseHref: "https://www.pexels.com/license/",
  });
  // No safe link, no site.
  const unsafe = creditLine(photoFromApi(image("q", { source: "external", source_url: "javascript:alert(1)" })));
  assert.equal(unsafe?.site, null);
});

test("the site comes from the photo page's host", () => {
  assert.equal(sourceSite("https://unsplash.com/photos/abc"), "Unsplash");
  assert.equal(sourceSite("https://images.pexels.com/x.jpg"), "Pexels");
  assert.equal(sourceSite("https://commons.wikimedia.org/wiki/File:X.jpg"), "Wikimedia Commons");
  assert.equal(sourceSite("https://www.example.ca/gallery/1"), "example.ca");
  assert.equal(sourceSite("ftp://example.ca"), null);
  assert.equal(sourceSite(null), null);
});

test("a saved licence name maps back to its option, else Other", () => {
  assert.equal(licenseOption("Pexels License"), "pexels");
  assert.equal(licenseOption("unsplash license"), "unsplash");
  assert.equal(licenseOption("CC0 1.0"), "cc0");
  assert.equal(licenseOption("Pixabay Content License"), "other");
  assert.ok(CREDIT_LICENSES.some((o) => o.value === "other"));
});
