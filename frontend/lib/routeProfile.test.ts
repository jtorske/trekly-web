import test from "node:test";
import assert from "node:assert/strict";
import { buildProfileChart, nearestIndex, niceStep, tableRows, ticks } from "./routeProfile.ts";

const PROFILE: [number, number][] = [
  [0, 1735],
  [1, 1800],
  [2, 1950],
  [3, 2118],
  [3.4, 2110],
];

test("nice steps are 1, 2, 2.5 or 5 times a power of ten", () => {
  assert.equal(niceStep(3.4, 5), 1);
  assert.equal(niceStep(400, 4), 100);
  assert.equal(niceStep(12, 5), 2.5);
  assert.equal(niceStep(0, 5), 1);
});

test("ticks start at zero and never pass the end", () => {
  assert.deepEqual(ticks(0, 3.4, 5), [0, 1, 2, 3]);
  assert.deepEqual(ticks(1700, 2200, 4), [1800, 2000, 2200]);
});

test("metric chart keeps km and m, marks the high point and pads the range", () => {
  const chart = buildProfileChart(PROFILE, "metric")!;
  assert.equal(chart.xMax, 3.4);
  assert.equal(chart.highIndex, 3);
  assert.ok(chart.yMin < 1735 && chart.yMax > 2118);
  assert.ok(chart.yTicks.every((t) => t >= chart.yMin && t <= chart.yMax));
  assert.equal(chart.points[3].m, 2118);
});

test("imperial chart converts both axes but keeps the stored values for labels", () => {
  const chart = buildProfileChart(PROFILE, "imperial")!;
  assert.ok(Math.abs(chart.xMax - 2.1127) < 0.001);
  assert.ok(Math.abs(chart.points[3].y - 6948.8) < 0.2);
  assert.equal(chart.points[3].km, 3);
  assert.equal(chart.points[3].m, 2118);
});

test("a flat walk gets at least 100 m of vertical range", () => {
  const chart = buildProfileChart([[0, 1730], [2, 1732], [4.6, 1731]], "metric")!;
  assert.ok(chart.yMax - chart.yMin >= 100);
});

test("too few points means no chart", () => {
  assert.equal(buildProfileChart([[0, 1000]], "metric"), null);
  assert.equal(buildProfileChart([], "metric"), null);
});

test("hover finds the nearest point, including the ends", () => {
  const points = buildProfileChart(PROFILE, "metric")!.points;
  assert.equal(nearestIndex(points, -1), 0);
  assert.equal(nearestIndex(points, 1.4), 1);
  assert.equal(nearestIndex(points, 1.6), 2);
  assert.equal(nearestIndex(points, 99), 4);
});

test("the table view keeps both ends", () => {
  const points = buildProfileChart(PROFILE, "metric")!.points;
  const rows = tableRows(points, 3);
  assert.deepEqual(rows.map((r) => r.km), [0, 2, 3.4]);
  assert.equal(tableRows(points, 10).length, 5);
});
