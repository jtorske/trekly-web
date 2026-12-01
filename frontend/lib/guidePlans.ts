/**
 * Trekly Guide plans in the browser: types and pure helpers (tested), with the
 * API calls in guidePlansApi.ts. Backend: app/routers/guide_plans.py.
 */
import type { TrailListItem } from "./trailsApi.ts";

export type StepStatus = "upcoming" | "done" | "skipped" | "swapped";
export type StepKind = "build" | "recovery" | "easy" | "back_to_back" | "overnight" | "goal";

export interface PlanStep {
  id: string | null;
  week_index: number;
  planned_date: string;
  status: StepStatus;
  kind: StepKind;
  target_km: number | null;
  target_gain_m: number | null;
  notes: string | null;
  trail: TrailListItem;
}

export interface ReadinessBrief {
  verdict: "ready" | "stretch" | "not_yet";
  label: string;
  reasons: string[];
}

export interface GoalPreview {
  goal: TrailListItem;
  target_date: string;
  feasible: boolean;
  weeks_needed: number;
  earliest_date: string;
  notes: string[];
  easier_goal: { trail: TrailListItem; reason: string } | null;
  steps: PlanStep[];
  readiness_now: ReadinessBrief;
}

export interface TripDetails {
  trailhead: [number, number, number | null] | null;
  trailhead_source: "route" | "trail" | "none";
  profile: [number, number][];
  time_zone: string;
  sunrise: string | null;
  sunset: string | null;
  moving_label: string | null;
  total_label: string | null;
  suggested_start: string | null;
  expected_finish: string | null;
  latest_start: string | null;
  turnaround_by: string | null;
  turnaround_kind: "turnaround" | "halfway" | null;
  daylight_warning: string | null;
  season: string;
  conditions: string[];
  links: { label: string; url: string }[];
  gear: { key: string; label: string; have: boolean }[];
  permits: string[];
  alert_watchable: boolean;
  notes: string[];
  start_time: string | null;
  return_time: string | null;
  party: string | null;
  share: { state: "none" | "active" | "revoked" | "expired"; expires_at: string | null };
}

export interface GuidePlan {
  id: string;
  type: "goal" | "trip";
  status: "active" | "completed" | "abandoned";
  goal: TrailListItem;
  target_date: string;
  hikes_per_week: number;
  created_at: string;
  completed_at: string | null;
  steps: PlanStep[];
  progress: number | null;
  readiness: ReadinessBrief | null;
  feasible: boolean | null;
  earliest_date: string | null;
  notes: string[];
  weeks: number | null;
  offer_share_post: boolean;
  share_post_text: string | null;
  trip: TripDetails | null;
}

export interface PlanSummary {
  id: string;
  type: "goal" | "trip";
  status: string;
  goal: TrailListItem;
  target_date: string;
  next_step: PlanStep | null;
}

export interface SharedTrip {
  trail: string;
  region: string;
  park: string | null;
  trailhead: [number, number] | null;
  date: string;
  start_time: string | null;
  return_time: string | null;
  sunset: string | null;
  time_zone: string;
  party: string | null;
  advice: string;
}

export const KIND_LABELS: Record<StepKind, string> = {
  build: "Build",
  recovery: "Recovery week",
  easy: "Easy midweek",
  back_to_back: "Back-to-back",
  overnight: "Overnight",
  goal: "Goal",
};

export const STATUS_LABELS: Record<StepStatus, string> = {
  upcoming: "Upcoming",
  done: "Done",
  skipped: "Skipped",
  swapped: "Swapped",
};

/** "07:30:00" -> "7:30 am". */
export function clockLabel(value: string | null | undefined): string | null {
  if (!value) return null;
  const [h, m] = value.split(":").map(Number);
  const suffix = h < 12 ? "am" : "pm";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, "0")} ${suffix}`;
}

/** "2027-07-10" -> "Sat, Jul 10". */
export function dayLabel(iso: string, withYear = false): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-CA", {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(withYear ? { year: "numeric" } : {}),
  });
}

/** Steps grouped by week for the timeline, swapped-out steps after their replacements. */
export function weeks(steps: PlanStep[]): { week: number; steps: PlanStep[] }[] {
  const groups = new Map<number, PlanStep[]>();
  for (const step of steps) {
    const list = groups.get(step.week_index) ?? [];
    list.push(step);
    groups.set(step.week_index, list);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .map(([week, list]) => ({
      week,
      steps: [...list].sort(
        (a, b) => a.planned_date.localeCompare(b.planned_date) || Number(a.status === "swapped") - Number(b.status === "swapped"),
      ),
    }));
}

/** The first upcoming step: what's next. */
export function nextStep(steps: PlanStep[]): PlanStep | null {
  return steps.filter((s) => s.status === "upcoming").sort((a, b) => a.planned_date.localeCompare(b.planned_date))[0] ?? null;
}

/** The public link someone can open without an account. */
export function shareUrl(origin: string, token: string): string {
  return `${origin.replace(/\/$/, "")}/share/trip/${encodeURIComponent(token)}`;
}

/** A small SVG path for an elevation profile [[km, m], ...] in a width x height box. */
export function profilePath(profile: [number, number][], width: number, height: number): string {
  if (profile.length < 2) return "";
  const maxKm = profile[profile.length - 1][0] || 1;
  const heights = profile.map(([, m]) => m);
  const low = Math.min(...heights);
  const span = Math.max(1, Math.max(...heights) - low);
  return profile
    .map(([km, m], i) => {
      const x = (km / maxKm) * width;
      const y = height - ((m - low) / span) * height;
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");
}

/** Days the trail forecast covers (WeatherSection: "next 5 days"). */
export const FORECAST_DAYS = 5;

/** True when the trip is within the forecast: today up to FORECAST_DAYS - 1 days ahead. */
export function forecastCovers(tripIso: string, todayIso: string): boolean {
  const days = (Date.parse(`${tripIso}T00:00:00Z`) - Date.parse(`${todayIso}T00:00:00Z`)) / 86_400_000;
  return days >= 0 && days < FORECAST_DAYS;
}

/** "America/Edmonton" on 2027-07-10 -> "Mountain Daylight Time" (the zone, not a city). */
export function zoneLabel(timeZone: string, iso: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone, timeZoneName: "long" }).formatToParts(new Date(`${iso}T12:00:00Z`));
    return parts.find((p) => p.type === "timeZoneName")?.value ?? timeZone;
  } catch {
    return timeZone;
  }
}

/** "1 week", "3 weeks". */
export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}
