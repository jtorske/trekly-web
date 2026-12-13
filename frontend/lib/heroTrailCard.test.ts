import test from "node:test";
import assert from "node:assert/strict";
import { trailActivity, trailFacts, weatherLine } from "./heroTrailCard.ts";
import type { HeroTrail } from "./landingPhotos.ts";

const TRAIL: HeroTrail = {
  id: "t1",
  slug: "emerald-lake-loop",
  name: "Emerald Lake Loop",
  park_name: "Yoho National Park",
  terrain: "easy",
  distance_km: 4.8,
  route_type: "loop",
  typical_duration_nights: 0,
  winter_activities: ["xc_ski", "snowshoe"],
  winter_route_ends: null,
  latitude: 51.44,
  longitude: -116.53,
  max_elevation_m: 1310,
  trailhead: null,
};

test("the facts line: difficulty, distance and the season's activity", () => {
  assert.equal(trailFacts(TRAIL, true), "Easy · 4.8 km · Snowshoe");
  assert.equal(trailFacts(TRAIL, false), "Easy · 4.8 km · Day hike");
  assert.equal(trailFacts({ ...TRAIL, typical_duration_nights: 2 }, false), "Easy · 4.8 km · Backpacking");
  assert.equal(trailFacts(TRAIL, true, "imperial"), "Easy · 3 mi · Snowshoe");
  // A partial winter route doesn't claim the summer distance.
  assert.equal(trailFacts({ ...TRAIL, winter_route_ends: "Lake" }, true), "Easy · Shorter winter route · Snowshoe");
  assert.equal(trailFacts({ ...TRAIL, distance_km: null, winter_activities: [] }, true), "Easy");
  assert.equal(trailActivity({ ...TRAIL, winter_activities: ["winter_hike"] }, true), "Winter hike");
  assert.equal(trailActivity({ ...TRAIL, typical_duration_nights: null }, false), null);
});

test("the weather line: temperature now, and new snow only when some fell", () => {
  assert.equal(weatherLine({ temperature_c: -6.4, snowfall_past_72h_cm: 12 }), "\u22126°C now · 12 cm new snow in 3 days");
  assert.equal(weatherLine({ temperature_c: 14, snowfall_past_72h_cm: 0 }), "14°C now");
  assert.equal(weatherLine({ temperature_c: null, snowfall_past_72h_cm: 3 }), "3 cm new snow in 3 days");
  assert.equal(weatherLine({ temperature_c: -10, snowfall_past_72h_cm: 2 }, "imperial"), "14°F now · 0.8 in new snow in 3 days");
  // Nothing known: no line at all.
  assert.equal(weatherLine({ temperature_c: null, snowfall_past_72h_cm: null }), null);
  assert.equal(weatherLine(null), null);
});
