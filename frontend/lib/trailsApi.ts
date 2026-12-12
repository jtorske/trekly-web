import type { Terrain } from "@/lib/terrain";

export interface TrailSummary {
  id: string;
  /** The trail page is /trails/{slug} (see trailHref in lib/site). */
  slug: string;
  name: string;
  region: string;
  terrain: Terrain;
}

export type RouteType = "out_and_back" | "loop" | "point_to_point";

/** An approved, credited trail photo (null on a trail means the topo fallback). */
export interface TrailPhoto {
  hero_url: string;
  /** ~1000 px rendition for phones (the hero's srcset); null when there's none. */
  medium_url?: string | null;
  thumb_url: string;
  width: number;
  height: number;
  photographer: string;
  /** Null for the site owner's own photos, credited by name only. */
  license: string | null;
  license_url: string | null;
  source_url: string | null;
  /** Where it was first published, e.g. "Flickr"; null for the owner's photos. */
  origin: string | null;
  /**
   * What it shows: the trail (or a landmark on it), somewhere nearby, or the
   * park in general ("park": the credit names the park). Null for the owner's photos.
   */
  scope?: "trail" | "nearby" | "park" | null;
  /**
   * Winter photos only: what it shows when it isn't the trail itself
   * ("Lake Louise in winter", "Fundy National Park in winter").
   */
  caption?: string | null;
}

/** The trail's stored route drawn on the topo style; shown when it has no photo. */
export interface TrailRouteMap {
  hero_url: string;
  thumb_url: string;
  /** ~1000 px, for phones; null for maps drawn before style 2. */
  medium_url?: string | null;
  /** The winter-styled copy (navy, white route), when one was drawn: winter-listed trails only. */
  winter_hero_url?: string | null;
  winter_medium_url?: string | null;
  winter_thumb_url?: string | null;
  width: number;
  height: number;
  /** Where the drawn line comes from (credited under the map). */
  route_credit?: RouteSource | null;
  /** The map shows a ski trail network: tapping it opens the interactive map. */
  network?: boolean;
}

/** A route line's or elevation data's source and licence (backend app/route_lines.SOURCES). */
export interface RouteSource {
  /** osm_relation, parks_canada, databc, alberta, ontario or osm_routing. */
  kind?: string | null;
  label: string;
  detail?: string | null;
  dataset_url?: string | null;
  licence: string;
  licence_url: string;
  /** The wording the licence requires. */
  attribution: string;
}

/** GET /api/trails/{id}/route: the validated route, or empty (line null) when none passed. */
export interface TrailRoute {
  /** [[lat, lng], ...] from the trailhead, one way for an out-and-back. */
  line: [number, number][] | null;
  /** [lat, lng, elevation_m] */
  trailhead: [number, number, number | null] | null;
  high_point: [number, number, number] | null;
  /** [[km along the route, elevation_m], ...] */
  profile: [number, number][];
  route_source?: RouteSource | null;
  elevation_source?: RouteSource | null;
  checked_on?: string | null;
  route_type?: RouteType | null;
  hiked_km?: number | null;
  /** How the trailhead is reached, when the route data has a written note. */
  trailhead_name?: string | null;
  trailhead_note?: string | null;
  /** True when GET /api/trails/{id}/route.gpx serves the line. */
  gpx: boolean;
  /** A groomed ski trail network instead of one route: no line, chart or GPX. */
  network?: TrailNetwork | null;
}

export type NetworkDifficulty = "easy" | "intermediate" | "difficult" | "unknown";

export interface NetworkTrail {
  name: string | null;
  /** From OSM piste:difficulty. */
  difficulty: NetworkDifficulty;
  lit: boolean;
  /** One of the main named trails (drawn a little thicker). */
  major: boolean;
  /** [[lat, lng], ...] */
  line: [number, number][];
}

export interface TrailNetwork {
  /** e.g. "Ski trail network" */
  label: string;
  trails: NetworkTrail[];
  /** The lodge the trailhead is at, when mapped (e.g. "Day Lodge"). */
  lodge: { name: string; at: [number, number] } | null;
  length_km: number | null;
  note: string;
  report_url: string | null;
  report_label: string | null;
}

/** national = Parks Canada; provincial includes territorial parks, Quebec's
 * parcs nationaux and Kananaskis Country; regional = regional or municipal. */
export type ParkType = "national" | "provincial" | "regional" | "none";

/** Explore's park-type filter: "other" is regional parks and no park. */
export type ParkTypeFilter = "national" | "provincial" | "other";

