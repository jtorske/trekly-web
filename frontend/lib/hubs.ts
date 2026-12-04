/**
 * Trekly's landing pages for searches: one per park (/parks/banff-national-park),
 * per province (/provinces/alberta), and collections that match what people
 * look for ("Easy hikes near Calgary", "Dog-friendly hikes in Kananaskis
 * Country"). All of it is worked out from the trail catalogue, so every
 * number and claim on those pages is the trails' own data. Pure, so it's
 * tested without a server.
 */
import { PARK_CONDITIONS_URLS, winterActivityNames } from "./winterTrail.ts";
import {
  CITIES,
  collectionHref,
  kmBetween,
  NEAR_CITY_KM,
  parkHref,
  pointOf,
  provinceHref,
  provinceName,
  PROVINCE_SLUGS,
  slugify,
} from "./places.ts";
import type { Terrain } from "./terrain";
import { formatDistance, formatWholeDistance } from "./units.ts";
import type { TrailListItem } from "./trailsApi";

export type HubTrail = TrailListItem;

/** Fewer trails than this and a park or province page stays out of search (too thin). */
export const INDEX_MIN_TRAILS = 3;
/** A collection is only made with at least this many trails. */
export const COLLECTION_MIN_TRAILS = 5;

export const TERRAIN_ORDER: Terrain[] = ["easy", "moderate", "difficult", "extreme"];

/** Named for a lake: "Lake Agnes Tea House", "Joffre Lakes", "Lac des Cygnes". */
const LAKE_NAME = /\b(lakes?|lac)\b/i;

export function isLakeHike(trail: Pick<HubTrail, "name">): boolean {
  return LAKE_NAME.test(trail.name);
}

/** A hike in summer terms: not a ski track or road that's only a winter outing. */
export function isHike(trail: Pick<HubTrail, "winter_only">): boolean {
  return !trail.winter_only;
}

export function isWinterTrail(trail: Pick<HubTrail, "winter_activities">): boolean {
  return (trail.winter_activities?.length ?? 0) > 0;
}

export function isBackpacking(trail: Pick<HubTrail, "typical_duration_nights">): boolean {
  return (trail.typical_duration_nights ?? 0) >= 1;
}

export function dogsOnLeash(trail: Pick<HubTrail, "dog_policy">): boolean {
  return trail.dog_policy === "on_leash";
}

/** Most popular first (the catalogue's own ranking), then by name. */
export function byPopularity(a: HubTrail, b: HubTrail): number {
  return (a.popularity_rank ?? 1e9) - (b.popularity_rank ?? 1e9) || a.name.localeCompare(b.name);
}

export interface Park {
  name: string;
  slug: string;
  href: string;
  parkType: HubTrail["park_type"];
  /** Provinces its trails are in, most trails first. */
  provinces: string[];
  /** Most popular first. */
  trails: HubTrail[];
}

export interface Province {
  code: string;
  slug: string;
  href: string;
  name: string;
  trails: HubTrail[];
  /** Parks with trails in this province, most trails first. */
  parks: Park[];
}

export type CollectionKind = "easy" | "dogs" | "lakes" | "winter" | "backpacking";

export interface Collection {
  slug: string;
  href: string;
  kind: CollectionKind;
  /** "Easy hikes near Calgary": the page's H1. */
  heading: string;
  /** "near Calgary" / "in Banff National Park" / "in Alberta". */
  where: string;
  /** What "near" means, for the page's intro ("within 150 km of Calgary, in a straight line"). */
  scopeNote: string | null;
  /** The park or province page the collection belongs to, for breadcrumbs. */
  parent: { name: string; href: string } | null;
  trails: HubTrail[];
}

export interface Catalog {
  trails: HubTrail[];
  parks: Park[];
  provinces: Province[];
  collections: Collection[];
}

const KIND_HEADINGS: Record<CollectionKind, string> = {
  easy: "Easy hikes",
  dogs: "Dog-friendly hikes",
  lakes: "Lake hikes",
  winter: "Winter hikes",
  backpacking: "Backpacking trips",
};

