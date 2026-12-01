import test from "node:test";
import assert from "node:assert/strict";
import { ACTIVITY_OPTIONS, activityChoice, activityLabel, activityToSave } from "./hikeActivity.ts";

test("a plain hike shows no label and is stored as null", () => {
  assert.equal(activityLabel(null), null);
  assert.equal(activityLabel(undefined), null);
  assert.equal(activityLabel("hike"), null);
  assert.equal(activityToSave("hike"), null);
  assert.equal(activityChoice(null), "hike");
});

test("winter outings are labelled and stored as chosen", () => {
  assert.equal(activityLabel("snowshoe"), "Snowshoe");
  assert.equal(activityLabel("xc_ski"), "Cross-country ski");
  assert.equal(activityToSave("winter_hike"), "winter_hike");
  assert.equal(activityChoice("xc_ski"), "xc_ski");
});

test("the options match the API's four values, hike first", () => {
  assert.deepEqual(ACTIVITY_OPTIONS.map((o) => o.value), ["hike", "winter_hike", "snowshoe", "xc_ski"]);
});
