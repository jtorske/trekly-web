/**
 * What the trail page's winter section says. Kept free of React so the
 * safety rules are unit-tested:
 * - Trekly never says terrain is safe; it shows data and links to the
 *   official sources.
 * - An unknown avalanche exposure always reads "Unknown - check before you
 *   go", never as "none".
 */
import type { AvalancheExposure, TrailDetail, WinterActivity } from "./trailsApi.ts";

export const AVALANCHE_FORECAST_URL = "https://avalanche.ca/map";
export const ATES_INFO_URL = "https://parks.canada.ca/pn-np/mtn/securiteenmontagne-mountainsafety/avalanche/echelle-ratings";
export const AVALANCHE_DISCLAIMER =
  "Trekly links to Avalanche Canada for convenience only. Get trained, carry rescue gear in avalanche terrain, and read the full forecast.";

export const ATES_LABELS: Record<AvalancheExposure, string> = {
  none: "Non-avalanche terrain (ATES 0)",
  simple: "Simple (ATES 1)",
  challenging: "Challenging (ATES 2)",
  complex: "Complex (ATES 3)",
  unknown: "Unknown - check before you go",
};

/** One line on what each class means (Avalanche Terrain Exposure Scale). */
export const ATES_EXPLANATIONS: Record<AvalancheExposure, string> = {
  none: "Rated as having no avalanche terrain on the route. Conditions can still change; read the forecast.",
  simple:
    "Mostly low-angle or forested terrain, with some exposure to short slopes or the runouts of avalanche paths above.",
  challenging:
    "Exposure to well-defined avalanche paths, starting zones or terrain traps. Needs avalanche training and rescue gear.",
  complex:
    "Exposure to multiple overlapping avalanche paths or large starting zones, with few ways to reduce exposure. For experienced, equipped parties only.",
  unknown:
    "No official avalanche terrain rating for this route. That doesn't mean there's no avalanche terrain: check the forecast and the park before you go.",
};

export const WINTER_ACTIVITY_NAMES: Record<WinterActivity, string> = {
  winter_hike: "Winter hike",
  snowshoe: "Snowshoe",
  xc_ski: "Cross-country ski",
};

const ACTIVITY_ORDER: WinterActivity[] = ["winter_hike", "snowshoe", "xc_ski"];

export function winterActivityNames(activities: WinterActivity[] | undefined): string[] {
  const listed = new Set(activities ?? []);
  return ACTIVITY_ORDER.filter((a) => listed.has(a)).map((a) => WINTER_ACTIVITY_NAMES[a]);
}

/** Never "none" unless the API said "none" (with its official source). */
export function exposureOf(trail: Pick<TrailDetail, "avalanche_exposure">): AvalancheExposure {
  return trail.avalanche_exposure ?? "unknown";
}

/** The avalanche forecast box shows for every trail except rated non-avalanche terrain. */
export function showAvalancheForecast(exposure: AvalancheExposure): boolean {
  return exposure !== "none";
}

/** Parks Canada trail conditions pages (checked to load the real page, not a redirect). */
export const PARK_CONDITIONS_URLS: Record<string, string> = {
  "Banff National Park": "https://parks.canada.ca/pn-np/ab/banff/activ/randonnee-hiking/etat-sentiers-trail-conditions",
  "Jasper National Park":
    "https://parks.canada.ca/pn-np/ab/jasper/activ/experience/sentiers-trails/etat-sentiers-trail-conditions",
  "Yoho National Park": "https://parks.canada.ca/pn-np/bc/yoho/activ/randonnee-hike/etat-sentiers-trail-conditions",
  "Mount Revelstoke National Park":
    "https://parks.canada.ca/pn-np/bc/revelstoke/activ/randonee-hiking/etat-sentiers-trail-conditions",
  "Fundy National Park": "https://parks.canada.ca/pn-np/nb/fundy/visit/etat-sentiers-trail-conditions",
};

export interface OfficialLink {
  label: string;
  href: string;
}

