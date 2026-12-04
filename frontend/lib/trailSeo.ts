/**
 * What search engines and link previews see for a trail page: the title,
 * a description and intro written from the trail's own data, its FAQ, image
 * alt text, nearby trails, and its schema.org structured data. Nothing here
 * says more than the data does. Pure, so it's tested without a server.
 */
import { PROVINCE_NAMES } from "./exploreFilters.ts";
import { byPopularity, formatKm, isHike, listJoin } from "./hubs.ts";
import { kmBetween, nearestCity, ordinal, parkHref, pointOf, provinceHref } from "./places.ts";
import type { TrailDetail, TrailListItem } from "./trailsApi";
import { trailImageAlt as photoAlt } from "./trailPhoto.ts";
import { formatElevation, formatWholeDistance } from "./units.ts";
import { winterActivityNames } from "./winterTrail.ts";

const ROUTE_LABELS = { out_and_back: "out-and-back", loop: "loop", point_to_point: "point-to-point" } as const;
const DESCRIPTION_LIMIT = 160;
/** 60 characters, less the " | Trekly" the layout's template adds. */
const TITLE_LIMIT = 51;

type TrailFacts = Pick<
  TrailDetail,
  | "name"
  | "park_name"
  | "region"
  | "province_code"
  | "terrain"
  | "distance_km"
  | "elevation_gain_m"
  | "route_type"
  | "typical_duration_nights"
>;

/** The park, else the region's first part ("Kananaskis Country, AB" -> "Kananaskis Country"). */
export function trailPlace(trail: Pick<TrailDetail, "park_name" | "region">): string {
  return trail.park_name || trail.region.split(",")[0].trim() || trail.region;
}

function km(trail: Pick<TrailDetail, "distance_km">): string | null {
  return trail.distance_km != null && Number(trail.distance_km) > 0 ? formatKm(Number(trail.distance_km)) : null;
}

function metres(value: number | null | undefined): string | null {
  return value != null && value > 0 ? formatElevation(value, "metric") : null;
}

/**
 * "Lake Agnes Tea House Hike: 7.2 km, 400 m | Banff National Park" (the
 * layout adds "| Trekly"). Parts are dropped until it fits in about 60
 * characters.
 */
export function trailTitle(trail: TrailFacts, limit = TITLE_LIMIT): string {
  const hike = `${trail.name} Hike`;
  const distance = km(trail);
  const gain = metres(trail.elevation_gain_m);
  const place = trailPlace(trail);
  const stats = [distance, gain].filter(Boolean).join(", ");
  const candidates = [
    stats && `${hike}: ${stats} | ${place}`,
    distance && `${hike}: ${distance} | ${place}`,
    stats && `${hike}: ${stats}`,
    `${hike} | ${place}`,
    distance && `${hike}: ${distance}`,
    hike,
  ].filter(Boolean) as string[];
  return candidates.find((title) => title.length <= limit) ?? trail.name;
}

function firstSentence(text: string | null | undefined): string | null {
  if (!text) return null;
  const match = text.trim().match(/^.+?[.!?](\s|$)/);
  return (match ? match[0] : text).trim();
}

const ARTICLE: Record<TrailDetail["terrain"], string> = {
  easy: "an easy",
  moderate: "a moderate",
  difficult: "a difficult",
  extreme: "an extreme",
};

function kind(trail: Pick<TrailDetail, "typical_duration_nights">): string {
  const nights = trail.typical_duration_nights;
  return nights && nights > 0 ? `${nights}-night backpacking trip` : "day hike";
}

function placeWithProvince(trail: Pick<TrailDetail, "park_name" | "region" | "province_code">): string {
  const province = trail.province_code ? PROVINCE_NAMES[trail.province_code] : null;
  return [trailPlace(trail), province].filter((part, i, all) => part && all.indexOf(part) === i).join(", ");
}

/** "an easy 7.2 km out-and-back day hike in Banff National Park, Alberta" */
function summary(trail: TrailFacts): string {
  const distance = km(trail);
  const route = trail.route_type ? `${ROUTE_LABELS[trail.route_type]} ` : "";
  return `${ARTICLE[trail.terrain]} ${distance ? `${distance} ` : ""}${route}${kind(trail)} in ${placeWithProvince(trail)}`;
}

