import test from "node:test";
import assert from "node:assert/strict";
import { parseSnow, readCachedSnow, snowPoint, snowUrl, windChill } from "./snowConditions.ts";

const HOUR = 3600;
const NOW_S = 1_800_000_000; // a fixed "now", on the hour
const NOW = NOW_S * 1000;

/** 7 days of hours around NOW (3 back, 4 ahead), snowing 1 cm/h in some hours. */
function body(overrides: Record<string, unknown> = {}) {
  const time: number[] = [];
  for (let t = NOW_S - 72 * HOUR; t < NOW_S + 96 * HOUR; t += HOUR) time.push(t);
  const snowfall = time.map((t) => (t > NOW_S - 10 * HOUR && t <= NOW_S ? 1 : t > NOW_S && t <= NOW_S + 5 * HOUR ? 2 : 0));
  return {
    elevation: 1650,
    hourly: {
      time,
      snowfall,
      snow_depth: time.map(() => 0.85),
      freezing_level_height: time.map(() => 1200),
      temperature_2m: time.map(() => -12),
      wind_speed_10m: time.map(() => 20),
      ...overrides,
    },
  };
}

test("reads the current hour and the 72 h windows either side", () => {
  const snow = parseSnow(body(), NOW);
  assert.equal(snow.snow_depth_cm, 85);
  assert.equal(snow.snowfall_past_72h_cm, 10); // 10 hours of 1 cm, including the current hour
  assert.equal(snow.snowfall_next_72h_cm, 10); // 5 hours of 2 cm after now
  assert.equal(snow.freezing_level_m, 1200);
  assert.equal(snow.elevation_m, 1650);
  assert.equal(snow.wind_chill_c, -20);
});

test("missing values stay null rather than zero", () => {
  const snow = parseSnow(body({ snow_depth: [], snowfall: [] }), NOW);
  assert.equal(snow.snow_depth_cm, null);
  assert.equal(snow.snowfall_past_72h_cm, null);
  assert.equal(snow.snowfall_next_72h_cm, null);
});

test("bad or empty answers throw instead of showing made-up conditions", () => {
  assert.throws(() => parseSnow({}, NOW));
  assert.throws(() => parseSnow({ hourly: { time: [NOW_S + HOUR] } }, NOW));
});

test("wind chill follows Environment Canada's formula and limits", () => {
  assert.equal(Math.round(windChill(-20, 30)!), -33);
  assert.equal(Math.round(windChill(-5, 10)!), -9);
  assert.equal(windChill(12, 30), null); // too warm
  assert.equal(windChill(-10, 3), null); // too calm
  assert.equal(windChill(null, 20), null);
});

test("uses the trailhead and its clamped elevation, never high point minus gain", () => {
  const trail = {
    id: "t1", latitude: 51.0, longitude: -115.0, max_elevation_m: 2000,
    trailhead: { latitude: 51.1, longitude: -115.1, elevation_m: 2400 },
  };
  assert.deepEqual(snowPoint(trail), { latitude: 51.1, longitude: -115.1, elevation_m: 2000 });
  assert.deepEqual(snowPoint({ ...trail, trailhead: null }), { latitude: 51.0, longitude: -115.0, elevation_m: null });
  assert.equal(snowPoint({ ...trail, trailhead: null, latitude: null }), null);
  const url = new URL(snowUrl({ latitude: 51.1, longitude: -115.1, elevation_m: 2000 }));
  assert.equal(url.searchParams.get("elevation"), "2000");
  assert.equal(url.searchParams.get("past_days"), "3");
  assert.ok(url.searchParams.get("hourly")!.includes("snow_depth"));
});

test("the cache expires after an hour", () => {
  const value = { ...parseSnow(body(), NOW), fetched_at: new Date(NOW).toISOString() };
  const storage = { getItem: () => JSON.stringify(value) };
  assert.ok(readCachedSnow(storage, "k", NOW + 59 * 60 * 1000));
  assert.equal(readCachedSnow(storage, "k", NOW + 61 * 60 * 1000), null);
});
