import test from "node:test";
import assert from "node:assert/strict";
import {
  SEASON_MODE_STORAGE_KEY,
  choiceToStore,
  parseStoredMode,
  offSeasonLabel,
  othersSummary,
  readStoredMode,
  resolveSeasonMode,
  splitBySeason,
  suitsSeason,
  withoutSeasonLink,
  writeStoredMode,
} from "./seasonMode.ts";

test("defaults to the current season until they choose", () => {
  assert.equal(resolveSeasonMode(null, "winter"), "winter");
  assert.equal(resolveSeasonMode(undefined, "summer"), "summer");
  assert.equal(resolveSeasonMode(null, null), null);
});

test("their own choice wins over the season", () => {
  assert.equal(resolveSeasonMode("summer", "winter"), "summer");
});

test("choosing the current season stores nothing, so it follows the season later", () => {
  assert.equal(choiceToStore("winter", "winter"), null);
  assert.equal(choiceToStore("summer", "winter"), "summer");
  assert.equal(choiceToStore("winter", null), "winter");
});

test("only summer and winter are read back", () => {
  assert.equal(parseStoredMode("winter"), "winter");
  assert.equal(parseStoredMode("fall"), null);
  assert.equal(parseStoredMode(null), null);
});

test("storage round trip, and blocked storage doesn't throw", () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
  writeStoredMode(storage, "summer");
  assert.equal(data.get(SEASON_MODE_STORAGE_KEY), "summer");
  assert.equal(readStoredMode(storage), "summer");
  writeStoredMode(storage, null);
  assert.equal(readStoredMode(storage), null);
  const blocked = {
    getItem: () => { throw new Error("blocked"); },
    setItem: () => { throw new Error("blocked"); },
    removeItem: () => { throw new Error("blocked"); },
  };
  assert.equal(readStoredMode(blocked), null);
  assert.doesNotThrow(() => writeStoredMode(blocked, "winter"));
});

test("the one-time ?season= link leaves the URL and keeps the other filters", () => {
  assert.equal(withoutSeasonLink("?season=winter"), "");
  assert.equal(withoutSeasonLink("?q=lake&season=winter&sort=near"), "?q=lake&sort=near");
  assert.equal(withoutSeasonLink(""), "");
  assert.equal(parseStoredMode("winter"), "winter");
  assert.equal(parseStoredMode("spring"), null);
});

const winterTrail = { id: "w", winter_activities: ["snowshoe" as const], winter_only: false };
const winterOnly = { id: "o", winter_activities: ["xc_ski" as const], winter_only: true };
const summerTrail = { id: "s", winter_activities: [], winter_only: false };

test("winter mode keeps the winter-listed trails, summer leaves out winter-only ones", () => {
  assert.equal(suitsSeason(winterTrail, "winter"), true);
  assert.equal(suitsSeason(winterOnly, "winter"), true);
  assert.equal(suitsSeason(summerTrail, "winter"), false);
  assert.equal(suitsSeason({}, "winter"), false);
  assert.equal(suitsSeason(winterTrail, "summer"), true);
  assert.equal(suitsSeason(summerTrail, "summer"), true);
  assert.equal(suitsSeason(winterOnly, "summer"), false);
});

test("the trails that don't suit the mode go after the rest, in their own order", () => {
  const trails = [summerTrail, winterTrail, winterOnly];
  assert.deepEqual(splitBySeason(trails, "winter"), { suited: [winterTrail, winterOnly], others: [summerTrail] });
  assert.deepEqual(splitBySeason(trails, "summer"), { suited: [summerTrail, winterTrail], others: [winterOnly] });
  assert.deepEqual(splitBySeason(trails, null), { suited: trails, others: [] });
});

test("labels and the show-more line", () => {
  assert.equal(offSeasonLabel("winter"), "Not recommended in winter");
  assert.equal(offSeasonLabel("summer"), "Winter only");
  assert.equal(othersSummary(121, "winter"), "121 more trails aren't recommended in winter.");
  assert.equal(othersSummary(1, "winter"), "1 more trail isn't recommended in winter.");
  assert.equal(othersSummary(9, "summer"), "9 winter-only trails");
});
