/**
 * Where trails are: park and province page URLs, and straight-line
 * distances (to nearby trails and to the cities the "near Calgary" pages
 * are about). Pure, so it's tested without a server.
 */
import { PROVINCE_NAMES } from "./exploreFilters.ts";

/** "Parc national de la Gaspésie" -> "parc-national-de-la-gaspesie". */
export function slugify(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** "AB" -> "alberta", "NL" -> "newfoundland-and-labrador". */
export const PROVINCE_SLUGS: Record<string, string> = Object.fromEntries(
  Object.entries(PROVINCE_NAMES).map(([code, name]) => [code, slugify(name)]),
);

export function provinceCodeForSlug(slug: string): string | null {
  return Object.entries(PROVINCE_SLUGS).find(([, s]) => s === slug)?.[0] ?? null;
}

export function provinceName(code: string | null | undefined): string | null {
  return code ? (PROVINCE_NAMES[code] ?? null) : null;
}

export function parkHref(parkName: string): string {
  return `/parks/${slugify(parkName)}`;
}

export function provinceHref(code: string): string {
  return `/provinces/${PROVINCE_SLUGS[code] ?? slugify(code)}`;
}

export function collectionHref(slug: string): string {
  return `/hikes/${slug}`;
}

export interface Point {
  latitude: number;
  longitude: number;
}

/** Great-circle distance in km (haversine). */
export function kmBetween(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLng = (b.longitude - a.longitude) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export function pointOf(trail: { latitude?: number | null; longitude?: number | null }): Point | null {
  if (trail.latitude == null || trail.longitude == null) return null;
  return { latitude: Number(trail.latitude), longitude: Number(trail.longitude) };
}

export interface City extends Point {
  name: string;
  province: string;
}

/**
 * Cities people search "hikes near …" for, at their city-centre coordinates.
 * A "near" page lists trailheads within NEAR_CITY_KM in a straight line.
 */
export const CITIES: City[] = [
  { name: "Calgary", province: "AB", latitude: 51.0447, longitude: -114.0719 },
  { name: "Edmonton", province: "AB", latitude: 53.5461, longitude: -113.4938 },
  { name: "Vancouver", province: "BC", latitude: 49.2827, longitude: -123.1207 },
  { name: "Victoria", province: "BC", latitude: 48.4284, longitude: -123.3656 },
  { name: "Kelowna", province: "BC", latitude: 49.888, longitude: -119.496 },
  { name: "Whitehorse", province: "YT", latitude: 60.7212, longitude: -135.0568 },
  { name: "Toronto", province: "ON", latitude: 43.6532, longitude: -79.3832 },
  { name: "Ottawa", province: "ON", latitude: 45.4215, longitude: -75.6972 },
  { name: "Montreal", province: "QC", latitude: 45.5017, longitude: -73.5673 },
  { name: "Quebec City", province: "QC", latitude: 46.8139, longitude: -71.208 },
  { name: "Halifax", province: "NS", latitude: 44.6488, longitude: -63.5752 },
  { name: "St. John's", province: "NL", latitude: 47.5615, longitude: -52.7126 },
];

export const NEAR_CITY_KM = 150;

/** The closest listed city to a point, with its distance; null past maxKm. */
export function nearestCity(point: Point, maxKm = 250): { city: City; km: number } | null {
  let best: { city: City; km: number } | null = null;
  for (const city of CITIES) {
    const km = kmBetween(point, city);
    if (km <= maxKm && (!best || km < best.km)) best = { city, km };
  }
  return best;
}

/** "1st", "2nd", "3rd", "11th", "22nd". */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"}`;
}
