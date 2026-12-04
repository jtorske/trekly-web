import test from "node:test";
import assert from "node:assert/strict";
import {
  ATES_EXPLANATIONS,
  distanceSourceLink,
  publisherName,
  ATES_LABELS,
  AVALANCHE_DISCLAIMER,
  exposureOf,
  hideSummerStats,
  showAvalancheForecast,
  winterActivityNames,
  winterKit,
  winterLinks,
} from "./winterTrail.ts";

test("unknown exposure never reads as none, and a missing value is unknown", () => {
  assert.equal(ATES_LABELS.unknown, "Unknown - check before you go");
  assert.doesNotMatch(ATES_LABELS.unknown, /none|no avalanche/i);
  assert.equal(exposureOf({}), "unknown");
  assert.equal(exposureOf({ avalanche_exposure: undefined }), "unknown");
  assert.match(ATES_EXPLANATIONS.unknown, /doesn't mean there's no avalanche terrain/);
});

test("no label, explanation or kit line ever calls terrain safe", () => {
  const kit = winterKit({ winter_activities: ["snowshoe"], avalanche_exposure: "complex" }).flatMap((item) => [
    item.label,
    item.why,
  ]);
  for (const text of [...Object.values(ATES_LABELS), ...Object.values(ATES_EXPLANATIONS), AVALANCHE_DISCLAIMER, ...kit]) {
    assert.doesNotMatch(text, /\bsafe(ly|ty)?\b/i, text);
  }
});

test("the avalanche forecast shows for everything but rated non-avalanche terrain", () => {
  for (const exposure of ["unknown", "simple", "challenging", "complex"] as const) {
    assert.equal(showAvalancheForecast(exposure), true);
  }
  assert.equal(showAvalancheForecast("none"), false);
});

test("the fixed disclaimer is word for word", () => {
  assert.equal(
    AVALANCHE_DISCLAIMER,
    "Trekly links to Avalanche Canada for convenience only. Get trained, carry rescue gear in avalanche terrain, and read the full forecast.",
  );
});

test("activities in a fixed order with readable names", () => {
  assert.deepEqual(winterActivityNames(["xc_ski", "winter_hike"]), ["Winter hike", "Cross-country ski"]);
  assert.deepEqual(winterActivityNames(undefined), []);
});

test("official links: report, source, rating, roads by province, avalanche forecast", () => {
  const ab = winterLinks({
    winter_report_url: "https://parks.canada.ca/conditions",
    winter_source_url: "https://parks.canada.ca/winter",
    avalanche_source_url: "https://parks.canada.ca/ates",
    province_code: "AB",
    avalanche_exposure: "simple",
  });
  assert.deepEqual(ab.map((l) => l.href), [
    "https://parks.canada.ca/conditions",
    "https://parks.canada.ca/winter",
    "https://parks.canada.ca/ates",
    "https://511.alberta.ca",
    "https://avalanche.ca/map",
  ]);
  const bc = winterLinks({ province_code: "BC", avalanche_exposure: "unknown" });
  assert.deepEqual(bc.map((l) => l.label), ["DriveBC road conditions", "Avalanche Canada forecasts"]);
  const flat = winterLinks({ province_code: "ON", avalanche_exposure: "none", avalanche_source_url: "https://x.test" });
  assert.ok(!flat.some((l) => l.href.includes("avalanche.ca")));
});

test("summer stats hide only in winter, for partial winter routes", () => {
  const partial = { winter_route_ends: "The Red Chairs (3.4 km return).", winter_activities: ["winter_hike" as const] };
  assert.equal(hideSummerStats(partial, true), true);
  assert.equal(hideSummerStats(partial, false), false);
  assert.equal(hideSummerStats({ winter_route_ends: null, winter_activities: ["snowshoe" as const] }, true), false);
  assert.equal(hideSummerStats({ winter_route_ends: "x", winter_activities: [] }, true), false);
});

test("a park's Parks Canada conditions page fills in when the trail has no report of its own", () => {
  const jasper = winterLinks({ park_name: "Jasper National Park", province_code: "AB", avalanche_exposure: "challenging" });
  assert.equal(jasper[0].label, "Parks Canada trail conditions");
  assert.match(jasper[0].href, /jasper.*etat-sentiers-trail-conditions/);
  const own = winterLinks({
    park_name: "Jasper National Park", winter_report_url: "https://own.report", province_code: "AB", avalanche_exposure: "simple",
  });
  assert.equal(own[0].href, "https://own.report");
  assert.equal(own.filter((l) => l.href.includes("etat-sentiers")).length, 0);
  assert.equal(winterLinks({ park_name: "Kootenay National Park", province_code: "BC", avalanche_exposure: "unknown" })[0].label,
    "DriveBC road conditions");
});

test("the winter kit: always the basics, snowshoes and avalanche gear only when they apply", () => {
  const keys = (trail: Parameters<typeof winterKit>[0]) => winterKit(trail).map((k) => k.key);
  assert.deepEqual(keys({ winter_activities: ["winter_hike"], avalanche_exposure: "simple" }),
    ["traction", "poles", "layers", "hands-head", "headlamp"]);
  assert.ok(keys({ winter_activities: ["snowshoe"], avalanche_exposure: "unknown" }).includes("snowshoes"));
  assert.ok(keys({ winter_activities: [], avalanche_exposure: "challenging" }).includes("avalanche"));
  assert.ok(keys({ winter_activities: [], avalanche_exposure: "complex" }).includes("avalanche"));
  assert.ok(!keys({ winter_activities: [], avalanche_exposure: "unknown" }).includes("avalanche"));
  const avalanche = winterKit({ avalanche_exposure: "complex" }).find((k) => k.key === "avalanche")!;
  assert.match(avalanche.label, /training/);
});

test("a trail without a usable distance links the official page instead", () => {
  const elk = { distance_km: null, winter_source_url: "https://www.albertaparks.ca/parks/kananaskis/x/elk-pass-snowshoe/" };
  assert.deepEqual(distanceSourceLink(elk), { label: "Distance: see Alberta Parks", href: elk.winter_source_url });
  assert.equal(distanceSourceLink({ distance_km: null, winter_source_url: "https://parks.canada.ca/pn-np/x" })?.label, "Distance: see Parks Canada");
  assert.equal(distanceSourceLink({ distance_km: 5.8, winter_source_url: elk.winter_source_url }), null);
  assert.equal(distanceSourceLink({ distance_km: null, winter_source_url: null }), null);
  assert.equal(publisherName("not a url"), "the park");
});
