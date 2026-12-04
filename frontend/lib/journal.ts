import type { ActivityType } from "./hikeActivity";
import type { HikeLog } from "./hikeLogsApi";
import type { TrailListItem } from "./trailsApi";
import { milestoneSpreads, type Milestones, type MilestoneSpread } from "./milestones.ts";

/**
 * The Trail Journal's layout: which trails go on which spread, in which
 * order, and the cover's and milestones' numbers. Pure, so the book renders
 * the same for a guest (no logs) and a user, and so it can be tested.
 *
 * A region with at least PARK_SPREAD_MIN trails (Banff, Kananaskis …) gets
 * its own spread; the rest are gathered by province ("More of Alberta"), so
 * 60 one-trail regions don't become 60 near-empty spreads.
 */

export const PARK_SPREAD_MIN = 3;

// West to east, then the territories' neighbours; other countries follow.
const PROVINCE_ORDER = ["YT", "NT", "NU", "BC", "AB", "SK", "MB", "ON", "QC", "NB", "NS", "PE", "NL"];
const PROVINCE_NAMES: Record<string, string> = {
  YT: "Yukon",
  NT: "Northwest Territories",
  NU: "Nunavut",
  BC: "British Columbia",
  AB: "Alberta",
  SK: "Saskatchewan",
  MB: "Manitoba",
  ON: "Ontario",
  QC: "Quebec",
  NB: "New Brunswick",
  NS: "Nova Scotia",
  PE: "Prince Edward Island",
  NL: "Newfoundland and Labrador",
};
const COUNTRY_NAMES: Record<string, string> = { US: "United States" };

// Earthy inks that read as badge fills on cream and on the dark page, each
// with cream text at >= 4.5:1.
export const BADGE_COLOURS = [
  "#5a6b2f", // olive
  "#8a4a1c", // rust
  "#2f5d62", // glacier teal
  "#6b3f5a", // fireweed
  "#3d4f7a", // lake blue
  "#7a5a1e", // larch gold
  "#4a5e43", // spruce
  "#8b3a3a", // red rock
  "#4b4f58", // granite
  "#5c4a32", // bark
];

export interface JournalGroup {
  key: string;
  title: string;
  subtitle: string;
  colour: string;
  trails: TrailListItem[];
}

/**
 * One stop in the book, opened from the contents: a two-page spread on
 * desktop, one page (or two, if it doesn't fit) on a phone.
 */
export type JournalSection =
  | { kind: "contents"; slug: null; title: string }
  | { kind: "group"; slug: string; title: string; group: JournalGroup }
  | { kind: "milestones"; slug: string; title: string; spread: MilestoneSpread; first: boolean };

export interface Journal {
  groups: JournalGroup[];
  /** Contents first, then each group, then the milestone spreads (the last ends on "Where to next?"). */
  sections: JournalSection[];
  hiked: number;
  total: number;
  /** From the server; null leaves the milestone spreads out (the profile's summary doesn't need them). */
  milestones: Milestones | null;
}

/** "Banff National Park, AB" → "Banff National Park". */
export function regionTitle(region: string): string {
  return region.replace(/,\s*[A-Z]{2}$/, "").trim();
}

export function placeName(trail: Pick<TrailListItem, "country_code" | "province_code">): string {
  if (trail.country_code === "CA" && trail.province_code) {
    return PROVINCE_NAMES[trail.province_code] ?? trail.province_code;
  }
  return COUNTRY_NAMES[trail.country_code] ?? trail.country_code;
}

function placeKey(trail: TrailListItem): string {
  return trail.country_code === "CA" ? `CA-${trail.province_code ?? "?"}` : trail.country_code;
}

function placeRank(key: string): number {
  const index = PROVINCE_ORDER.indexOf(key.replace(/^CA-/, ""));
  if (key.startsWith("CA-")) return index === -1 ? PROVINCE_ORDER.length : index;
  return PROVINCE_ORDER.length + 1;
}

/** A stable colour per group, so a park keeps its colour as the catalogue changes. */
export function groupColour(key: string): string {
  let hash = 0;
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return BADGE_COLOURS[hash % BADGE_COLOURS.length];
}

