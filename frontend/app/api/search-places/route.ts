import { getCatalogOrNull } from "@/lib/catalogServer";
import type { PlacePark } from "@/lib/landingSearch";

// Built per request from the cached catalogue (lib/trailsServer.ts), so the
// build never depends on the API being up; browsers and the CDN keep it an hour.
export const dynamic = "force-dynamic";

/**
 * GET: every park with live trails, most trails first, for the landing
 * search's suggestions (lib/landingSearch.ts). Fetched once, on the first
 * focus of the search bar, so it adds nothing to the page's first load.
 */
export async function GET(): Promise<Response> {
  const catalog = await getCatalogOrNull();
  if (!catalog) return Response.json({ parks: [] }, { status: 503, headers: { "Cache-Control": "no-store" } });
  const parks: PlacePark[] = catalog.parks
    .map((park) => ({ name: park.name, province: park.provinces[0] ?? null, trails: park.trails.length }))
    .sort((a, b) => b.trails - a.trails || a.name.localeCompare(b.name));
  return Response.json(
    { parks },
    { headers: { "Cache-Control": "public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400" } },
  );
}