export interface TrailListItem extends TrailSummary {
  country_code: string;
  province_code: string | null;
  /** Can be set with park_type "none" for a named place that isn't a park. */
  park_name: string | null;
  park_type: ParkType | null;
  typical_duration_nights: number | null;
  route_type: RouteType | null;
  /** Round trip for an out-and-back, the loop, or the full one-way length. */
  distance_km: number | null;
  elevation_gain_m: number | null;
  popularity_rank: number | null;
  /** The trailhead; used for "Nearest to me" ordering. */
  latitude?: number | null;
  longitude?: number | null;
  /** Set once a trail leaves the catalogue; bookmarks to it still resolve. */
  retired_at: string | null;
  photo?: TrailPhoto | null;
  /** A winter-listed trail's snow photo: winter mode shows it instead of `photo` (lib/trailPhoto seasonPhoto). */
  winter_photo?: TrailPhoto | null;
  /** Null for trails without a stored route: they keep the plain topo. */
  route_map?: TrailRouteMap | null;
  /** What the parks list it for in winter; empty means not recommended in winter. */
  winter_activities?: WinterActivity[];
  /** ATES class from an official rating; "unknown" without one (never shown as "none"). */
  avalanche_exposure?: AvalancheExposure;
  /** A road or ski track that isn't a summer hike: hidden in summer mode. */
  winter_only?: boolean;
  /** Only part of the trail is a winter route: where it ends (summer distance and gain don't apply). */
  winter_route_ends?: string | null;
  /** The official winter page (cards link it when the park gives no usable distance). */
  winter_source_url?: string | null;
  /** From an official source (backend app/trail_dogs.py); an expired rule reads "unknown". */
  dog_policy?: DogPolicy;
  /** The official page the dog rule comes from; null when it's unknown. */
  dog_policy_source_url?: string | null;
}

export type DogPolicy = "on_leash" | "not_allowed" | "unknown";

export type WinterActivity = "winter_hike" | "snowshoe" | "xc_ski";
export type AvalancheExposure = "none" | "simple" | "challenging" | "complex" | "unknown";
/** Explore's Summer / Winter mode. */
export type SeasonMode = "summer" | "winter";

/** "overnight" = backpacking trips (1+ typical nights), "day" = day hikes. */
export type TripType = "overnight" | "day";

export type Season = "spring" | "summer" | "fall" | "winter";

export interface SeasonalCondition {
  season: Season;
  avg_low_c: number;
  avg_high_c: number;
  precip_likelihood: "low" | "moderate" | "high" | null;
  high_wind: boolean | null;
  notes: string | null;
}

/**
 * Whether an availability alert can watch the trail, worked out on the
 * server from its linked campgrounds, and how it's booked when it can't.
 */
export interface TrailAlerts {
  /** At least one linked campground is on Parks Canada's online map. */
  has_watchable_campgrounds: boolean;
  /** Booked as one Parks Canada trail permit (West Coast Trail), which alerts don't watch. */
  trail_permit: boolean;
  /** The first confirmed booking system; "none" means first come, first served. */
  booked_through: { system: string; name: string } | null;
}

/** GET /api/trails: list items with their alert facts. */
export type TrailPickItem = TrailListItem & TrailAlerts;

export interface TrailDetail extends TrailListItem, TrailAlerts {
  max_elevation_m: number | null;
  latitude: number | null;
  longitude: number | null;
  climate_zone: string | null;
  description: string | null;
  seasonal_conditions: SeasonalCondition[];
  /** Where the mapped route starts; null without a matched route (the forecast then uses the trail's coordinates). */
  trailhead: Trailhead | null;
  avalanche_source_url?: string | null;
  winter_access_note?: string | null;
  winter_notes?: string | null;
  winter_source_url?: string | null;
  /** The official grooming / trail conditions report. */
  winter_report_url?: string | null;
}

export interface Trailhead {
  latitude: number;
  longitude: number;
  /** NRCan MRDEM elevation at the start point. */
  elevation_m: number | null;
}

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

export async function searchTrails(
  query: string,
  signal?: AbortSignal,
  options: {
    terrain?: Terrain;
    trip?: TripType;
    limit?: number;
    /** Only trails an alert can (true) or can't (false) watch. */
    watchable?: boolean;
    /** "watchable" lists the trails alerts can watch first. */
    sort?: "popular" | "watchable";
  } = {},
): Promise<TrailPickItem[]> {
  const params = new URLSearchParams({ q: query });
  if (options.terrain) params.set("terrain", options.terrain);
  if (options.trip) params.set("trip", options.trip);
  if (options.limit) params.set("limit", String(options.limit));
  if (options.watchable !== undefined) params.set("watchable", String(options.watchable));
  if (options.sort) params.set("sort", options.sort);

  const res = await fetch(`${API_BASE}/api/trails?${params}`, { signal });
  if (!res.ok) throw new Error("Failed to search trails");
  return res.json();
}

