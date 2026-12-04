import test from "node:test";
import assert from "node:assert/strict";
import {
  jsonLdScript,
  nearbyTrails,
  trailBreadcrumbs,
  trailDescription,
  trailFaq,
  trailImage,
  trailImageAlt,
  trailIntro,
  trailJsonLd,
  trailTitle,
} from "./trailSeo.ts";
import type { TrailDetail } from "./trailsApi";

const AGNES: TrailDetail = {
  id: "t1", slug: "lake-agnes-tea-house", name: "Lake Agnes Tea House", region: "Banff National Park, AB",
  terrain: "easy", country_code: "CA", province_code: "AB", park_name: "Banff National Park", park_type: "national",
  typical_duration_nights: 0, route_type: "out_and_back", distance_km: 7.2, elevation_gain_m: 400,
  popularity_rank: 1, latitude: 51.4167, longitude: -116.2167, retired_at: null, photo: null, route_map: null,
  max_elevation_m: 2135, climate_zone: "alpine",
  description: "A steady climb from Lake Louise to a historic tea house. Bring cash for tea.",
  seasonal_conditions: [], has_watchable_campgrounds: false, trail_permit: false, booked_through: null,
};

test("titles carry the numbers and park, dropping parts to fit 60 characters", () => {
  // 51 characters before the layout's " | Trekly".
  for (const trail of [AGNES, { ...AGNES, name: "Elizabeth Parker Hut / Lake O'Hara" }, { ...AGNES, name: "A".repeat(70) }]) {
    assert.ok(trailTitle(trail).length <= 51 || trailTitle(trail) === trail.name, trailTitle(trail));
  }
  assert.equal(trailTitle({ ...AGNES, name: "Ha Ling", park_name: "Yoho National Park" }), "Ha Ling Hike: 7.2 km, 400 m | Yoho National Park");
  assert.equal(trailTitle({ ...AGNES, name: "Ha Ling Peak", park_name: "Kananaskis Country" }), "Ha Ling Peak Hike: 7.2 km | Kananaskis Country");
  assert.equal(trailTitle(AGNES), "Lake Agnes Tea House Hike: 7.2 km, 400 m");
  assert.equal(trailTitle({ ...AGNES, elevation_gain_m: null, distance_km: null }), "Lake Agnes Tea House Hike | Banff National Park");
});

test("descriptions come from the trail's own data, whole sentences, at most 160 characters", () => {
  const dogs = { ...AGNES, dog_policy: "on_leash" as const, winter_activities: ["snowshoe" as const] };
  assert.equal(
    trailDescription(dogs),
    "Lake Agnes Tea House: an easy 7.2 km out-and-back day hike in Banff National Park, Alberta, with 400 m of elevation gain. "
      + "Dogs allowed on leash.",
  );
  const overnight = trailDescription({ ...AGNES, terrain: "difficult", typical_duration_nights: 3, description: null });
  assert.match(overnight, /^Lake Agnes Tea House: a difficult 7\.2 km out-and-back 3-night backpacking trip in Banff National Park, Alberta/);
  // A first sentence that doesn't fit whole is left out, never cut off.
  const long = trailDescription({ ...AGNES, description: `${"word ".repeat(30)}end. More.` });
  assert.ok(long.length <= 160);
  assert.ok(!long.includes("word") && !long.includes("…"));
});