const KIND_TESTS: Record<CollectionKind, (t: HubTrail) => boolean> = {
  easy: (t) => isHike(t) && t.terrain === "easy",
  dogs: (t) => isHike(t) && dogsOnLeash(t),
  lakes: (t) => isHike(t) && isLakeHike(t),
  winter: isWinterTrail,
  backpacking: (t) => isHike(t) && isBackpacking(t),
};

const KINDS = Object.keys(KIND_TESTS) as CollectionKind[];

function mostFirst(counts: Map<string, number>): string[] {
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([key]) => key);
}

export function buildCatalog(all: HubTrail[]): Catalog {
  const trails = all.filter((t) => !t.retired_at).sort(byPopularity);

  const parkMap = new Map<string, { park: Park; provinces: Map<string, number> }>();
  for (const trail of trails) {
    if (!trail.park_name) continue;
    const slug = slugify(trail.park_name);
    let entry = parkMap.get(slug);
    if (!entry) {
      entry = {
        park: { name: trail.park_name, slug, href: parkHref(trail.park_name), parkType: trail.park_type, provinces: [], trails: [] },
        provinces: new Map(),
      };
      parkMap.set(slug, entry);
    }
    entry.park.trails.push(trail);
    if (trail.province_code) entry.provinces.set(trail.province_code, (entry.provinces.get(trail.province_code) ?? 0) + 1);
  }
  const parks = [...parkMap.values()]
    .map(({ park, provinces }) => ({ ...park, provinces: mostFirst(provinces) }))
    .sort((a, b) => b.trails.length - a.trails.length || a.name.localeCompare(b.name));

  const provinces: Province[] = Object.keys(PROVINCE_SLUGS)
    .map((code) => {
      const inProvince = trails.filter((t) => t.province_code === code);
      return {
        code,
        slug: PROVINCE_SLUGS[code],
        href: provinceHref(code),
        name: provinceName(code) ?? code,
        trails: inProvince,
        parks: parks
          .filter((p) => p.provinces.includes(code))
          .sort(
            (a, b) =>
              b.trails.filter((t) => t.province_code === code).length -
                a.trails.filter((t) => t.province_code === code).length || a.name.localeCompare(b.name),
          ),
      };
    })
    .filter((p) => p.trails.length > 0)
    .sort((a, b) => b.trails.length - a.trails.length || a.name.localeCompare(b.name));

  // Collections: parks first, then cities, then provinces.
  const collections: Collection[] = [];
  const seenSets = new Set<string>();
  const add = (kind: CollectionKind, where: string, scopeNote: string | null, parent: Collection["parent"], pool: HubTrail[]) => {
    const matching = pool.filter(KIND_TESTS[kind]);
    if (matching.length < COLLECTION_MIN_TRAILS) return;
    // Same kind, same trails ("Easy hikes near Calgary" = "Easy hikes in
    // Banff"): one page. Different kinds answer different searches.
    const key = `${kind}:${matching.map((t) => t.id).sort().join(",")}`;
    if (seenSets.has(key)) return;
    seenSets.add(key);
    const heading = `${KIND_HEADINGS[kind]} ${where}`;
    const slug = slugify(heading);
    collections.push({ slug, href: collectionHref(slug), kind, heading, where, scopeNote, parent, trails: matching });
  };
  for (const park of parks) {
    for (const kind of KINDS) add(kind, `in ${park.name}`, null, { name: park.name, href: park.href }, park.trails);
  }
  for (const city of CITIES) {
    const near = trails.filter((t) => {
      const point = pointOf(t);
      return point !== null && kmBetween(point, city) <= NEAR_CITY_KM;
    });
    const province = provinces.find((p) => p.code === city.province);
    for (const kind of KINDS) {
      add(
        kind,
        `near ${city.name}`,
        `Trailheads within ${formatWholeDistance(NEAR_CITY_KM, "metric")} of ${city.name}, in a straight line.`,
        province ? { name: province.name, href: province.href } : null,
        near,
      );
    }
  }
  for (const province of provinces) {
    for (const kind of KINDS) add(kind, `in ${province.name}`, null, { name: province.name, href: province.href }, province.trails);
  }

  return { trails, parks, provinces, collections };
}

