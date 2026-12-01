import test from "node:test";
import assert from "node:assert/strict";
import { clockLabel, forecastCovers, nextStep, plural, profilePath, shareUrl, weeks, zoneLabel, type PlanStep } from "./guidePlans.ts";

const step = (week: number, day: string, status: PlanStep["status"] = "upcoming"): PlanStep => ({
  id: `${week}-${day}-${status}`, week_index: week, planned_date: day, status, kind: "build",
  target_km: null, target_gain_m: null, notes: null, trail: {} as never,
});

test("clock labels", () => {
  assert.equal(clockLabel("07:30:00"), "7:30 am");
  assert.equal(clockLabel("12:05:00"), "12:05 pm");
  assert.equal(clockLabel("00:15:00"), "12:15 am");
  assert.equal(clockLabel(null), null);
});

test("weeks group steps, swapped ones after their replacement", () => {
  const grouped = weeks([step(2, "2027-07-10"), step(1, "2027-07-03", "swapped"), step(1, "2027-07-03")]);
  assert.deepEqual(grouped.map((g) => g.week), [1, 2]);
  assert.deepEqual(grouped[0].steps.map((s) => s.status), ["upcoming", "swapped"]);
});

test("next step is the earliest upcoming one", () => {
  assert.equal(nextStep([step(1, "2027-07-03", "done"), step(3, "2027-07-17"), step(2, "2027-07-10")])?.planned_date, "2027-07-10");
  assert.equal(nextStep([step(1, "2027-07-03", "done")]), null);
});

test("share url and profile path", () => {
  assert.equal(shareUrl("https://trekly-web.vercel.app/", "a b"), "https://trekly-web.vercel.app/share/trip/a%20b");
  assert.equal(profilePath([[0, 100]], 100, 50), "");
  assert.equal(profilePath([[0, 100], [2, 200]], 100, 50), "M0.0 50.0 L100.0 0.0");
});

test("the forecast is shown only when it covers the trip day", () => {
  assert.equal(forecastCovers("2026-12-01", "2026-12-01"), true);
  assert.equal(forecastCovers("2026-12-05", "2026-12-01"), true);
  assert.equal(forecastCovers("2026-12-06", "2026-12-01"), false);
  assert.equal(forecastCovers("2027-07-10", "2026-12-01"), false);
  assert.equal(forecastCovers("2026-11-30", "2026-12-01"), false);
});

test("time zones are named, not shown as a city", () => {
  assert.equal(zoneLabel("America/Edmonton", "2027-07-10"), "Mountain Daylight Time");
  assert.equal(zoneLabel("America/Vancouver", "2027-01-16"), "Pacific Standard Time");
  assert.equal(zoneLabel("Not/AZone", "2027-01-16"), "Not/AZone");
});

test("plural", () => {
  assert.equal(plural(1, "week"), "1 week");
  assert.equal(plural(3, "week"), "3 weeks");
});