/** Official sources for this trail in winter: the park's page, its conditions report, roads, avalanches. */
export function winterLinks(
  trail: Pick<
    TrailDetail,
    "winter_source_url" | "winter_report_url" | "avalanche_source_url" | "province_code" | "avalanche_exposure"
  > & { park_name?: string | null },
): OfficialLink[] {
  const links: OfficialLink[] = [];
  // The trail's own report first; else its park's conditions page.
  const report = trail.winter_report_url ?? (trail.park_name ? PARK_CONDITIONS_URLS[trail.park_name] : undefined);
  if (report) {
    links.push({
      label: trail.winter_report_url ? "Trail conditions and grooming report" : "Parks Canada trail conditions",
      href: report,
    });
  }
  if (trail.winter_source_url) links.push({ label: "The park's winter trail information", href: trail.winter_source_url });
  if (trail.avalanche_source_url) links.push({ label: "Official avalanche terrain rating", href: trail.avalanche_source_url });
  if (trail.province_code === "AB") links.push({ label: "511 Alberta road conditions", href: "https://511.alberta.ca" });
  if (trail.province_code === "BC") links.push({ label: "DriveBC road conditions", href: "https://www.drivebc.ca" });
  if (showAvalancheForecast(exposureOf(trail))) links.push({ label: "Avalanche Canada forecasts", href: AVALANCHE_FORECAST_URL });
  return links;
}

/**
 * Whether the summer distance, gain and high point should be left out: in
 * winter, when only part of the trail is the winter route.
 */
export function hideSummerStats(
  trail: Pick<TrailDetail, "winter_route_ends" | "winter_activities">,
  winter: boolean,
): boolean {
  return winter && Boolean(trail.winter_route_ends) && (trail.winter_activities ?? []).length > 0;
}

export interface KitItem {
  key: string;
  label: string;
  /** Why it's on the list, in a few words. */
  why: string;
  /** Gear catalogue subcategories with matching products; empty when the catalogue has none yet. */
  categories: string[];
}

/**
 * The winter kit for a trail: always traction, poles, warm layers, toque and
 * gloves, and a headlamp; snowshoes when the park lists it for snowshoeing;
 * avalanche rescue gear (and the training to use it) when the trail is rated
 * Challenging or Complex.
 */
export function winterKit(trail: Pick<TrailDetail, "winter_activities" | "avalanche_exposure">): KitItem[] {
  const kit: KitItem[] = [
    { key: "traction", label: "Traction: microspikes or ice cleats", why: "Packed and icy trails", categories: [] },
  ];
  if ((trail.winter_activities ?? []).includes("snowshoe")) {
    kit.push({ key: "snowshoes", label: "Snowshoes", why: "Deep or unpacked snow", categories: [] });
  }
  kit.push(
    { key: "poles", label: "Poles with snow baskets", why: "Balance on snow and ice", categories: ["trekking-poles"] },
    { key: "layers", label: "Insulated jacket and warm base layers", why: "Cold stops and wind", categories: ["insulation", "base-layers"] },
    { key: "hands-head", label: "Toque, gloves or mitts", why: "Wind chill", categories: ["headwear-gloves"] },
    { key: "headlamp", label: "Headlamp", why: "Short days", categories: ["lighting"] },
  );
  const exposure = exposureOf(trail);
  if (exposure === "challenging" || exposure === "complex") {
    kit.push({
      key: "avalanche",
      label: "Avalanche transceiver, probe and shovel, and the training to use them",
      why: "Rated avalanche terrain",
      categories: [],
    });
  }
  return kit;
}

/** Who publishes an official page, for "Distance: see Alberta Parks". */
export function publisherName(url: string): string {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "the park";
  }
  if (host.endsWith("albertaparks.ca")) return "Alberta Parks";
  if (host.endsWith("parks.canada.ca") || host.endsWith("pc.gc.ca")) return "Parks Canada";
  if (host.endsWith("bcparks.ca")) return "BC Parks";
  if (host.endsWith("ontarioparks.ca")) return "Ontario Parks";
  return "the park";
}

/**
 * A trail the park lists without a distance Trekly can use (Elk Pass: "5.8 km"
 * with no one way or return): point to the official page instead of guessing.
 * Null when there's a distance, or no official page to send them to.
 */
export function distanceSourceLink(
  trail: { distance_km?: number | string | null; winter_source_url?: string | null },
): { label: string; href: string } | null {
  if (trail.distance_km != null || !trail.winter_source_url) return null;
  return { label: `Distance: see ${publisherName(trail.winter_source_url)}`, href: trail.winter_source_url };
}
