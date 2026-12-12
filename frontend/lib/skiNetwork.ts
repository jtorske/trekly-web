import type { NetworkDifficulty, NetworkTrail, TrailNetwork } from "./trailsApi.ts";

/**
 * Ski trail colours by difficulty: the same values the static route map uses
 * (backend scripts/route_maps.py DIFFICULTY_COLOURS), so the image and the
 * interactive map agree.
 */
export const DIFFICULTY_COLOURS: Record<NetworkDifficulty, string> = {
  easy: "#228b48",
  intermediate: "#1e62c8",
  difficult: "#161616",
  unknown: "#878787",
};

export const DIFFICULTY_LABELS: Record<NetworkDifficulty, string> = {
  easy: "Easy",
  intermediate: "Intermediate",
  difficult: "Difficult",
  unknown: "Not rated",
};

export const LIT_COLOUR = "#ffc83c";

const ORDER: NetworkDifficulty[] = ["easy", "intermediate", "difficult", "unknown"];

/** The legend rows the network needs: its difficulties in order, then "Lit at night" if any trail is lit. */
export function legendItems(trails: NetworkTrail[]): { key: NetworkDifficulty | "lit"; label: string }[] {
  const items: { key: NetworkDifficulty | "lit"; label: string }[] = ORDER.filter((d) =>
    trails.some((t) => t.difficulty === d),
  ).map((d) => ({ key: d, label: DIFFICULTY_LABELS[d] }));
  if (trails.some((t) => t.lit)) items.push({ key: "lit", label: "Lit at night" });
  return items;
}

export type NetworkProps = { name: string | null; difficulty: NetworkDifficulty; lit: boolean; major: boolean };

/** The network as GeoJSON ([lng, lat]) for a MapLibre source. */
export function networkGeoJSON(network: TrailNetwork): GeoJSON.FeatureCollection<GeoJSON.LineString, NetworkProps> {
  return {
    type: "FeatureCollection",
    features: network.trails
      .filter((t) => t.line.length >= 2)
      .map((t) => ({
        type: "Feature",
        properties: { name: t.name, difficulty: t.difficulty, lit: t.lit, major: t.major },
        geometry: { type: "LineString", coordinates: t.line.map(([lat, lng]) => [lng, lat]) },
      })),
  };
}

/** [[west, south], [east, north]] around every trail (and the lodge). */
export function networkBounds(network: TrailNetwork): [[number, number], [number, number]] | null {
  const points = network.trails.flatMap((t) => t.line);
  if (network.lodge) points.push(network.lodge.at);
  if (points.length === 0) return null;
  const lats = points.map((p) => p[0]);
  const lngs = points.map((p) => p[1]);
  return [
    [Math.min(...lngs), Math.min(...lats)],
    [Math.max(...lngs), Math.max(...lats)],
  ];
}
