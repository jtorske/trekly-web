/**
 * The landing page's search bar (app/landing/TrailSearch.tsx): what its
 * dropdown suggests and where each suggestion goes. "Near me" always comes
 * first; then, as the visitor types, matching trails (from the API), parks
 * (GET /api/search-places) and towns (TOWNS below). Enter with nothing picked
 * opens Explore with the typed query.
 */
import { exploreHref, formatMapView } from "./exploreFilters.ts";

export type SuggestionKind = "near" | "trail" | "park" | "town";

export interface Suggestion {
  kind: SuggestionKind;
  /** Unique within the list (the option's DOM id is built from it). */
  key: string;
  label: string;
  /** The quieter text on the right: where a trail is, how many trails a park has. */
  detail: string;
  href: string;
}

/** A park from GET /api/search-places. */
export interface PlacePark {
  name: string;
  /** Province code of most of its trails, e.g. "AB". */
  province: string | null;
  trails: number;
}

/** What a trail suggestion needs from a search result. */
export interface PlaceTrail {
  id: string;
  slug?: string | null;
  name: string;
  park_name?: string | null;
  region?: string | null;
}

export interface Town {
  name: string;
  province: string;
  latitude: number;
  longitude: number;
}

/**
 * Towns with trails around them: each had at least two of the catalogue's
 * trailheads within 50 km on 2026-12-12. Picking one opens Explore's map
 * there, with the list following the map.
 */
export const TOWNS: Town[] = [
  { name: "Banff", province: "AB", latitude: 51.1784, longitude: -115.5708 },
  { name: "Canmore", province: "AB", latitude: 51.0892, longitude: -115.3593 },
  { name: "Lake Louise", province: "AB", latitude: 51.4254, longitude: -116.1773 },
  { name: "Jasper", province: "AB", latitude: 52.8737, longitude: -118.0814 },
  { name: "Waterton Park", province: "AB", latitude: 49.0503, longitude: -113.9136 },
  { name: "Bragg Creek", province: "AB", latitude: 50.9486, longitude: -114.5706 },
  { name: "Field", province: "BC", latitude: 51.3952, longitude: -116.4886 },
  { name: "Golden", province: "BC", latitude: 51.2985, longitude: -116.9631 },
  { name: "Revelstoke", province: "BC", latitude: 50.9981, longitude: -118.1957 },
  { name: "Whistler", province: "BC", latitude: 50.1163, longitude: -122.9574 },
  { name: "Squamish", province: "BC", latitude: 49.7016, longitude: -123.1558 },
  { name: "Pemberton", province: "BC", latitude: 50.32, longitude: -122.803 },
  { name: "Vancouver", province: "BC", latitude: 49.2827, longitude: -123.1207 },
  { name: "Ucluelet", province: "BC", latitude: 48.942, longitude: -125.5466 },
  { name: "Tobermory", province: "ON", latitude: 45.2534, longitude: -81.6646 },
  { name: "Gaspé", province: "QC", latitude: 48.8316, longitude: -64.4869 },
  { name: "Ingonish", province: "NS", latitude: 46.695, longitude: -60.384 },
  { name: "Chéticamp", province: "NS", latitude: 46.639, longitude: -60.949 },
  { name: "Alma", province: "NB", latitude: 45.6, longitude: -64.95 },
  { name: "Rocky Harbour", province: "NL", latitude: 49.66, longitude: -57.915 },
  { name: "St. John's", province: "NL", latitude: 47.5615, longitude: -52.7126 },
  { name: "Waskesiu Lake", province: "SK", latitude: 53.92, longitude: -106.08 },
];

/** Zoom for a town's map: about 50 km around it on a laptop screen. */
export const TOWN_ZOOM = 9;

export const MAX_TRAILS = 5;
export const MAX_PARKS = 3;
export const MAX_TOWNS = 3;

/** Lower case, accents dropped, so "gaspe" finds Gaspé. */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

/** 0: the name starts with the query; 1: a later word does; 2: it's inside a word; -1: no match. */
export function matchRank(name: string, query: string): number {
  const n = fold(name);
  const q = fold(query);
  if (!q) return -1;
  if (n.startsWith(q)) return 0;
  if (n.includes(` ${q}`) || n.includes(`-${q}`)) return 1;
  return n.includes(q) ? 2 : -1;
}

/** Names matching the query, best match first, then the list's own order. */
export function bestMatches<T>(items: T[], query: string, name: (item: T) => string, max: number): T[] {
  return items
    .map((item, index) => ({ item, index, rank: matchRank(name(item), query) }))
    .filter((entry) => entry.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, max)
    .map((entry) => entry.item);
}

export const NEAR_ME_HREF = exploreHref({ near: true, sort: "nearest" });

export function queryHref(query: string): string {
  return exploreHref({ q: query.trim() });
}

/** Explore's map around the town; phones open the map view (their list ignores the map). */
export function townHref(town: Town, phone = false): string {
  const params = new URLSearchParams({
    map: formatMapView({ lat: town.latitude, lng: town.longitude, zoom: TOWN_ZOOM }),
  });
  if (phone) params.set("view", "map");
  return `/trail-list?${params}`;
}

function trailCount(n: number): string {
  return n === 1 ? "1 trail" : `${n} trails`;
}

/** Where a trail is, for its suggestion: its park, else its region. */
function trailDetail(trail: PlaceTrail): string {
  return trail.park_name || trail.region || "Trail";
}

/**
 * The dropdown's rows: "Near me", then (once there's a query) trails, parks
 * and towns that match it.
 */
export function buildSuggestions({
  query,
  trails,
  parks,
  phone = false,
  trailHref,
}: {
  query: string;
  trails: PlaceTrail[];
  parks: PlacePark[];
  phone?: boolean;
  trailHref: (trail: PlaceTrail) => string;
}): Suggestion[] {
  const near: Suggestion = {
    kind: "near",
    key: "near",
    label: "Near me",
    detail: "Trails closest to you",
    href: NEAR_ME_HREF,
  };
  if (fold(query).length < 2) return [near];
  return [
    near,
    ...trails.slice(0, MAX_TRAILS).map((trail) => ({
      kind: "trail" as const,
      key: `trail-${trail.id}`,
      label: trail.name,
      detail: trailDetail(trail),
      href: trailHref(trail),
    })),
    ...bestMatches(parks, query, (park) => park.name, MAX_PARKS).map((park) => ({
      kind: "park" as const,
      key: `park-${fold(park.name).replace(/[^a-z0-9]+/g, "-")}`,
      label: park.name,
      detail: `Park · ${trailCount(park.trails)}`,
      href: exploreHref({ parks: [park.name] }),
    })),
    ...bestMatches(TOWNS, query, (town) => town.name, MAX_TOWNS).map((town) => ({
      kind: "town" as const,
      key: `town-${fold(town.name).replace(/[^a-z0-9]+/g, "-")}`,
      label: town.name,
      detail: `Town · ${town.province}`,
      href: townHref(town, phone),
    })),
  ];
}
