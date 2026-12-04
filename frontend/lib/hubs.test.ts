import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCatalog,
  collectionDescription,
  collectionIntro,
  COLLECTION_MIN_TRAILS,
  hubTitle,
  isIndexableHub,
  isLakeHike,
  lastModified,
  parkDescription,
  parkIntro,
  parkTitle,
  provinceDescription,
  provinceIntro,
  type HubTrail,
} from "./hubs.ts";
import { kmBetween, nearestCity, ordinal, parkHref, provinceCodeForSlug, provinceHref, slugify } from "./places.ts";

let n = 0;
function trail(fields: Partial<HubTrail>): HubTrail {
  n += 1;
  return {
    id: `t${n}`, slug: `trail-${n}`, name: `Trail ${n}`, region: "Banff National Park, AB", terrain: "easy",
    country_code: "CA", province_code: "AB", park_name: "Banff National Park", park_type: "national",
    typical_duration_nights: 0, route_type: "out_and_back", distance_km: 5, elevation_gain_m: 300,
    popularity_rank: n, latitude: 51.18, longitude: -115.57, retired_at: null, dog_policy: "on_leash",
    winter_activities: [],
    ...fields,
  };
}

// Banff: 6 hikes (5 dog-friendly, 5 easy, 2 lake hikes) and a winter-only ski track.
const BANFF = [
  trail({ name: "Lake Agnes Tea House", distance_km: 7.2 }),
  trail({ name: "Johnston Canyon", winter_activities: ["winter_hike"] }),
  trail({ name: "Tunnel Mountain" }),
  trail({ name: "Moraine Lake Shoreline" }),
  trail({ name: "Fenland Trail", distance_km: 2.1 }),
  trail({ name: "Sentinel Pass", terrain: "difficult", dog_policy: "not_allowed", distance_km: 11.6 }),
  trail({ name: "Spray River Ski", winter_only: true, winter_activities: ["xc_ski"] }),
];
const ONE_PARK = [trail({ name: "Crypt Lake", park_name: "Waterton Lakes National Park", latitude: 49.08, longitude: -113.9 })];
const NO_PARK = [trail({ name: "Ha Ling Peak", park_name: null, park_type: "none", region: "Canmore, AB" })];
const CATALOG = buildCatalog([...BANFF, ...ONE_PARK, ...NO_PARK]);

test("slugs and links for parks and provinces", () => {
  assert.equal(slugify("Parc national de la Gaspésie"), "parc-national-de-la-gaspesie");
  assert.equal(slugify("Elizabeth Parker Hut / Lake O'Hara"), "elizabeth-parker-hut-lake-ohara");
  assert.equal(parkHref("Banff National Park"), "/parks/banff-national-park");
  assert.equal(provinceHref("NL"), "/provinces/newfoundland-and-labrador");
  assert.equal(provinceCodeForSlug("british-columbia"), "BC");
  assert.equal(provinceCodeForSlug("narnia"), null);
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 101].map(ordinal), ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "101st"]);
});

test("distances are great-circle km; the nearest city is within reach or none", () => {
  const banff = { latitude: 51.1784, longitude: -115.5708 };
  const calgary = { latitude: 51.0447, longitude: -114.0719 };
  assert.ok(Math.abs(kmBetween(banff, calgary) - 105) < 5);
  assert.equal(nearestCity(banff)?.city.name, "Calgary");
  assert.equal(nearestCity({ latitude: 80, longitude: -80 }), null);
});

test("parks group their trails, most popular first; tiny parks stay out of search", () => {
  const banff = CATALOG.parks.find((p) => p.slug === "banff-national-park")!;
  assert.equal(banff.trails.length, 7);
  assert.equal(banff.trails[0].name, "Lake Agnes Tea House");
  assert.deepEqual(banff.provinces, ["AB"]);
  assert.ok(isIndexableHub(banff.trails.length));
  assert.ok(!isIndexableHub(1));
  // A trail in no park is in its province only.
  assert.ok(!CATALOG.parks.some((p) => p.trails.some((t) => t.name === "Ha Ling Peak")));
  const alberta = CATALOG.provinces.find((p) => p.code === "AB")!;
  assert.equal(alberta.trails.length, 9);
  assert.deepEqual(alberta.parks.map((p) => p.name), ["Banff National Park", "Waterton Lakes National Park"]);
});

