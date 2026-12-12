import { test } from "node:test";
import assert from "node:assert/strict";
import { legendItems, networkBounds, networkGeoJSON } from "./skiNetwork.ts";
import type { TrailNetwork } from "./trailsApi.ts";

const network: TrailNetwork = {
  label: "Ski trail network",
  trails: [
    { name: "Olympic", difficulty: "easy", lit: true, major: true, line: [[51.09, -115.385], [51.1, -115.39]] },
    { name: null, difficulty: "difficult", lit: false, major: false, line: [[51.1, -115.39], [51.11, -115.395]] },
    { name: "Stub", difficulty: "intermediate", lit: false, major: false, line: [[51.1, -115.39]] },
  ],
  lodge: { name: "Day Lodge", at: [51.0902, -115.3854] },
  length_km: 65,
  note: "",
  report_url: null,
  report_label: null,
};

test("the network becomes GeoJSON in lng/lat, dropping one-point lines", () => {
  const geo = networkGeoJSON(network);
  assert.equal(geo.features.length, 2);
  assert.deepEqual(geo.features[0].geometry.coordinates, [[-115.385, 51.09], [-115.39, 51.1]]);
  assert.deepEqual(geo.features[0].properties, { name: "Olympic", difficulty: "easy", lit: true, major: true });
});

test("the legend lists the difficulties in order, then lit trails", () => {
  assert.deepEqual(
    legendItems(network.trails).map((i) => i.label),
    ["Easy", "Intermediate", "Difficult", "Lit at night"],
  );
});

test("bounds cover every trail and the lodge", () => {
  assert.deepEqual(networkBounds(network), [[-115.395, 51.09], [-115.385, 51.11]]);
});
