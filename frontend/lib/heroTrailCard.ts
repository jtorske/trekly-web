/**
 * What the landing page's trail card says about the photo on show (pure, so
 * node tests can load it). A photo linked to a trail gets its name, park,
 * "Easy · 4.8 km · Snowshoe", today's weather when Open-Meteo answers, and
 * "View trail"; an unlinked one gets only its place and credit.
 */
import { WINTER_ACTIVITY_LABELS } from "./exploreFilters.ts";
import type { HeroTrail } from "./landingPhotos.ts";
import { TERRAIN_LABELS } from "./terrain.ts";
import { formatDistance, formatSnow, formatTemperature, type UnitSystem } from "./units.ts";

/** Winter activities in the order the card names the first of. */
const ACTIVITY_ORDER = ["snowshoe", "xc_ski", "winter_hike"] as const;

/** "Snowshoe" in winter; "Day hike" / "Backpacking" in summer; null when unknown. */
export function trailActivity(trail: HeroTrail, winter: boolean): string | null {
  if (winter) {
    const first = ACTIVITY_ORDER.find((activity) => trail.winter_activities.includes(activity));
    return first ? WINTER_ACTIVITY_LABELS[first] : null;
  }
  if (trail.typical_duration_nights == null) return null;
  return trail.typical_duration_nights > 0 ? "Backpacking" : "Day hike";
}

/**
 * "Easy · 4.8 km · Snowshoe". A trail that's only partly a winter route
 * doesn't claim the summer distance in winter.
 */
export function trailFacts(trail: HeroTrail, winter: boolean, units: UnitSystem = "metric"): string {
  const partialWinter = winter && Boolean(trail.winter_route_ends);
  const distance = partialWinter ? "Shorter winter route" : trail.distance_km ? formatDistance(trail.distance_km, units) : null;
  return [TERRAIN_LABELS[trail.terrain], distance, trailActivity(trail, winter)].filter(Boolean).join(" · ");
}

/** What the weather line needs (lib/snowConditions.ts). */
export interface CardWeather {
  temperature_c: number | null;
  snowfall_past_72h_cm: number | null;
}

/**
 * "−6°C now · 12 cm new snow in 3 days". The snow part only when some fell;
 * null (no line) when there's nothing to say.
 */
export function weatherLine(weather: CardWeather | null, units: UnitSystem = "metric"): string | null {
  if (!weather) return null;
  const parts: string[] = [];
  if (weather.temperature_c != null && Number.isFinite(weather.temperature_c)) {
    // A true minus sign: it reads better than a hyphen at this size.
    parts.push(`${formatTemperature(weather.temperature_c, units).replace("-", "−")} now`);
  }
  const snow = weather.snowfall_past_72h_cm;
  if (snow != null && snow >= 0.5) parts.push(`${formatSnow(snow, units)} new snow in 3 days`);
  return parts.length ? parts.join(" · ") : null;
}

/**
 * A trail from the catalogue search, as a hero photo's linked trail: what
 * the admin preview's card shows before the photo is saved (the API sends
 * the full record once it is, trailhead included).
 */
export function heroTrailFromItem(item: {
  id: string;
  slug?: string | null;
  name: string;
  park_name: string | null;
  terrain: HeroTrail["terrain"];
  distance_km: number | null;
  route_type: string | null;
  typical_duration_nights: number | null;
  winter_activities?: string[];
  winter_route_ends?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}): HeroTrail {
  return {
    id: item.id,
    slug: item.slug ?? item.id,
    name: item.name,
    park_name: item.park_name,
    terrain: item.terrain,
    distance_km: item.distance_km,
    route_type: item.route_type,
    typical_duration_nights: item.typical_duration_nights,
    winter_activities: item.winter_activities ?? [],
    winter_route_ends: item.winter_route_ends ?? null,
    latitude: item.latitude ?? null,
    longitude: item.longitude ?? null,
    max_elevation_m: null,
    trailhead: null,
  };
}
