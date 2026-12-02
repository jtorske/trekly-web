import { distanceValue, elevationValue, type UnitSystem } from "./units.ts";

/**
 * The elevation chart on trail pages (components/route/TrailRoute.tsx):
 * distance along the route against elevation, from the profile the API
 * stores as [[km, m], ...] (one way for an out-and-back). Pure, so the
 * scales, ticks and hover lookup are unit-tested (routeProfile.test.ts).
 */

export interface ProfilePoint {
  /** Along the route, in the reader's units (km or mi). */
  x: number;
  /** In the reader's units (m or ft). */
  y: number;
  /** The stored values, for labels formatted by lib/units. */
  km: number;
  m: number;
}

export interface ProfileChart {
  points: ProfilePoint[];
  xMax: number;
  yMin: number;
  yMax: number;
  xTicks: number[];
  yTicks: number[];
  /** Index of the highest point (first one, if it's a plateau). */
  highIndex: number;
}

/** 1, 2, 2.5 or 5 times a power of ten: tick steps a reader can add up. */
export function niceStep(span: number, targetTicks: number): number {
  if (!(span > 0)) return 1;
  const raw = span / Math.max(1, targetTicks);
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  const nice = unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 2.5 ? 2.5 : unit <= 5 ? 5 : 10;
  return nice * power;
}

/** Ticks from `from` to `to` (inclusive where they land) at a nice step. */
export function ticks(from: number, to: number, targetTicks: number): number[] {
  const step = niceStep(to - from, targetTicks);
  const out: number[] = [];
  const first = Math.ceil(from / step - 1e-9) * step;
  for (let v = first; v <= to + step * 1e-6; v += step) out.push(Number(v.toFixed(6)));
  return out;
}

export function buildProfileChart(profile: [number, number][], units: UnitSystem): ProfileChart | null {
  const points = profile
    .filter(([km, m]) => Number.isFinite(km) && Number.isFinite(m))
    .map(([km, m]) => ({ km, m, x: distanceValue(km, units), y: elevationValue(m, units) }));
  if (points.length < 2) return null;
  const xMax = points[points.length - 1].x;
  let lo = Infinity;
  let hi = -Infinity;
  let highIndex = 0;
  points.forEach((p, i) => {
    lo = Math.min(lo, p.y);
    if (p.y > hi) {
      hi = p.y;
      highIndex = i;
    }
  });
  // Pad the elevation range so a flat walk doesn't look like a cliff, and
  // start the axis on a tick below the lowest point.
  const minSpan = units === "metric" ? 100 : 330;
  if (hi - lo < minSpan) {
    const mid = (lo + hi) / 2;
    lo = mid - minSpan / 2;
    hi = mid + minSpan / 2;
  }
  const span = hi - lo;
  const yStep = niceStep(span, 4);
  const yMin = Math.floor((lo - span * 0.08) / yStep) * yStep;
  const yMax = Math.ceil((hi + span * 0.12) / yStep) * yStep;
  return {
    points,
    xMax,
    yMin,
    yMax,
    xTicks: ticks(0, xMax, 5),
    yTicks: ticks(yMin, yMax, 4),
    highIndex,
  };
}

/** The point nearest a distance along the route (for the hover crosshair). */
export function nearestIndex(points: ProfilePoint[], x: number): number {
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].x < x) lo = mid;
    else hi = mid;
  }
  return Math.abs(points[lo].x - x) <= Math.abs(points[hi].x - x) ? lo : hi;
}

/** About `count` evenly spaced rows for the chart's table view (ends included). */
export function tableRows(points: ProfilePoint[], count: number): ProfilePoint[] {
  if (points.length <= count) return points;
  const out: ProfilePoint[] = [];
  for (let i = 0; i < count; i++) out.push(points[Math.round((i * (points.length - 1)) / (count - 1))]);
  return out;
}
