/**
 * Trail data for server rendering (trail pages, Explore's first results,
 * the sitemap and the old-URL redirect). Cached by Next for a few minutes,
 * so crawlers and visitors don't each hit the API; a photo approved on
 * /admin/photos shows within that window.
 */
import type { SeasonInfo } from "./seasonMode";
import type { SeasonMode, TrailDetail, TrailListItem, TrailSearchRequest, TrailSearchResult } from "./trailsApi";

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";
const REVALIDATE_SECONDS = 300;
// Render's free tier can take a while to wake; past this the page says it couldn't load.
const TIMEOUT_MS = 8000;

export class TrailApiUnavailable extends Error {}

async function getJson<T>(path: string, init: RequestInit = {}, timeoutMs = TIMEOUT_MS): Promise<T | null> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      next: { revalidate: REVALIDATE_SECONDS },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new TrailApiUnavailable(path);
  }
  if (response.status === 404 || response.status === 422) return null;
  if (!response.ok) throw new TrailApiUnavailable(`${path}: ${response.status}`);
  return (await response.json()) as T;
}

/** The trail at /trails/{slug}; null when there's none. Throws TrailApiUnavailable when the API is down. */
export function getTrailBySlug(slug: string): Promise<TrailDetail | null> {
  return getJson<TrailDetail>(`/api/trails/by-slug/${encodeURIComponent(slug)}`);
}

/** For the old /trails?id=… links. */
export function getTrailById(id: string): Promise<TrailDetail | null> {
  return getJson<TrailDetail>(`/api/trails/${encodeURIComponent(id)}`);
}

/** Explore's search, server side; null on any failure (the browser then fetches it). */
export async function searchExploreOnServer(request: TrailSearchRequest): Promise<TrailSearchResult | null> {
  try {
    return await getJson<TrailSearchResult>("/api/trails/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
  } catch {
    return null;
  }
}

/**
 * The current season (GET /api/season, backend app/season.py); null when the
 * API can't say. The root layout passes a short timeout: every page waits
 * for it, and a sleeping API shouldn't hold them all up.
 */
export async function getSeasonOnServer(timeoutMs = TIMEOUT_MS): Promise<SeasonMode | null> {
  try {
    return (await getJson<SeasonInfo>("/api/season", {}, timeoutMs))?.season ?? null;
  } catch {
    return null;
  }
}

export interface SitemapTrail {
  slug: string;
  updated_at: string | null;
}

export interface SitemapProfile {
  username: string;
  updated_at: string | null;
}

export async function sitemapTrails(): Promise<SitemapTrail[]> {
  return (await getJson<SitemapTrail[]>("/api/trails/sitemap")) ?? [];
}

export async function sitemapProfiles(): Promise<SitemapProfile[]> {
  return (await getJson<SitemapProfile[]>("/api/sitemap/profiles")) ?? [];
}

/**
 * The whole live catalogue, most popular first, for the park, province and
 * collection pages and the trail pages' nearby trails. Throws
 * TrailApiUnavailable when the API is down.
 */
export async function catalogTrails(): Promise<TrailListItem[]> {
  return (await getJson<TrailListItem[]>("/api/trails?limit=10000")) ?? [];
}

/**
 * The landing page's row: trails most logged or saved this week in `season`,
 * topped up with the most popular (GET /api/activity/trending). Throws
 * TrailApiUnavailable when the API is down.
 */
export async function trendingTrails(season: SeasonMode, limit = 6): Promise<TrailListItem[]> {
  const data = await getJson<{ trails: { trail: TrailListItem }[] }>(
    `/api/activity/trending?limit=${limit}&season=${season}`,
  );
  return data?.trails.map((t) => t.trail) ?? [];
}
