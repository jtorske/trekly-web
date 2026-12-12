import type { Bounds } from "./exploreFilters.ts";
import { OUTSIDE_CANADA, type HomeCode, type ProvinceCode } from "./provinces.ts";

/**
 * Explore's map stays on Canada: the view it opens on, how far it can pan
 * and zoom out, the fade outside it, and the areas a home province opens on.
 */

/** The country, for the default view (every trail sits inside it). */
export const CANADA_BOUNDS: Bounds = { west: -141, south: 41.7, east: -52.6, north: 70 };

/**
 * How far the map can show: Canada with a margin, so coastal and border
 * trails (the Yukon by Alaska, Point Pelee, Cape Spear) are never cut off
 * at the edge, and the view never drifts off over the US or the oceans.
 */
export const VIEW_LIMITS: Bounds = { west: -146, south: 39.5, east: -47.5, north: 72 };

/** The default view's padding, in pixels. */
export const CANADA_PADDING = 24;

/** Each province's or territory's area, roughly (the northern territories stop at the limits). */
export const PROVINCE_BOUNDS: Record<ProvinceCode, Bounds> = {
  AB: { west: -120, south: 49, east: -110, north: 60 },
  BC: { west: -139.1, south: 48.2, east: -114, north: 60 },
  MB: { west: -102, south: 49, east: -88.9, north: 60 },
  NB: { west: -69.1, south: 44.6, east: -63.7, north: 48.1 },
  NL: { west: -67.8, south: 46.6, east: -52.6, north: 60.4 },
  NS: { west: -66.4, south: 43.4, east: -59.7, north: 47.1 },
  NT: { west: -136.5, south: 60, east: -101.9, north: 72 },
  NU: { west: -120, south: 60, east: -61, north: 72 },
  ON: { west: -95.2, south: 41.7, east: -74.3, north: 56.9 },
  PE: { west: -64.5, south: 45.9, east: -61.9, north: 47.1 },
  QC: { west: -79.8, south: 45, east: -57.1, north: 62.6 },
  SK: { west: -110, south: 49, east: -101.4, north: 60 },
  YT: { west: -141, south: 60, east: -123.8, north: 69.7 },
};

/** Where a hiker's home province opens the map; null for none or outside Canada. */
export function homeArea(home: HomeCode | null | undefined): Bounds | null {
  if (!home || home === OUTSIDE_CANADA) return null;
  return PROVINCE_BOUNDS[home] ?? null;
}

/** MapLibre's tiles are 512 px at zoom 0. */
const TILE = 512;
/** Web Mercator stops here. */
const MAX_LAT = 85.0511;

const mercX = (lng: number) => (lng + 180) / 360;
function mercY(lat: number): number {
  const clamped = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
  const rad = (clamped * Math.PI) / 180;
  return (1 - Math.log(Math.tan(Math.PI / 4 + rad / 2)) / Math.PI) / 2;
}

/**
 * The furthest out a map of this size zooms: all of Canada, and no more.
 * (On a tall phone, Canada's whole width also takes in a lot of sky and
 * sea north and south; outside Canada is faded.)
 */
export function canadaMinZoom(width: number, height: number, padding = CANADA_PADDING): number {
  const w = Math.max(1, width - 2 * padding);
  const h = Math.max(1, height - 2 * padding);
  const dx = mercX(CANADA_BOUNDS.east) - mercX(CANADA_BOUNDS.west);
  const dy = mercY(CANADA_BOUNDS.south) - mercY(CANADA_BOUNDS.north);
  // A hair further out, so rounding never stops the fit to all of Canada.
  return Math.max(0, Math.log2(Math.min(w / dx, h / dy) / TILE) - 0.01);
}

/** Where an edge rule lets the centre go on one axis: edges inside the limits, or the limits inside the view. */
function clampAxis(center: number, half: number, low: number, high: number): number {
  const a = low + half;
  const b = high - half;
  return Math.min(Math.max(a, b), Math.max(Math.min(a, b), center));
}

/**
 * MapLibre's transformConstrain for a map of this size: zoomed in, the
 * view's edges stay inside VIEW_LIMITS; zoomed out past them (a tall phone
 * showing all of Canada's width), the limits stay whole and centred in view.
 * Never closer out than `minZoom`.
 */
export function constrainView(
  lng: number,
  lat: number,
  zoom: number,
  width: number,
  height: number,
  minZoom = 0,
): { lng: number; lat: number; zoom: number } {
  const z = Math.max(zoom, minZoom);
  const world = TILE * 2 ** z;
  const x = clampAxis(mercX(lng), width / world / 2, mercX(VIEW_LIMITS.west), mercX(VIEW_LIMITS.east));
  const y = clampAxis(mercY(lat), height / world / 2, mercY(VIEW_LIMITS.north), mercY(VIEW_LIMITS.south));
  return { lng: x * 360 - 180, lat: (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI, zoom: z };
}

/**
 * The mask that fades everything outside Canada: one polygon over the
 * region with Canada's outline (public/geo/canada-outline.json) cut out.
 */
export function outsideCanada(rings: [number, number][][]): GeoJSON.Feature<GeoJSON.Polygon> {
  const outer: [number, number][] = [
    [-180, -MAX_LAT],
    [180, -MAX_LAT],
    [180, MAX_LAT],
    [-180, MAX_LAT],
    [-180, -MAX_LAT],
  ];
  return { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [outer, ...rings] } };
}
