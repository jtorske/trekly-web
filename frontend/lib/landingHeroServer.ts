/**
 * The landing hero's photo sets for server rendering (GET /api/landing-hero).
 * Cached for a minute and tagged, so a change on /admin/landing-hero shows
 * on the next visit (app/api/landing-hero/revalidate) or within the minute.
 */
import type { ApiHeroSets } from "./landingPhotos";

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";
export const HERO_CACHE_TAG = "landing-hero";
const REVALIDATE_SECONDS = 60;
// The landing page never waits long on this: past it, the built-in pool shows.
const TIMEOUT_MS = 1500;

/** Both seasons' sets, or null when the API can't say (the page then uses the built-in photos). */
export async function getHeroSets(): Promise<ApiHeroSets | null> {
  try {
    const response = await fetch(`${API_BASE}/api/landing-hero`, {
      next: { revalidate: REVALIDATE_SECONDS, tags: [HERO_CACHE_TAG] },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as ApiHeroSets;
    return body?.winter && body?.summer ? body : null;
  } catch {
    return null;
  }
}