function dogSentence(trail: Pick<TrailListItem, "dog_policy">): string | null {
  if (trail.dog_policy === "on_leash") return "Dogs allowed on leash.";
  if (trail.dog_policy === "not_allowed") return "No dogs allowed.";
  return null;
}

function winterSentence(trail: Pick<TrailListItem, "winter_activities">): string | null {
  const names = winterActivityNames(trail.winter_activities).map((n) => n.toLowerCase());
  return names.length ? `In winter: ${listJoin(names)}.` : null;
}

/**
 * Up to 160 characters, all from the trail's data: what and where, the
 * gain, dog rules, winter use, then the description's first sentence. Whole
 * sentences only; one that doesn't fit is left out, never cut off.
 */
export function trailDescription(trail: TrailFacts & Partial<TrailDetail>): string {
  const gain = metres(trail.elevation_gain_m);
  const head = `${trail.name}: ${summary(trail)}${gain ? `, with ${gain} of elevation gain` : ""}.`;
  let out = head.length <= DESCRIPTION_LIMIT ? head : `${trail.name}: ${summary(trail)}.`;
  for (const extra of [
    dogSentence(trail),
    winterSentence(trail),
    firstSentence(trail.description),
    "Maps, weather and trip planning.",
  ]) {
    if (extra && out.length + 1 + extra.length <= DESCRIPTION_LIMIT) out = `${out} ${extra}`;
  }
  if (out.length <= DESCRIPTION_LIMIT) return out;
  const cut = out.slice(0, DESCRIPTION_LIMIT - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ")).replace(/[,;:.\s]+$/, "")}…`;
}

/** Where the trail ranks among its park's hikes, for the intro. */
export interface ParkRank {
  rank: number;
  of: number;
}

export function parkRank(trail: Pick<TrailListItem, "id" | "park_name">, catalog: TrailListItem[]): ParkRank | null {
  if (!trail.park_name) return null;
  const inPark = catalog.filter((t) => t.park_name === trail.park_name && isHike(t)).sort(byPopularity);
  const index = inPark.findIndex((t) => t.id === trail.id);
  return index >= 0 && inPark.length >= 3 ? { rank: index + 1, of: inPark.length } : null;
}

/**
 * The trail's short intro: 2-4 sentences, each from its own data. What and
 * where; the climb; its rank in the park or the nearest city; dogs and winter.
 */
export function trailIntro(trail: TrailDetail, rank: ParkRank | null): string {
  const gain = metres(trail.elevation_gain_m);
  const high = metres(trail.max_elevation_m);
  const point = pointOf(trail);
  const city = point ? nearestCity(point) : null;
  const dogs =
    trail.dog_policy === "on_leash"
      ? "Dogs are allowed on a leash"
      : trail.dog_policy === "not_allowed"
        ? "Dogs aren't allowed"
        : null;
  const winter = winterActivityNames(trail.winter_activities).map((n) => n.toLowerCase());
  const sentences = [
    `${trail.name} is ${summary(trail)}.`,
    gain ? `It climbs ${gain}${high ? ` to a high point of ${high}` : ""}.` : high ? `Its high point is ${high}.` : null,
    rank
      ? rank.rank === 1
        ? `It's the most popular of the ${rank.of} ${trail.park_name} hikes on Trekly.`
        : `It's the ${ordinal(rank.rank)} most popular of the ${rank.of} ${trail.park_name} hikes on Trekly.`
      : city
        ? `The trailhead is about ${formatWholeDistance(city.km, "metric")} from ${city.city.name} in a straight line.`
        : null,
    dogs && winter.length
      ? `${dogs}, and in winter it's listed for ${listJoin(winter)}.`
      : dogs
        ? `${dogs}.`
        : winter.length
          ? `In winter it's listed for ${listJoin(winter)}.`
          : null,
  ].filter(Boolean) as string[];
  return sentences.slice(0, 4).join(" ");
}

export interface FaqItem {
  question: string;
  answer: string;
  /** An official source for the answer. */
  source?: { label: string; href: string };
}

function host(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Questions people search, answered only from the trail's data (plain HTML, no FAQ schema). */
export function trailFaq(trail: TrailDetail): FaqItem[] {
  const items: FaqItem[] = [];
  const distance = km(trail);
  const gain = metres(trail.elevation_gain_m);
  const nights = trail.typical_duration_nights;
  if (distance) {
    const route = trail.route_type ? ` ${ROUTE_LABELS[trail.route_type]}` : "";
    items.push({
      question: `How long is the ${trail.name} hike?`,
      answer: `${trail.name} is ${distance}${route}${gain ? `, with ${gain} of elevation gain` : ""}. ${
        nights && nights > 0 ? `Most people take ${nights} ${nights === 1 ? "night" : "nights"}.` : "It's a day hike."
      }`,
    });
  }
  const high = metres(trail.max_elevation_m);
  items.push({
    question: `How hard is the ${trail.name} hike?`,
    answer: `Trekly rates it ${trail.terrain}${gain ? `: it climbs ${gain}` : ""}${gain && high ? ` to a high point of ${high}` : ""}.`,
  });
  const dogQuestion = `Are dogs allowed on ${trail.name}?`;
  if (trail.dog_policy === "on_leash" || trail.dog_policy === "not_allowed") {
    items.push({
      question: dogQuestion,
      answer: trail.dog_policy === "on_leash" ? "Yes, on a leash." : "No, dogs aren't allowed on this trail.",
      ...(trail.dog_policy_source_url
        ? { source: { label: host(trail.dog_policy_source_url), href: trail.dog_policy_source_url } }
        : {}),
    });
  } else {
    items.push({
      question: dogQuestion,
      answer: "We don't have an official rule for this trail yet. Check with the park before you bring a dog.",
    });
  }
  const winter = winterActivityNames(trail.winter_activities).map((n) => n.toLowerCase());
  items.push({
    question: `Can you hike ${trail.name} in winter?`,
    answer: winter.length
      ? `Yes. It's listed for ${listJoin(winter)} in winter${
          trail.winter_route_ends ? `, though the winter route ends at ${trail.winter_route_ends}` : ""
        }. Check avalanche and trail conditions before you go.`
      : "Trekly doesn't list it as a winter route.",
    ...(winter.length && trail.winter_source_url
      ? { source: { label: host(trail.winter_source_url), href: trail.winter_source_url } }
      : {}),
  });
  const point = pointOf(trail);
  if (point) {
    const city = nearestCity(point);
    items.push({
      question: `Where is ${trail.name}?`,
      answer: `In ${placeWithProvince(trail)}, at ${point.latitude.toFixed(4)}, ${point.longitude.toFixed(4)}${
        city ? `, about ${formatWholeDistance(city.km, "metric")} from ${city.city.name} in a straight line` : ""
      }.`,
    });
  }
  return items;
}

/** "Lake Agnes Tea House, Banff National Park: the trail" and the like (lib/trailPhoto's rule, with the place). */
export function trailImageAlt(
  trail: Pick<TrailDetail, "name" | "park_name" | "region">,
  shows: "photo" | "map",
  scope: string | null | undefined,
  winter = false,
): string {
  return photoAlt(trail.name, shows, scope, trailPlace(trail), winter);
}

export interface NearbyTrail {
  trail: TrailListItem;
  km: number;
}

/** The closest other trails by trailhead, straight line; winter-only tracks only next to one another. */
export function nearbyTrails(trail: TrailListItem, catalog: TrailListItem[], count = 5): NearbyTrail[] {
  const point = pointOf(trail);
  if (!point) return [];
  return catalog
    .filter((other) => other.id !== trail.id && !other.retired_at && Boolean(other.winter_only) === Boolean(trail.winter_only))
    .flatMap((other) => {
      const there = pointOf(other);
      return there ? [{ trail: other, km: kmBetween(point, there) }] : [];
    })
    .sort((a, b) => a.km - b.km)
    .slice(0, count);
}

/** Other hikes in the same park, most popular first, leaving out ones already listed. */
export function moreInPark(trail: TrailListItem, catalog: TrailListItem[], exclude: Set<string>, count = 6): TrailListItem[] {
  if (!trail.park_name) return [];
  return catalog
    .filter((t) => t.park_name === trail.park_name && t.id !== trail.id && !exclude.has(t.id) && !t.retired_at && isHike(t))
    .sort(byPopularity)
    .slice(0, count);
}

export interface Crumb {
  name: string;
  href: string;
}

/** Home > Province > Park > Trail (park or province left out when the trail has none). */
export function trailBreadcrumbs(trail: Pick<TrailDetail, "name" | "park_name" | "province_code">, href: string): Crumb[] {
  return [
    { name: "Home", href: "/" },
    ...(trail.province_code && PROVINCE_NAMES[trail.province_code]
      ? [{ name: PROVINCE_NAMES[trail.province_code], href: provinceHref(trail.province_code) }]
      : []),
    ...(trail.park_name ? [{ name: trail.park_name, href: parkHref(trail.park_name) }] : []),
    { name: trail.name, href },
  ];
}

/** schema.org BreadcrumbList for crumbs with site-relative hrefs. */
export function breadcrumbJsonLd(crumbs: Crumb[], absolute: (path: string) => string): Record<string, unknown> {
  return {
    "@type": "BreadcrumbList",
    itemListElement: crumbs.map((crumb, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: crumb.name,
      item: absolute(crumb.href),
    })),
  };
}

/** The photo, else the route map; null for the topo fallback (the site's default card). */
export function trailImage(
  trail: Pick<TrailDetail, "photo" | "route_map" | "name" | "park_name" | "region">,
): { url: string; width: number; height: number; alt: string } | null {
  if (trail.photo) {
    return {
      url: trail.photo.hero_url,
      width: trail.photo.width,
      height: trail.photo.height,
      alt: trailImageAlt(trail, "photo", trail.photo.scope),
    };
  }
  if (trail.route_map) {
    return {
      url: trail.route_map.hero_url,
      width: trail.route_map.width,
      height: trail.route_map.height,
      alt: trailImageAlt(trail, "map", null),
    };
  }
  return null;
}

/**
 * schema.org TouristAttraction for the trail page's JSON-LD; with crumbs,
 * a @graph that adds its BreadcrumbList.
 */
export function trailJsonLd(
  trail: TrailDetail,
  url: string,
  crumbs?: Crumb[],
  absolute?: (path: string) => string,
): Record<string, unknown> {
  const image = trailImage(trail);
  const province = trail.province_code ? PROVINCE_NAMES[trail.province_code] : undefined;
  const parkUrl = trail.park_name && absolute ? absolute(parkHref(trail.park_name)) : undefined;
  const attraction = {
    "@type": ["TouristAttraction", "Place"],
    name: trail.name,
    url,
    description: trail.description || trailDescription(trail),
    ...(image ? { image: image.url } : {}),
    ...(trail.latitude != null && trail.longitude != null
      ? { geo: { "@type": "GeoCoordinates", latitude: Number(trail.latitude), longitude: Number(trail.longitude) } }
      : {}),
    address: {
      "@type": "PostalAddress",
      ...(province ? { addressRegion: province } : {}),
      addressCountry: trail.country_code,
    },
    ...(trail.park_name
      ? { containedInPlace: { "@type": "Park", name: trail.park_name, ...(parkUrl ? { url: parkUrl } : {}) } }
      : {}),
    touristType: "Hikers",
    isAccessibleForFree: true,
  };
  if (!crumbs || !absolute) return { "@context": "https://schema.org", ...attraction };
  return {
    "@context": "https://schema.org",
    "@graph": [attraction, breadcrumbJsonLd(crumbs, absolute)],
  };
}

/** JSON for a <script type="application/ld+json">: "<" escaped so no text can close the tag. */
export function jsonLdScript(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

/** For trail cards: "Easy · 7.2 km out-and-back · day hike". */
export function trailSummaryLine(trail: TrailFacts): string {
  const distance = km(trail);
  const route = trail.route_type ? ` ${ROUTE_LABELS[trail.route_type]}` : "";
  const level = trail.terrain.charAt(0).toUpperCase() + trail.terrain.slice(1);
  return [level, distance ? `${distance}${route}` : null, kind(trail)].filter(Boolean).join(" · ");
}