test("collections need at least 5 trails and the right facts", () => {
  const slugs = CATALOG.collections.map((c) => c.slug);
  assert.ok(slugs.includes("easy-hikes-in-banff-national-park"));
  assert.ok(slugs.includes("dog-friendly-hikes-in-banff-national-park"));
  // Only 2 lake hikes and 2 winter trails in Banff: no page.
  assert.ok(!slugs.includes("lake-hikes-in-banff-national-park"));
  assert.ok(!slugs.includes("winter-hikes-in-banff-national-park"));
  for (const c of CATALOG.collections) assert.ok(c.trails.length >= COLLECTION_MIN_TRAILS, c.slug);
  const dogs = CATALOG.collections.find((c) => c.slug === "dog-friendly-hikes-in-banff-national-park")!;
  assert.ok(dogs.trails.every((t) => t.dog_policy === "on_leash" && !t.winter_only));
  // No two pages of one kind list the same trails.
  const sets = CATALOG.collections.map((c) => `${c.kind}:${c.trails.map((t) => t.id).sort()}`);
  assert.equal(new Set(sets).size, sets.length);
  assert.ok(isLakeHike({ name: "Joffre Lakes" }) && isLakeHike({ name: "Lac des Cygnes" }) && !isLakeHike({ name: "Lakeview Ridge" }));
});

test("hub titles, descriptions and intros are from the data and fit their limits", () => {
  const banff = CATALOG.parks.find((p) => p.slug === "banff-national-park")!;
  assert.equal(parkTitle(banff), "Best Hikes in Banff National Park (7 trails)");
  assert.equal(hubTitle("Best hikes in Parc national des Hautes-Gorges-de-la-Rivière-Malbaie", 1), "Best Hikes in Parc national des Hautes-Gorges-de-la-Rivière-Malbaie");
  assert.equal(hubTitle("Dog-friendly hikes in Kananaskis Country", 9), "Dog-Friendly Hikes in Kananaskis Country (9 trails)");
  const description = parkDescription(banff);
  assert.ok(description.length <= 160, description);
  assert.match(description, /^The 6 best hikes in Banff National Park, Alberta: 5 easy and 1 difficult\./);
  assert.equal(
    parkIntro(banff),
    "Trekly lists 6 hikes in Banff National Park, Alberta: 5 easy and 1 difficult. "
      + "6 are day hikes; the longest is Sentinel Pass at 11.6 km. "
      + "Dogs are allowed on leash on 5 of them and not allowed on 1, from the park's own rules. "
      + "In winter, 2 trails are listed for winter hike and cross-country ski.",
  );
  const alberta = CATALOG.provinces.find((p) => p.code === "AB")!;
  assert.ok(provinceDescription(alberta).length <= 160);
  assert.match(provinceIntro(alberta), /^Trekly lists 8 hikes in Alberta across 2 parks and protected areas/);
  const easy = CATALOG.collections.find((c) => c.slug === "easy-hikes-in-banff-national-park")!;
  assert.ok(collectionDescription(easy).length <= 160);
  assert.match(collectionIntro(easy), /^5 easy hikes in Banff National Park, rated easy by Trekly\. They range from 2\.1 km to 7\.2 km\.$/);
});

test("a hub's lastmod is its newest trail change", () => {
  const stamps = new Map([[BANFF[0].slug, "2026-11-01T00:00:00Z"], [BANFF[1].slug, "2026-11-20T00:00:00Z"]]);
  assert.equal(lastModified(BANFF, stamps)?.toISOString(), "2026-11-20T00:00:00.000Z");
  assert.equal(lastModified(NO_PARK, stamps), undefined);
});
