import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CANADA_BOUNDS, PROVINCE_BOUNDS, VIEW_LIMITS, canadaMinZoom, constrainView, homeArea, outsideCanada } from "./canadaMap.ts";
import { searchAreaFor } from "./exploreFilters.ts";

const SIZES = {
  desktopSplit: [860, 900],
  desktopWide: [1440, 820],
  tablet: [820, 1000],
  phone: [390, 700],
};

/** What a map of this size shows at its centre and zoom (as MapLibre's getBounds does). */
function viewAt(width: number, height: number, zoom: number, center: { lng: number; lat: number }) {
  const world = 512 * 2 ** zoom;
  const mercY = (lat: number) => (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2;
  const latOf = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
  const cy = mercY(center.lat);
  const halfLng = (width / world) * 180;
  return {
    west: center.lng - halfLng,
    east: center.lng + halfLng,
    north: latOf(cy - height / world / 2),
    south: latOf(cy + height / world / 2),
  };
}

for (const [name, [width, height]] of Object.entries(SIZES)) {
  test(`${name}: zoomed all the way out, the map shows all of Canada and the list isn't cut to an area`, () => {
    const minZoom = canadaMinZoom(width, height);
    // Wherever it was zoomed out from (Vancouver here), Canada ends up whole in view.
    const c = constrainView(-123.1, 49.3, 0, width, height, minZoom);
    assert.equal(c.zoom, minZoom);
    const view = viewAt(width, height, c.zoom, c);
    assert.ok(view.west <= CANADA_BOUNDS.west && view.east >= CANADA_BOUNDS.east, "every longitude of Canada");
    assert.equal(searchAreaFor(view), undefined);
  });

  test(`${name}: it can't zoom out much past Canada`, () => {
    const minZoom = canadaMinZoom(width, height);
    const view = viewAt(width, height, minZoom, { lng: -96.8, lat: 58.4 });
    // Never the whole world, and no more than about twice Canada's width.
    assert.ok(view.east - view.west < 2 * (CANADA_BOUNDS.east - CANADA_BOUNDS.west), JSON.stringify(view));
    assert.ok(minZoom > 0.5, `minZoom ${minZoom}`);
  });
}

test("a wide desktop map doesn't zoom out past the continent's middle", () => {
  const minZoom = canadaMinZoom(1440, 820);
  const view = viewAt(1440, 820, minZoom, { lng: -96.8, lat: 58.4 });
  assert.ok(view.south > 30, JSON.stringify(view));
});

test("zoomed in, panning stops at the limits: no Texas, Pacific or Atlantic", () => {
  for (const [lng, lat] of [[-100, 30], [-20, 60], [-170, 85]]) {
    const c = constrainView(lng, lat, 5, 860, 900);
    const view = viewAt(860, 900, 5, c);
    const e = 1e-6;
    assert.ok(view.south >= VIEW_LIMITS.south - e && view.north <= VIEW_LIMITS.north + e, JSON.stringify(view));
    assert.ok(view.west >= VIEW_LIMITS.west - e && view.east <= VIEW_LIMITS.east + e, JSON.stringify(view));
  }
  // Somewhere well inside Canada is left alone.
  const banff = constrainView(-115.6, 51.2, 10, 860, 900);
  assert.ok(Math.abs(banff.lng + 115.6) < 1e-9 && Math.abs(banff.lat - 51.2) < 1e-9);
});

test("every trailhead fits on screen with a margin past the furthest ones", () => {
  // Explore's furthest trails (2026-12): Grizzly Lake, Yukon (-138.5, 64.4); East Coast Trail (-52.7); Cape Split (44.4).
  assert.ok(VIEW_LIMITS.west <= -138.5 - 2 && VIEW_LIMITS.east >= -52.7 + 2);
  assert.ok(VIEW_LIMITS.south <= 44.4 - 2 && VIEW_LIMITS.north >= 64.4 + 2);
});

test("home province areas sit inside the limits; outside Canada and unset open on all of Canada", () => {
  for (const [code, b] of Object.entries(PROVINCE_BOUNDS)) {
    assert.ok(b.west >= VIEW_LIMITS.west && b.east <= VIEW_LIMITS.east, code);
    assert.ok(b.south >= VIEW_LIMITS.south && b.north <= VIEW_LIMITS.north, code);
    assert.ok(b.west < b.east && b.south < b.north, code);
  }
  assert.deepEqual(homeArea("BC"), PROVINCE_BOUNDS.BC);
  assert.equal(homeArea("outside"), null);
  assert.equal(homeArea(null), null);
  assert.equal(homeArea(undefined), null);
});

test("the mask covers the world with Canada's outline cut out", () => {
  const outline = JSON.parse(readFileSync(new URL("../public/geo/canada-outline.json", import.meta.url), "utf8")) as {
    rings: [number, number][][];
  };
  assert.ok(outline.rings.length > 20);
  const mask = outsideCanada(outline.rings);
  const [outer, ...holes] = mask.geometry.coordinates;
  assert.equal(holes.length, outline.rings.length);
  assert.deepEqual(outer[0], outer.at(-1));
  for (const hole of holes) assert.deepEqual(hole[0], hole.at(-1), "each ring is closed");
  // Canada's mainland reaches the 49th parallel border and both coasts.
  const all = holes.flat();
  assert.ok(Math.min(...all.map((p) => p[0])) < -140 && Math.max(...all.map((p) => p[0])) > -53);
  assert.ok(Math.min(...all.map((p) => p[1])) < 42.5);
});