test("the intro and FAQ say only what the data says", () => {
  const trail = { ...AGNES, dog_policy: "not_allowed" as const, dog_policy_source_url: "https://parks.canada.ca/dogs" };
  const intro = trailIntro(trail, { rank: 2, of: 31 });
  assert.equal(
    intro,
    "Lake Agnes Tea House is an easy 7.2 km out-and-back day hike in Banff National Park, Alberta. "
      + "It climbs 400 m to a high point of 2,135 m. "
      + "It's the 2nd most popular of the 31 Banff National Park hikes on Trekly. Dogs aren't allowed.",
  );
  // No park rank: the nearest city instead.
  assert.match(trailIntro(AGNES, null), /about 1\d\d km from Calgary in a straight line\.$/);
  const faq = trailFaq(trail);
  assert.deepEqual(faq.map((f) => f.question), [
    "How long is the Lake Agnes Tea House hike?",
    "How hard is the Lake Agnes Tea House hike?",
    "Are dogs allowed on Lake Agnes Tea House?",
    "Can you hike Lake Agnes Tea House in winter?",
    "Where is Lake Agnes Tea House?",
  ]);
  assert.equal(faq[2].answer, "No, dogs aren't allowed on this trail.");
  assert.equal(faq[2].source?.href, "https://parks.canada.ca/dogs");
  assert.equal(faq[3].answer, "Trekly doesn't list it as a winter route.");
  // An unknown rule is never answered yes or no.
  assert.match(trailFaq(AGNES)[2].answer, /don't have an official rule/);
});

test("alt text names the trail, park and what the image shows", () => {
  assert.equal(trailImageAlt(AGNES, "photo", "trail"), "Lake Agnes Tea House, Banff National Park: the trail");
  assert.equal(trailImageAlt(AGNES, "photo", "park", true), "Lake Agnes Tea House, Banff National Park: scenery in the park in winter");
  assert.equal(trailImageAlt(AGNES, "map", null), "Route map of Lake Agnes Tea House, Banff National Park");
});

test("nearby trails are the closest by trailhead; breadcrumbs go Home > Province > Park > Trail", () => {
  const near = { ...AGNES, id: "t2", slug: "b", name: "Plain of Six Glaciers", latitude: 51.41, longitude: -116.25 };
  const far = { ...AGNES, id: "t3", slug: "c", name: "Far", latitude: 60, longitude: -135 };
  assert.deepEqual(nearbyTrails(AGNES, [AGNES, far, near]).map((n) => n.trail.name), ["Plain of Six Glaciers", "Far"]);
  assert.deepEqual(trailBreadcrumbs(AGNES, "/trails/lake-agnes-tea-house").map((c) => c.href), [
    "/", "/provinces/alberta", "/parks/banff-national-park", "/trails/lake-agnes-tea-house",
  ]);
  const ld = trailJsonLd(AGNES, "https://trekly.ca/trails/lake-agnes-tea-house", trailBreadcrumbs(AGNES, "/trails/lake-agnes-tea-house"), (p) => `https://trekly.ca${p}`);
  const graph = ld["@graph"] as Record<string, unknown>[];
  assert.equal(graph[1]["@type"], "BreadcrumbList");
  assert.deepEqual((graph[1].itemListElement as { item: string }[]).map((i) => i.item)[2], "https://trekly.ca/parks/banff-national-park");
  assert.deepEqual(graph[0].containedInPlace, { "@type": "Park", name: "Banff National Park", url: "https://trekly.ca/parks/banff-national-park" });
});

test("the social image is the photo, else the route map", () => {
  assert.equal(trailImage(AGNES), null);
  const map = { hero_url: "https://cdn/map.webp", thumb_url: "", width: 1600, height: 900 };
  assert.equal(trailImage({ ...AGNES, route_map: map })?.url, "https://cdn/map.webp");
});

test("structured data is a tourist attraction with coordinates and region", () => {
  const data = trailJsonLd(AGNES, "https://trekly.example/trails/lake-agnes-tea-house");
  assert.deepEqual(data["@type"], ["TouristAttraction", "Place"]);
  assert.deepEqual(data.geo, { "@type": "GeoCoordinates", latitude: 51.4167, longitude: -116.2167 });
  assert.deepEqual(data.address, { "@type": "PostalAddress", addressRegion: "Alberta", addressCountry: "CA" });
  assert.deepEqual(data.containedInPlace, { "@type": "Park", name: "Banff National Park" });
  assert.equal(jsonLdScript({ name: "</script><b>" }), '{"name":"\\u003c/script>\\u003cb>"}');
});
