import test from "node:test";
import assert from "node:assert/strict";
import { parseExploreParams, parseMapView } from "./exploreFilters.ts";
import { buildSuggestions, fold, matchRank, NEAR_ME_HREF, queryHref, TOWNS, townHref } from "./landingSearch.ts";

const params = (href: string) => new URLSearchParams(href.split("?")[1] ?? "");
const trailHref = (t: { slug?: string | null; id: string }) => `/trails/${t.slug ?? t.id}`;
const PARKS = [
  { name: "Banff National Park", province: "AB", trails: 45 },
  { name: "Waterton Lakes National Park", province: "AB", trails: 8 },
  { name: "Lake Superior Provincial Park", province: "ON", trails: 1 },
];

test("Near me comes first, alone until there's a query", () => {
  const rows = buildSuggestions({ query: "", trails: [], parks: PARKS, trailHref });
  assert.deepEqual(
    rows.map((r) => r.kind),
    ["near"],
  );
  const filters = parseExploreParams(params(NEAR_ME_HREF));
  assert.equal(filters.near, true);
  assert.equal(filters.sort, "nearest");
});

test("typing adds trails, then parks, then towns", () => {
  const rows = buildSuggestions({
    query: "lake",
    trails: [{ id: "1", slug: "lake-agnes", name: "Lake Agnes", park_name: "Banff National Park" }],
    parks: PARKS,
    trailHref,
  });
  assert.deepEqual(
    rows.map((r) => `${r.kind}:${r.label}`),
    [
      "near:Near me",
      "trail:Lake Agnes",
      "park:Lake Superior Provincial Park",
      "park:Waterton Lakes National Park",
      "town:Lake Louise",
      "town:Waskesiu Lake",
    ],
  );
  assert.equal(rows[1].href, "/trails/lake-agnes");
  assert.deepEqual(parseExploreParams(params(rows[2].href)).parks, ["Lake Superior Provincial Park"]);
  assert.equal(new Set(rows.map((r) => r.key)).size, rows.length);
});

test("matching ignores case and accents and prefers the start of a word", () => {
  assert.equal(fold("Gaspé"), "gaspe");
  assert.equal(matchRank("Gaspé", "GASP"), 0);
  assert.equal(matchRank("Rocky Harbour", "harb"), 1);
  assert.equal(matchRank("Canmore", "nmo"), 2);
  assert.equal(matchRank("Canmore", "banff"), -1);
});

test("a town opens Explore's map around it; phones get the map view", () => {
  const canmore = TOWNS.find((t) => t.name === "Canmore")!;
  const view = parseMapView(params(townHref(canmore)));
  assert.deepEqual(view, { lat: 51.0892, lng: -115.3593, zoom: 9 });
  assert.equal(params(townHref(canmore)).get("view"), null);
  assert.equal(params(townHref(canmore, true)).get("view"), "map");
});

test("Enter searches Explore for the query", () => {
  assert.equal(parseExploreParams(params(queryHref("  emerald lake "))).q, "emerald lake");
  assert.equal(queryHref(""), "/trail-list");
});
