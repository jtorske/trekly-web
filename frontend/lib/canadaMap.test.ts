import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CANADA_BOUNDS, PROVINCE_BOUNDS, VIEW_LIMITS, canadaMinZoom, constrainView, homeArea } from "./canadaMap.ts";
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

type Ring = [number, number][];
const maskFile = new URL("../public/geo/outside-canada.json", import.meta.url);
const mask = JSON.parse(readFileSync(maskFile, "utf8")) as GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon>;
const maskPolygons = (mask.geometry.type === "Polygon" ? [mask.geometry.coordinates] : mask.geometry.coordinates) as Ring[][];

/** Twice the ring's area in lng/lat: positive counter-clockwise. */
function signedArea(ring: Ring): number {
  let a = 0;
  for (let i = 0; i < ring.length - 1; i++) a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return a;
}

function inRing(ring: Ring, lng: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Whether the veil covers this point: inside a polygon's outer ring and none of its holes. */
function veiled(lng: number, lat: number): boolean {
  return maskPolygons.some(([outer, ...holes]) => inRing(outer, lng, lat) && !holes.some((h) => inRing(h, lng, lat)));
}

const CLEAR: Record<string, [number, number]> = {
  Victoria: [-123.3656, 48.4284],
  Whitehorse: [-135.0568, 60.7212],
  Iqaluit: [-68.517, 63.7467],
  Calgary: [-114.0719, 51.0447],
  Windsor: [-83.0364, 42.3149],
  Toronto: [-79.3832, 43.6532],
  Ottawa: [-75.6972, 45.4215],
  Montreal: [-73.5673, 45.5017],
  "Quebec City": [-71.208, 46.8139],
  Gaspé: [-64.4869, 48.8317],
  Fredericton: [-66.6431, 45.9636],
  Halifax: [-63.5752, 44.6488],
  Charlottetown: [-63.1311, 46.2382],
  "St. John's": [-52.7126, 47.5615],
  "Sydney NS": [-60.1942, 46.1368],
  Churchill: [-94.165, 58.7684],
  // Islands and the far edges.
  "Point Pelee": [-82.51, 41.93],
  "Haida Gwaii": [-132.07, 53.25],
  "Sable Island": [-59.91, 43.93],
  "Alert, Ellesmere Island": [-62.35, 82.5],
  // Canada's waters, never darker than its land.
  "Hudson Bay": [-85, 60],
  "James Bay": [-80.5, 53],
  "Gulf of St. Lawrence": [-62, 48.5],
  "Georgian Bay": [-80.9, 45.3],
  "Foxe Basin": [-79, 66],
  "Ungava Bay": [-67.5, 59.5],
  "Hudson Strait": [-70, 62],
  "Lancaster Sound": [-84, 74.2],
};

const VEILED: Record<string, [number, number]> = {
  Detroit: [-83.0458, 42.3314],
  Buffalo: [-78.8784, 42.8864],
  Seattle: [-122.3321, 47.6062],
  Boston: [-71.0589, 42.3601],
  Anchorage: [-149.9003, 61.2181],
  "Lake Erie, US side": [-81.6, 41.75],
  "Open Atlantic": [-50, 40],
  "Open Pacific": [-140, 45],
  Greenland: [-45, 70],
};

for (const [place, [lng, lat]] of Object.entries(CLEAR)) {
  test(`the veil leaves ${place} clear`, () => assert.equal(veiled(lng, lat), false));
}
for (const [place, [lng, lat]] of Object.entries(VEILED)) {
  test(`the veil covers ${place}`, () => assert.equal(veiled(lng, lat), true));
}

test("the veil's rings wind as MapLibre needs: outer counter-clockwise, holes clockwise, all closed", () => {
  assert.ok(maskPolygons.length >= 1);
  for (const [outer, ...holes] of maskPolygons) {
    assert.ok(signedArea(outer) > 0, "outer ring counter-clockwise");
    for (const hole of holes) assert.ok(signedArea(hole) < 0, "hole clockwise");
    for (const ring of [outer, ...holes]) assert.deepEqual(ring[0], ring.at(-1));
  }
  // The world, out to Web Mercator's edge.
  const xs = maskPolygons.flatMap(([outer]) => outer.map((p) => p[0]));
  assert.ok(Math.min(...xs) <= -180 && Math.max(...xs) >= 180);
});

test("the veil stays a small download", () => {
  assert.ok(readFileSync(maskFile).length < 100 * 1024);
});
