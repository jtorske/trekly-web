import type { RouteSource, TrailPhoto, TrailRouteMap } from "./trailsApi";

export type PhotoCredit = {
  /**
   * "Photo: Wilson Hui, CC BY 2.0", "Photo: Jordan Torske" for the owner's own,
   * or "Photo: Jasper National Park · Wilson Hui, CC BY 2.0" for a photo of the
   * park rather than this trail.
   */
  text: string;
  /** The photo's source page, when it has one we can safely link to. */
  href: string | null;
  /** Tooltip with where the photo was first published. */
  title: string | null;
};

function safeHref(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}

/**
 * `place` is the trail's park (or region, for trails in no park); a
 * park-level photo names it, so it's clear the photo isn't of the trail itself.
 */
export function photoCredit(photo: TrailPhoto, place?: string | null): PhotoCredit {
  const name = photo.photographer.trim();
  const who = photo.license ? `${name}, ${photo.license}` : name;
  // A caption says what a winter photo shows ("Lake Louise in winter"); else a park photo names the park.
  const caption = photo.caption?.trim();
  const where = caption ? `${caption} · ` : photo.scope === "park" && place?.trim() ? `${place.trim()} · ` : "";
  return {
    text: `Photo: ${where}${who}`,
    href: safeHref(photo.source_url),
    title: photo.origin ? `View the original on ${photo.origin}` : null,
  };
}

/** The credit under a route-map hero for a map without a source record: OpenStreetMap's line, NRCan's terrain. */
export const ROUTE_MAP_CREDIT = {
  text: "Map: route © OpenStreetMap contributors · terrain NRCan",
  href: "https://www.openstreetmap.org/copyright",
  title: "Route data © OpenStreetMap contributors (ODbL); elevation MRDEM-30, Natural Resources Canada (Open Government Licence – Canada)",
} as const;

const TERRAIN_TITLE = "Terrain: MRDEM-30, Natural Resources Canada. Contains information licensed under the Open Government Licence – Canada.";

/** Short names for the route line's source, for the one-line map credit. */
const ROUTE_SOURCE_SHORT: Record<string, string> = {
  osm_relation: "© OpenStreetMap contributors",
  osm_routing: "© OpenStreetMap contributors",
  parks_canada: "Parks Canada",
  databc: "Recreation Sites and Trails BC",
  alberta: "Government of Alberta",
  ontario: "Land Information Ontario",
};

/**
 * The credit for a route map: whoever the drawn line comes from, under the
 * wording its licence requires (in the title), plus NRCan for the terrain.
 * Falls back to the OpenStreetMap credit for maps without a source record.
 */
export function routeMapCredit(source: RouteSource | null | undefined): { text: string; href: string; title: string } {
  if (!source) return ROUTE_MAP_CREDIT;
  const short = ROUTE_SOURCE_SHORT[source.kind ?? ""] ?? source.label;
  return {
    text: `Map: route ${short} · terrain NRCan`,
    href: source.licence_url,
    title: `Route: ${source.label}. ${source.attribution} ${TERRAIN_TITLE}`,
  };
}

type SeasonImages = {
  photo?: TrailPhoto | null;
  winter_photo?: TrailPhoto | null;
  route_map?: TrailRouteMap | null;
  winter_activities?: readonly string[] | null;
};

/** Listed for winter use: winter mode never shows it in a summer photo. */
export function isWinterListed(trail: { winter_activities?: readonly string[] | null }): boolean {
  return (trail.winter_activities?.length ?? 0) > 0;
}

/**
 * The photo to show for the season mode. Summer: the normal photo. Winter:
 * a winter-listed trail shows its approved winter photo or nothing (then its
 * winter route map, else the topo), never a summer photo; any other trail
 * (an off-season one listed after the winter trails) keeps its normal photo.
 */
export function seasonPhoto(trail: SeasonImages, winter: boolean): TrailPhoto | null {
  if (!winter) return trail.photo ?? null;
  if (isWinterListed(trail)) return trail.winter_photo ?? null;
  return trail.winter_photo ?? trail.photo ?? null;
}

/**
 * The route map to show for the season mode: in winter, a winter-listed
 * trail gets the map's winter-styled copy (navy, white route) or no map at
 * all (the topo, which the winter theme colours); otherwise the normal map.
 */
export function seasonRouteMap(trail: SeasonImages, winter: boolean): TrailRouteMap | null {
  const map = trail.route_map ?? null;
  if (!map || !winter || !isWinterListed(trail)) return map;
  if (!map.winter_hero_url || !map.winter_thumb_url) return null;
  return {
    ...map,
    hero_url: map.winter_hero_url,
    thumb_url: map.winter_thumb_url,
    medium_url: map.winter_medium_url ?? null,
  };
}

/** Where the photo credit's park comes from: the park, else the region ("Kananaskis, AB"). */
export function creditPlace(trail: { park_name?: string | null; region?: string | null }): string | null {
  return trail.park_name?.trim() || trail.region?.trim() || null;
}

/**
 * Alt text for a trail image: what it shows, honestly. A park-wide photo
 * isn't of the trail itself, and a route map is a map.
 */
export function trailImageAlt(
  name: string,
  kind: "photo" | "map",
  scope?: string | null,
  /** The park (or region): "Lake Agnes Tea House, Banff National Park: the trail". */
  place?: string | null,
  winter = false,
  /** A winter photo's caption, what it shows: "Lake Louise in winter". */
  caption?: string | null,
): string {
  const where = place && place !== name ? `${name}, ${place}` : name;
  if (kind === "map") return `Route map of ${where}`;
  if (caption?.trim()) return place ? `${where}: ${caption.trim()}` : caption.trim();
  const season = winter ? " in winter" : "";
  if (!place) {
    if (scope === "park") return `Scenery in the park around ${name}${season}`;
    if (scope === "nearby") return `Scenery near ${name}${season}`;
    return `${name}${season}`;
  }
  if (scope === "park") return `${where}: scenery in the park${season}`;
  if (scope === "nearby") return `${where}: the area near the trail${season}`;
  return `${where}: the trail${season}`;
}

export type ShownTrailImage = "photo" | "map" | null;

/**
 * Which image a trail image slot shows: the photo, else the route map, else
 * the topo fallback (null), skipping any URL that failed to load. The credit
 * line follows this, so it never names a photo that isn't on screen.
 */
export function shownTrailImage(
  photoUrl: string | null | undefined,
  mapUrl: string | null | undefined,
  failed: readonly string[],
): ShownTrailImage {
  if (photoUrl && !failed.includes(photoUrl)) return "photo";
  if (mapUrl && !failed.includes(mapUrl)) return "map";
  return null;
}