const byRank = (a: TrailListItem, b: TrailListItem) =>
  (a.popularity_rank ?? Number.MAX_SAFE_INTEGER) - (b.popularity_rank ?? Number.MAX_SAFE_INTEGER) ||
  a.name.localeCompare(b.name);

export function groupTrails(trails: TrailListItem[]): JournalGroup[] {
  const regionCounts = new Map<string, number>();
  for (const trail of trails) regionCounts.set(trail.region, (regionCounts.get(trail.region) ?? 0) + 1);

  const groups = new Map<string, JournalGroup & { place: string; isPark: boolean }>();
  for (const trail of trails) {
    const place = placeKey(trail);
    const isPark = (regionCounts.get(trail.region) ?? 0) >= PARK_SPREAD_MIN;
    const key = isPark ? `region:${trail.region}` : `place:${place}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        title: isPark ? regionTitle(trail.region) : placeName(trail),
        subtitle: isPark ? placeName(trail) : "",
        colour: groupColour(key),
        trails: [],
        place,
        isPark,
      };
      groups.set(key, group);
    }
    group.trails.push(trail);
  }

  const all = [...groups.values()];
  for (const group of all) {
    group.trails.sort(byRank);
    if (!group.isPark) {
      const hasParks = all.some((other) => other.isPark && other.place === group.place);
      const regions = new Set(group.trails.map((trail) => regionTitle(trail.region)));
      group.subtitle = `${regions.size} ${regions.size === 1 ? "place" : "places"}`;
      if (hasParks) group.title = `More of ${group.title}`;
    }
  }
  // By province west to east; parks (largest first) before the province's "More of".
  all.sort(
    (a, b) =>
      placeRank(a.place) - placeRank(b.place) ||
      a.place.localeCompare(b.place) ||
      Number(b.isPark) - Number(a.isPark) ||
      b.trails.length - a.trails.length ||
      a.title.localeCompare(b.title),
  );
  return all.map(({ key, title, subtitle, colour, trails: groupTrails }) => ({ key, title, subtitle, colour, trails: groupTrails }));
}

/** "Banff National Park" → "banff-national-park", for ?section= in the URL. */
export function slugify(title: string): string {
  return title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Lay out the book. `catalogue` is the live catalogue; retired trails appear
 * only if the user logged them, so their badges are kept.
 */
export function buildJournal(catalogue: TrailListItem[], logs: HikeLog[], milestones: Milestones | null = null): Journal {
  const trails = new Map(catalogue.map((trail) => [trail.id, trail]));
  for (const log of logs) if (!trails.has(log.trail.id)) trails.set(log.trail.id, log.trail);
  const groups = groupTrails([...trails.values()]);

  const spreads = milestones ? milestoneSpreads(milestones) : [];
  const taken = new Set(spreads.map((spread) => spread.slug));
  const sections: JournalSection[] = [{ kind: "contents", slug: null, title: "Contents" }];
  for (const group of groups) {
    const base = slugify(group.title) || "section";
    let slug = base;
    for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${n}`;
    taken.add(slug);
    sections.push({ kind: "group", slug, title: group.title, group });
  }
  spreads.forEach((spread, index) => sections.push({ kind: "milestones", slug: spread.slug, title: spread.title, spread, first: index === 0 }));

  const hikedIds = new Set(logs.map((log) => log.trail.id));
  return {
    groups,
    sections,
    hiked: [...trails.keys()].filter((id) => hikedIds.has(id)).length,
    total: trails.size,
    milestones,
  };
}

/** How many of a group's trails are in `hiked` (trail ids). */
export function hikedInGroup(group: JournalGroup, hiked: { has: (id: string) => boolean }): number {
  return group.trails.filter((trail) => hiked.has(trail.id)).length;
}

/** How many catalogue trails the journal and the profile's Journal tab load:
 * the backend's TRAIL_CATALOG_LIMIT, which leaves headroom over the catalogue
 * (GET /api/trails clamps a bigger limit to what exists). */
export const CATALOGUE_SIZE = 250;

