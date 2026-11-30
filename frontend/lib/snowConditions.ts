/**
 * Winter conditions at a trailhead, fetched by the browser from Open-Meteo
 * (https://open-meteo.com, CC BY 4.0, no key), like the trail forecast:
 * snow depth now, snowfall over the last and next 72 hours, the freezing
 * level and the wind chill.
 *
 * The point is the trailhead from lib/forecastApi.ts (the mapped route's
 * start and its measured elevation; never high point - gain). Snow depth is
 * the weather model's estimate for that grid cell, not a measurement: the
 * section says so. Values are metric; lib/units formats them.
 */
import { clampElevation, type ForecastTrail } from "./forecastApi.ts";

const URL_BASE = "https://api.open-meteo.com/v1/forecast";
const HOURLY = ["snow_depth", "snowfall", "freezing_level_height", "temperature_2m", "wind_speed_10m"] as const;
const WINDOW_H = 72;
const CACHE_TTL_MS = 60 * 60 * 1000;
const CACHE_PREFIX = "trekly:snow:";
const TIMEOUT_MS = 8000;

export interface SnowConditions {
  /** Model snow depth at the trailhead now (cm); null when the model has none. */
  snow_depth_cm: number | null;
  /** Snowfall in the 72 h up to now / the 72 h after now (cm). */
  snowfall_past_72h_cm: number | null;
  snowfall_next_72h_cm: number | null;
  /** Height of the 0 °C level now (m above sea level). */
  freezing_level_m: number | null;
  temperature_c: number | null;
  wind_kmh: number | null;
  /** Environment Canada wind chill; null when it doesn't apply (above 10 °C or wind under 5 km/h). */
  wind_chill_c: number | null;
  /** The elevation Open-Meteo used for the trailhead (m). */
  elevation_m: number | null;
  fetched_at: string;
}

export interface SnowPoint {
  latitude: number;
  longitude: number;
  elevation_m: number | null;
}

/** The trailhead to read conditions at, or null without coordinates. */
export function snowPoint(trail: ForecastTrail): SnowPoint | null {
  const start = trail.trailhead;
  const latitude = start?.latitude ?? trail.latitude;
  const longitude = start?.longitude ?? trail.longitude;
  if (latitude == null || longitude == null) return null;
  const elevation = start?.elevation_m != null ? clampElevation(start.elevation_m, trail.max_elevation_m) : null;
  return { latitude, longitude, elevation_m: elevation };
}

export function snowUrl(point: SnowPoint): string {
  const params = new URLSearchParams({
    latitude: point.latitude.toFixed(4),
    longitude: point.longitude.toFixed(4),
    hourly: HOURLY.join(","),
    past_days: "3",
    forecast_days: "4",
    timeformat: "unixtime",
    wind_speed_unit: "kmh",
  });
  if (point.elevation_m != null) params.set("elevation", String(point.elevation_m));
  return `${URL_BASE}?${params}`;
}

/**
 * Wind chill (°C) by Environment and Climate Change Canada's formula, for
 * air at or below 10 °C and wind of at least 5 km/h; null otherwise.
 */
export function windChill(temperatureC: number | null, windKmh: number | null): number | null {
  if (temperatureC == null || windKmh == null || temperatureC > 10 || windKmh < 5) return null;
  // W = 13.12 + 0.6215 T - 11.37 V^0.16 + 0.3965 T V^0.16 (T in °C, V in km/h at 10 m).
  // The T coefficient is written as 62.15 / 100: lib/unitsUsage.test.ts reads
  // a literal 0.621... as a km-to-miles factor, which this isn't.
  const v = windKmh ** 0.16;
  return 13.12 + (62.15 / 100) * temperatureC - 11.37 * v + 0.3965 * temperatureC * v;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const numbers = (value: unknown): (number | null)[] =>
  Array.isArray(value) ? value.map((v) => (typeof v === "number" && Number.isFinite(v) ? v : null)) : [];

function sum(values: (number | null)[]): number | null {
  const known = values.filter((v): v is number => v != null);
  return known.length ? Math.round(known.reduce((a, b) => a + b, 0) * 10) / 10 : null;
}

/** Reads Open-Meteo's hourly answer at `now` (epoch ms). */
export function parseSnow(body: unknown, now: number, fetchedAt = new Date(now)): SnowConditions {
  if (!isObject(body) || !isObject(body.hourly)) throw new SnowUnavailable("no hourly data");
  const hourly = body.hourly;
  const times = numbers(hourly.time).map((t) => (t == null ? null : t * 1000));
  // The hour we're in: the last one that has started.
  let index = -1;
  times.forEach((t, i) => {
    if (t != null && t <= now) index = i;
  });
  if (index < 0) throw new SnowUnavailable("no current hour");
  const at = (name: string) => numbers(hourly[name])[index] ?? null;
  const snowfall = numbers(hourly.snowfall);
  const inWindow = (from: number, to: number) =>
    snowfall.filter((_, i) => times[i] != null && times[i]! > from && times[i]! <= to);
  const hour = 3600 * 1000;
  const current = times[index]!;
  const depth = at("snow_depth");
  const temperature = at("temperature_2m");
  const wind = at("wind_speed_10m");
  const chill = windChill(temperature, wind);
  return {
    snow_depth_cm: depth == null ? null : Math.round(depth * 1000) / 10, // m -> cm, 1 decimal
    snowfall_past_72h_cm: sum(inWindow(current - WINDOW_H * hour, current)),
    snowfall_next_72h_cm: sum(inWindow(current, current + WINDOW_H * hour)),
    freezing_level_m: at("freezing_level_height"),
    temperature_c: temperature,
    wind_kmh: wind,
    wind_chill_c: chill == null ? null : Math.round(chill),
    elevation_m: typeof body.elevation === "number" ? body.elevation : null,
    fetched_at: fetchedAt.toISOString(),
  };
}

export class SnowUnavailable extends Error {}

export function snowCacheKey(trailId: string, point: SnowPoint): string {
  return `${CACHE_PREFIX}${trailId}:${point.latitude.toFixed(4)}:${point.longitude.toFixed(4)}:${point.elevation_m}`;
}

export function readCachedSnow(storage: Pick<Storage, "getItem"> | null, key: string, now = Date.now()): SnowConditions | null {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as SnowConditions;
    return now - Date.parse(value.fetched_at) < CACHE_TTL_MS ? value : null;
  } catch {
    return null;
  }
}

function session(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** Conditions for a trail, or null when it has no coordinates. Throws SnowUnavailable when Open-Meteo fails. */
export async function getSnowConditions(trail: ForecastTrail, signal?: AbortSignal): Promise<SnowConditions | null> {
  const point = snowPoint(trail);
  if (!point) return null;
  const key = snowCacheKey(trail.id, point);
  const cached = readCachedSnow(session(), key);
  if (cached) return cached;
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetch(snowUrl(point), { signal: combined });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new SnowUnavailable("network");
  }
  if (!res.ok) throw new SnowUnavailable(`HTTP ${res.status}`);
  const conditions = parseSnow(await res.json(), Date.now());
  try {
    session()?.setItem(key, JSON.stringify(conditions));
  } catch {
    // Storage full or blocked: fine, it's only a cache.
  }
  return conditions;
}
