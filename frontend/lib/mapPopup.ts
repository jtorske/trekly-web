import { WINTER_ACTIVITY_LABELS } from "./exploreFilters.ts";
import { TERRAIN_LABELS, type Terrain } from "./terrain.ts";
import type { TrailSearchItem, WinterActivity } from "./trailsApi";
import { formatTrailDistance, type UnitSystem } from "./units.ts";

const ACTIVITY_ORDER: WinterActivity[] = ["winter_hike", "snowshoe", "xc_ski"];

export interface PopupFacts {
  /** The difficulty chip; null when the trail has none we know. */
  terrain: Terrain | null;
  /** Short facts after it ("11.2 km round trip", "XC ski"), only the known ones. */
  facts: string[];
}

/**
 * What a map popup says under the trail's name, the way its card does:
 * difficulty, distance, and in winter mode the winter activities. Nothing
 * unknown becomes an empty placeholder.
 */
export function popupFacts(
  trail: Pick<TrailSearchItem, "terrain" | "distance_km" | "route_type" | "winter_activities" | "winter_route_ends">,
  { winter, units }: { winter: boolean; units: UnitSystem },
): PopupFacts {
  const terrain = trail.terrain && trail.terrain in TERRAIN_LABELS ? trail.terrain : null;
  const activities = winter ? ACTIVITY_ORDER.filter((a) => (trail.winter_activities ?? []).includes(a)) : [];
  // A shorter winter route: the summer distance would mislead (as on the cards).
  const partialWinter = activities.length > 0 && Boolean(trail.winter_route_ends);
  const distance = partialWinter ? "Shorter winter route" : formatTrailDistance(trail.distance_km, trail.route_type, units);
  const facts = [distance, ...activities.map((a) => WINTER_ACTIVITY_LABELS[a])].filter(
    (fact): fact is string => Boolean(fact),
  );
  return { terrain, facts };
}
