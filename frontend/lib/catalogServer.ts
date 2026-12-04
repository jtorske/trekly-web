/**
 * The catalogue for server-rendered pages, fetched once per request and
 * shared by a page and its metadata (React cache). The fetch itself is
 * cached by Next for a few minutes (lib/trailsServer.ts).
 */
import { cache } from "react";
import { buildCatalog, type Catalog } from "./hubs";
import { catalogTrails, sitemapTrails, TrailApiUnavailable } from "./trailsServer";

/** The catalogue; throws TrailApiUnavailable when the API is down. */
export const getCatalog = cache(async (): Promise<Catalog> => buildCatalog(await catalogTrails()));

/** The catalogue, or null when the API is down (for pages that work without it). */
export const getCatalogOrNull = cache(async (): Promise<Catalog | null> => {
  try {
    return await getCatalog();
  } catch (error) {
    if (error instanceof TrailApiUnavailable) return null;
    throw error;
  }
});

/** Each live trail's last change (slug -> ISO time), for lastmod; empty when the API is down. */
export const getTrailStamps = cache(async (): Promise<Map<string, string | null>> => {
  try {
    return new Map((await sitemapTrails()).map((entry) => [entry.slug, entry.updated_at]));
  } catch {
    return new Map();
  }
});