export interface TrailSearchRequest {
  q?: string;
  terrain?: Terrain;
  trip?: TripType;
  provinces?: string[];
  park_types?: ParkTypeFilter[];
  parks?: string[];
  /** Used for this request only; the API never stores or logs it. */
  near?: { lat: number; lng: number; radius_km?: number };
  /** Explore follows the map: trailheads inside its visible area. */
  bounds?: { west: number; south: number; east: number; north: number };
  /** Only trails that suit the season: winter-listed ones in winter, all but winter-only ones in summer. */
  season?: SeasonMode;
  /** With `season`: the trails that don't suit it too, after the rest. */
  others?: boolean;
  /** Any of these winter activities. */
  winter_activities?: WinterActivity[];
  /** ATES simple terrain only, on trails recommended in winter (unknown never included). */
  simple_terrain?: boolean;
  limit?: number;
}

export interface TrailSearchItem extends TrailListItem, TrailAlerts {
  /** Straight-line km from `near`; null without it. */
  distance_away_km: number | null;
  /** The trailhead, for the map; null when the catalogue has none. */
  latitude: number | null;
  longitude: number | null;
}

/** Every option, counted under all the other active filters. */
export interface TrailFacets {
  provinces: { code: string; count: number }[];
  park_types: { type: ParkTypeFilter; count: number }[];
  parks: { name: string; park_type: ParkType; province_codes: string[]; count: number }[];
}

export interface TrailSearchResult {
  trails: TrailSearchItem[];
  /** All matches, before `limit`. */
  total: number;
  /** With `season`: matches that don't suit it (in `trails` only with `others`). */
  others_total?: number;
  facets: TrailFacets;
}

/**
 * Explore's search: trails, total and filter counts in one call. A POST so
 * the searcher's position travels in the body, never in a URL that could be
 * logged.
 */
export async function searchExplore(request: TrailSearchRequest, signal?: AbortSignal): Promise<TrailSearchResult> {
  const res = await fetch(`${API_BASE}/api/trails/search`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal,
  });
  if (!res.ok) throw new Error("Failed to search trails");
  return res.json();
}

export async function getTrail(
  id: string,
  signal?: AbortSignal,
): Promise<TrailDetail | null> {
  const res = await fetch(`${API_BASE}/api/trails/${encodeURIComponent(id)}`, {
    signal,
  });
  // 422 means the id isn't a valid UUID — treat it the same as a missing trail.
  if (res.status === 404 || res.status === 422) return null;
  if (!res.ok) throw new Error("Failed to load trail");
  return res.json();
}

export type CampgroundKind =
  | "zone"
  | "site"
  | "shelter"
  | "cabin"
  | "yurt"
  | "random_zone"
  | "horse_camp"
  | "backpacking_campground"
  | "trail_permit"
  | "other";

export interface TrailCampground {
  site_id: string;
  route_order: number;
  /** Groups individually booked pads at one place ("Fish Harbour"). */
  stop_name: string | null;
  notes: string | null;
  /** "likely" links are curated, not confirmed by the provider. */
  confidence: "exact" | "likely";
  /** The provider no longer lists this site. */
  retired: boolean;
  name: string;
  site_code: string | null;
  kind: CampgroundKind;
  area: string | null;
  park: { name: string; province_code: string | null } | null;
  reservable_capacity: number | null;
  max_capacity: number | null;
  max_group_size: number | null;
  provider: string;
  /** An alert can watch it (backend app/backcountry/watchable.py). */
  watchable: boolean;
  /** Why not, when it can't. */
  alert_note: string | null;
}

/**
 * A Parks Canada booking form preset to a park and booking type. It never
 * opens a specific campground: trips are built as an itinerary there.
 */
export interface TrailBookingLink {
  label: string;
  url: string;
}

export interface TrailBooking {
  system: string;
  /** Null until the system is confirmed: show "Booked outside Trekly". */
  name: string | null;
  url: string | null;
  covers: "all" | "partial";
  confirmed: boolean;
  note: string | null;
}

export interface TrailCampgrounds {
  trail_id: string;
  trip_type: "overnight" | "day";
  /** A day hike with campgrounds on it ("Also doable as an overnight"). */
  overnight_option: boolean;
  route_order_approximate: boolean;
  booking: TrailBooking[];
  booking_links: TrailBookingLink[];
  campgrounds: TrailCampground[];
}

export async function getTrailRoute(id: string, signal?: AbortSignal): Promise<TrailRoute> {
  const res = await fetch(`${API_BASE}/api/trails/${encodeURIComponent(id)}/route`, { signal });
  if (!res.ok) throw new Error("Failed to load the route");
  return res.json();
}

/** The validated route as a GPX file (served as an attachment). */
export function trailRouteGpxUrl(id: string): string {
  return `${API_BASE}/api/trails/${encodeURIComponent(id)}/route.gpx`;
}

export async function getTrailCampgrounds(
  id: string,
  signal?: AbortSignal,
): Promise<TrailCampgrounds> {
  const res = await fetch(
    `${API_BASE}/api/trails/${encodeURIComponent(id)}/campgrounds`,
    { signal },
  );
  if (!res.ok) throw new Error("Failed to load campgrounds");
  return res.json();
}