export function isIndexableHub(trailCount: number): boolean {
  return trailCount >= INDEX_MIN_TRAILS;
}

/** "1 trail" / "31 trails". */
export function trailCount(n: number): string {
  return `${n} trail${n === 1 ? "" : "s"}`;
}

/** "a", "b and c", "a, b and c". */
export function listJoin(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** "9 easy, 12 moderate and 8 difficult" (only the levels present). */
export function difficultyBreakdown(trails: HubTrail[]): string {
  return listJoin(
    TERRAIN_ORDER.map((level) => [level, trails.filter((t) => t.terrain === level).length] as const)
      .filter(([, n]) => n > 0)
      .map(([level, n]) => `${n} ${level}`),
  );
}

/** Title without the " | Trekly" the layout adds; the count goes when it won't fit in ~60 characters. */
export function hubTitle(heading: string, count: number, limit = 51): string {
  // Only the lead phrase is title-cased: place names keep their own case
  // ("Parc national de la Gaspésie").
  const titled = heading.replace(
    /^(Best hikes|Easy hikes|Dog-friendly hikes|Lake hikes|Winter hikes|Backpacking trips)/,
    (lead) => lead.replace(/(^|[\s-])(\w)/g, (_m, sep: string, c: string) => sep + c.toUpperCase()),
  );
  const withCount = `${titled} (${trailCount(count)})`;
  return withCount.length <= limit ? withCount : titled;
}

function clip(text: string, limit = 160): string {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ")).replace(/[,;:.\s]+$/, "")}…`;
}

/** Adds sentences while they fit, so the result stays whole sentences under the limit. */
function fill(parts: (string | null | false)[], limit = 160): string {
  let out = "";
  for (const part of parts) {
    if (!part) continue;
    const next = out ? `${out} ${part}` : part;
    if (next.length <= limit) out = next;
  }
  return out || clip(parts.find(Boolean) as string, limit);
}

function hikesOnly(trails: HubTrail[]): HubTrail[] {
  return trails.filter(isHike);
}

export function parkPlace(park: Pick<Park, "name" | "provinces">): string {
  const names = park.provinces.map((code) => provinceName(code)).filter(Boolean) as string[];
  return names.length ? `${park.name}, ${listJoin(names)}` : park.name;
}

export function parkTitle(park: Park): string {
  return hubTitle(`Best hikes in ${park.name}`, park.trails.length);
}

export function parkDescription(park: Park): string {
  const hikes = hikesOnly(park.trails);
  const winter = park.trails.filter(isWinterTrail).length;
  const dogs = hikes.filter(dogsOnLeash).length;
  return fill([
    `The ${hikes.length === 1 ? "best hike" : `${hikes.length} best hikes`} in ${parkPlace(park)}${hikes.length > 1 ? `: ${difficultyBreakdown(hikes)}` : ""}.`,
    `${hikes[0] ? `Most popular: ${hikes[0].name}.` : ""}`,
    dogs ? `Dogs on leash on ${dogs}.` : null,
    winter ? `${winter} winter ${winter === 1 ? "route" : "routes"}.` : null,
    "Distances, elevation gain and maps.",
  ]);
}

/** 2-4 sentences, all from the park's trails. */
export function parkIntro(park: Park): string {
  const hikes = hikesOnly(park.trails);
  const day = hikes.filter((t) => !isBackpacking(t)).length;
  const overnight = hikes.length - day;
  const longest = [...hikes].filter((t) => t.distance_km != null).sort((a, b) => Number(b.distance_km) - Number(a.distance_km))[0];
  const dogs = hikes.filter(dogsOnLeash).length;
  const noDogs = hikes.filter((t) => t.dog_policy === "not_allowed").length;
  const winter = park.trails.filter(isWinterTrail);
  const sentences = [
    hikes.length === 1
      ? `Trekly lists 1 hike in ${parkPlace(park)}: ${hikes[0].name}, rated ${hikes[0].terrain}.`
      : `Trekly lists ${hikes.length} hikes in ${parkPlace(park)}: ${difficultyBreakdown(hikes)}.`,
    hikes.length > 1
      ? `${day} ${day === 1 ? "is a day hike" : "are day hikes"}${overnight ? ` and ${overnight} ${overnight === 1 ? "is a backpacking trip" : "are backpacking trips"}` : ""}${
          longest ? `; the longest is ${longest.name} at ${formatKm(Number(longest.distance_km))}` : ""
        }.`
      : null,
    dogs || noDogs
      ? `Dogs are allowed on leash on ${dogs} of them${noDogs ? ` and not allowed on ${noDogs}` : ""}, from the park's own rules.`
      : null,
    winter.length
      ? `In winter, ${winter.length} ${winter.length === 1 ? "trail is" : "trails are"} listed for ${listJoin(
          [...new Set(winter.flatMap((t) => winterActivityNames(t.winter_activities).map((n) => n.toLowerCase())))],
        )}.`
      : null,
  ].filter(Boolean) as string[];
  return sentences.slice(0, 4).join(" ");
}

export function provinceTitle(province: Province): string {
  return hubTitle(`Best hikes in ${province.name}`, province.trails.length);
}

export function provinceDescription(province: Province): string {
  const hikes = hikesOnly(province.trails);
  const topParks = province.parks.slice(0, 3).map((p) => p.name);
  return fill([
    `The ${hikes.length} best hikes in ${province.name}: ${difficultyBreakdown(hikes)}.`,
    topParks.length ? `Parks include ${listJoin(topParks)}.` : null,
    "Distances, elevation gain, dog rules and winter routes.",
  ]);
}

export function provinceIntro(province: Province): string {
  const hikes = hikesOnly(province.trails);
  const parks = province.parks;
  const winter = province.trails.filter(isWinterTrail).length;
  const backpacking = hikes.filter(isBackpacking).length;
  return [
    `Trekly lists ${hikes.length} ${hikes.length === 1 ? "hike" : "hikes"} in ${province.name}${
      parks.length ? ` across ${parks.length} ${parks.length === 1 ? "park" : "parks and protected areas"}` : ""
    }: ${difficultyBreakdown(hikes)}.`,
    parks[0] ? `${parks[0].name} has the most, with ${trailCount(parks[0].trails.filter((t) => t.province_code === province.code).length)}.` : null,
    backpacking ? `${backpacking} ${backpacking === 1 ? "is a backpacking trip" : "are backpacking trips"} with campsites to book.` : null,
    winter ? `${winter} ${winter === 1 ? "trail is" : "trails are"} listed for winter.` : null,
  ]
    .filter(Boolean)
    .slice(0, 4)
    .join(" ");
}

export function collectionTitle(collection: Collection): string {
  return hubTitle(collection.heading, collection.trails.length);
}

const KIND_WHY: Record<CollectionKind, string> = {
  easy: "rated easy by Trekly",
  dogs: "where the official rules allow dogs on a leash",
  lakes: "named for the lake they reach",
  winter: "listed for winter hiking, snowshoeing or cross-country skiing",
  backpacking: "with one or more nights out",
};

export function collectionDescription(collection: Collection): string {
  const shortest = [...collection.trails].filter((t) => t.distance_km != null).sort((a, b) => Number(a.distance_km) - Number(b.distance_km))[0];
  return fill([
    `${collection.trails.length} ${collection.heading.charAt(0).toLowerCase()}${collection.heading.slice(1)}, ${KIND_WHY[collection.kind]}.`,
    `Top pick: ${collection.trails[0].name}.`,
    shortest ? `Shortest: ${shortest.name} (${formatKm(Number(shortest.distance_km))}).` : null,
    "Distances, elevation gain and maps.",
  ]);
}

export function collectionIntro(collection: Collection): string {
  const trails = collection.trails;
  const parks = [...new Set(trails.map((t) => t.park_name).filter(Boolean))] as string[];
  const withDistance = trails.filter((t) => t.distance_km != null);
  const range =
    withDistance.length > 1
      ? `They range from ${formatKm(Math.min(...withDistance.map((t) => Number(t.distance_km))))} to ${formatKm(
          Math.max(...withDistance.map((t) => Number(t.distance_km))),
        )}.`
      : null;
  return [
    `${trails.length} ${KIND_HEADINGS[collection.kind].toLowerCase()} ${collection.where}, ${KIND_WHY[collection.kind]}.`,
    collection.scopeNote,
    parks.length > 1 ? `They're in ${listJoin(parks.slice(0, 4))}${parks.length > 4 ? " and more" : ""}.` : null,
    range,
  ]
    .filter(Boolean)
    .slice(0, 4)
    .join(" ");
}

/** "7.2 km" (metric: the pages are the same for everyone). */
export function formatKm(km: number): string {
  return formatDistance(km, "metric");
}

/** Official pages for a park: its trail conditions report and the sources its trails' rules come from. */
export function parkOfficialLinks(park: Park): { label: string; href: string }[] {
  const links: { label: string; href: string }[] = [];
  const conditions = PARK_CONDITIONS_URLS[park.name];
  if (conditions) links.push({ label: `${park.name} trail conditions (Parks Canada)`, href: conditions });
  const seen = new Set(links.map((l) => l.href));
  for (const trail of park.trails) {
    for (const [href, label] of [
      [trail.dog_policy_source_url, "Dog rules"],
    ] as const) {
      if (!href || seen.has(href)) continue;
      seen.add(href);
      let host = href;
      try {
        host = new URL(href).hostname.replace(/^www\./, "");
      } catch {
        // keep the raw URL
      }
      links.push({ label: `${label} (${host})`, href });
    }
  }
  return links.slice(0, 6);
}

/** Collections for a park or province page, most trails first. */
export function collectionsFor(catalog: Catalog, parentHref: string): Collection[] {
  return catalog.collections
    .filter((c) => c.parent?.href === parentHref)
    .sort((a, b) => b.trails.length - a.trails.length || a.heading.localeCompare(b.heading));
}

/** The newest change among a hub's trails, for the sitemap's lastmod. */
export function lastModified(trails: HubTrail[], stamps: Map<string, string | null>): Date | undefined {
  let latest: Date | undefined;
  for (const trail of trails) {
    const stamp = stamps.get(trail.slug);
    if (!stamp) continue;
    const date = new Date(stamp);
    if (!latest || date > latest) latest = date;
  }
  return latest;
}

/**
 * What a park page's map needs of each trail: its pin, name, terrain chip and
 * popup thumbnail. The full list items (credits, routes, descriptions) would
 * add ~5 KB a trail to the page's HTML for a map most visitors never open.
 */
export type MapTrail = Pick<TrailListItem, "id" | "slug" | "name" | "region" | "terrain" | "latitude" | "longitude"> & {
  photo: { thumb_url: string } | null;
  winter_photo: { thumb_url: string } | null;
};

export function mapTrails(trails: TrailListItem[]): MapTrail[] {
  const thumb = (p: { thumb_url?: string | null } | null | undefined) => (p?.thumb_url ? { thumb_url: p.thumb_url } : null);
  return trails
    .filter((t) => t.latitude != null && t.longitude != null)
    .map((t) => ({
      id: t.id,
      slug: t.slug,
      name: t.name,
      region: t.region,
      terrain: t.terrain,
      latitude: t.latitude,
      longitude: t.longitude,
      photo: thumb(t.photo),
      winter_photo: thumb(t.winter_photo),
    }));
}