/** A hike as the profile sees it: a visitor's copy has no date when the owner hides dates. */
export type SummaryHike = {
  trail: TrailListItem;
  hiked_on: string | null;
  verified?: boolean;
  nights?: number | null;
  /** What the outing was; null for a plain hike (shows no label). */
  activity_type?: ActivityType | null;
};

export interface JournalSummary {
  hiked: number;
  total: number;
  /** Distinct parks and regions hiked in. */
  places: number;
  overnights: number;
  nights: number;
  /** Only when every hiked trail has one; otherwise null (a partial total would mislead). */
  distanceKm: number | null;
  elevationM: number | null;
  /** The latest hikes, newest first; in the given order when there are no dates. */
  recent: { hike: SummaryHike; colour: string }[];
  /** Groups with a hike in them, the most complete first. */
  regions: { key: string; title: string; colour: string; hiked: number; total: number }[];
}

export const RECENT_STAMPS = 6;

/** A GPS track's own nights when it has them, else the trail's typical nights. */
const nightsOf = (hike: SummaryHike) => hike.nights ?? hike.trail.typical_duration_nights ?? 0;

/**
 * The Trail Journal in numbers, for the profile's Journal tab. Built on
 * buildJournal, so the counts, groups and colours match the book.
 */
export function summarizeJournal(catalogue: TrailListItem[], hikes: SummaryHike[]): JournalSummary {
  const journal = buildJournal(catalogue, hikes as HikeLog[]);
  const hiked = new Set(hikes.map((hike) => hike.trail.id));
  const colourOf = new Map(journal.groups.flatMap((group) => group.trails.map((trail) => [trail.id, group.colour] as const)));
  const trails = hikes.map((hike) => hike.trail);
  const every = (known: (trail: TrailListItem) => number | null) =>
    trails.length > 0 && trails.every((trail) => known(trail) != null)
      ? trails.reduce((sum, trail) => sum + Number(known(trail)), 0)
      : null;
  // Newest first; undated hikes (from before Trekly, or with dates hidden)
  // after the dated ones, in the order given (the sort is stable).
  const ordered = [...hikes].sort((a, b) =>
    a.hiked_on && b.hiked_on ? b.hiked_on.localeCompare(a.hiked_on) : Number(Boolean(b.hiked_on)) - Number(Boolean(a.hiked_on)),
  );
  return {
    hiked: journal.hiked,
    total: journal.total,
    places: new Set(trails.map((trail) => trail.region)).size,
    overnights: hikes.filter((hike) => nightsOf(hike) >= 1).length,
    nights: hikes.reduce((sum, hike) => sum + nightsOf(hike), 0),
    distanceKm: every((trail) => trail.distance_km),
    elevationM: every((trail) => trail.elevation_gain_m),
    recent: ordered.slice(0, RECENT_STAMPS).map((hike) => ({ hike, colour: colourOf.get(hike.trail.id) ?? groupColour(hike.trail.region) })),
    regions: journal.groups
      .map((group) => ({ key: group.key, title: group.title, colour: group.colour, hiked: hikedInGroup(group, hiked), total: group.trails.length }))
      .filter((region) => region.hiked > 0)
      .sort((a, b) => b.hiked / b.total - a.hiked / a.total || b.hiked - a.hiked || a.title.localeCompare(b.title)),
  };
}

/** The section a ?section= value names; unknown or missing means the contents. */
export function sectionIndex(journal: Journal, slug: string | null): number {
  const index = slug ? journal.sections.findIndex((section) => section.slug === slug) : 0;
  return Math.max(index, 0);
}

/** Split a list across the two pages of a spread, the extra one on the left. */
export function halves<T>(items: T[]): [T[], T[]] {
  const cut = Math.ceil(items.length / 2);
  return [items.slice(0, cut), items.slice(cut)];
}

/** Columns and rows for `count` badges on one page (portrait, so never wider than 3). */
export function badgeGrid(count: number): { columns: number; rows: number } {
  const columns = count <= 1 ? 1 : count <= 6 ? 2 : 3;
  return { columns, rows: Math.max(1, Math.ceil(count / columns)) };
}
