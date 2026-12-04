/**
 * Explore's Summer / Winter mode. The season itself comes from the API
 * (GET /api/season, backend app/season.py), the only place the dates and the
 * snow rule live; this file only decides between that and the person's own
 * choice, and remembers the choice.
 */
import type { SeasonMode, WinterActivity } from "./trailsApi.ts";

export interface SeasonInfo {
  season: SeasonMode;
  by_date: SeasonMode;
  adjusted_by_snow: boolean;
  next_change: string;
  today: string;
}

/** Signed-out visitors' choice, per browser (signed-in people keep theirs in preferences). */
export const SEASON_MODE_STORAGE_KEY = "trekly.season-mode";

/** The mode to show: their own choice if they made one, else the current season. */
export function resolveSeasonMode(saved: SeasonMode | null | undefined, season: SeasonMode | null): SeasonMode | null {
  return saved ?? season;
}

/**
 * What to store when they pick `chosen`: picking the current season stores
 * nothing (null), so the toggle follows the season again when it changes.
 */
export function choiceToStore(chosen: SeasonMode, season: SeasonMode | null): SeasonMode | null {
  return season !== null && chosen === season ? null : chosen;
}

export function parseStoredMode(value: string | null | undefined): SeasonMode | null {
  return value === "summer" || value === "winter" ? value : null;
}

/** Explore's query string without the one-time ?season= link ("" or "?…"). */
export function withoutSeasonLink(search: string): string {
  const params = new URLSearchParams(search);
  params.delete("season");
  const rest = params.toString();
  return rest ? `?${rest}` : "";
}

export function readStoredMode(storage: Pick<Storage, "getItem"> | undefined): SeasonMode | null {
  try {
    return parseStoredMode(storage?.getItem(SEASON_MODE_STORAGE_KEY));
  } catch {
    return null; // private mode, blocked storage
  }
}

export function writeStoredMode(storage: Pick<Storage, "setItem" | "removeItem"> | undefined, mode: SeasonMode | null) {
  try {
    if (mode) storage?.setItem(SEASON_MODE_STORAGE_KEY, mode);
    else storage?.removeItem(SEASON_MODE_STORAGE_KEY);
  } catch {
    // Storage can be unavailable; the toggle still works for this visit.
  }
}

/**
 * Explore's mode is a filter: winter lists the trails the parks list for
 * winter, summer everything but winter-only roads and ski tracks. The rest
 * can be shown after them, marked with `offSeasonLabel`.
 */
export function suitsSeason(
  trail: { winter_activities?: WinterActivity[]; winter_only?: boolean },
  mode: SeasonMode,
): boolean {
  return mode === "winter" ? (trail.winter_activities ?? []).length > 0 : !trail.winter_only;
}

/** The trails that suit the mode, then the rest, each in their own order. */
export function splitBySeason<T extends { winter_activities?: WinterActivity[]; winter_only?: boolean }>(
  trails: T[],
  mode: SeasonMode | null,
): { suited: T[]; others: T[] } {
  if (!mode) return { suited: trails, others: [] };
  const suited: T[] = [];
  const others: T[] = [];
  for (const trail of trails) (suitsSeason(trail, mode) ? suited : others).push(trail);
  return { suited, others };
}

/** The label on a card that doesn't suit the mode. */
export function offSeasonLabel(mode: SeasonMode): string {
  return mode === "winter" ? "Not recommended in winter" : "Winter only";
}

/** "3 more trails aren't recommended in winter." / "3 winter-only trails" (the summer link names them). */
export function othersSummary(count: number, mode: SeasonMode): string {
  const trails = count === 1 ? "trail" : "trails";
  if (mode === "winter") return `${count} more ${trails} ${count === 1 ? "isn't" : "aren't"} recommended in winter.`;
  return `${count} winter-only ${trails}`;
}
