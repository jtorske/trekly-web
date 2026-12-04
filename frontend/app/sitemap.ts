import type { MetadataRoute } from "next";
import { getCatalogOrNull, getTrailStamps } from "@/lib/catalogServer";
import { isIndexableHub, lastModified } from "@/lib/hubs";
import { profileHasContent } from "@/lib/publicProfile";
import type { PublicProfile } from "@/lib/profilesApi";
import { absoluteUrl, trailHref } from "@/lib/site";
import { sitemapProfiles } from "@/lib/trailsServer";

// Rebuilt at most hourly, so new trails and newly opted-in profiles appear without a deploy.
export const revalidate = 3600;

// When the legal pages' text last changed (their "Last updated" dates).
const LEGAL_UPDATED = { privacy: "2026-12-01", terms: "2026-12-01", guidelines: "2026-11-19" };

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

function date(value: string | null | undefined): Date | undefined {
  return value ? new Date(value) : undefined;
}

/** When the newest announcement went out: /whats-new's last change. */
async function newestAnnouncement(): Promise<Date | undefined> {
  try {
    const response = await fetch(`${API_BASE}/api/announcements`, { next: { revalidate: 3600 }, signal: AbortSignal.timeout(4000) });
    if (!response.ok) return undefined;
    const items = (await response.json()) as { published_at?: string | null }[];
    const newest = items.map((a) => a.published_at ?? "").sort().at(-1);
    return newest ? new Date(newest) : undefined;
  } catch {
    return undefined;
  }
}

/** The anonymous visitor's view of a profile; null on any failure (then it's left out). */
async function visitorProfile(username: string): Promise<PublicProfile | null> {
  try {
    const response = await fetch(`${API_BASE}/api/profiles/${encodeURIComponent(username)}`, {
      next: { revalidate: 3600 },
      signal: AbortSignal.timeout(4000),
    });
    return response.ok ? ((await response.json()) as PublicProfile) : null;
  } catch {
    return null;
  }
}

/**
 * Only pages that are indexable, answer 200 and are their own canonical URL,
 * each with the date it last really changed (never "now").
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // A failed API call leaves those entries out rather than failing the whole sitemap.
  const [catalog, stamps, profiles, announced] = await Promise.all([
    getCatalogOrNull(),
    getTrailStamps(),
    sitemapProfiles().catch(() => []),
    newestAnnouncement(),
  ]);
  const trails = catalog?.trails ?? [];
  const newestTrail = lastModified(trails, stamps);

  // Opted-in profiles with something on them: the same rule as the page's robots tag.
  const shown = await Promise.all(profiles.map(async (p) => ({ entry: p, profile: await visitorProfile(p.username) })));
  const profileEntries = shown.filter(({ profile }) => profile && profileHasContent(profile)).map(({ entry }) => entry);

  return [
    { url: absoluteUrl("/"), lastModified: newestTrail, changeFrequency: "weekly", priority: 1 },
    { url: absoluteUrl("/trail-list"), lastModified: newestTrail, changeFrequency: "weekly", priority: 0.9 },
    ...(catalog ? [{ url: absoluteUrl("/parks"), lastModified: newestTrail, changeFrequency: "weekly" as const, priority: 0.8 }] : []),
    ...(catalog?.provinces ?? [])
      .filter((p) => isIndexableHub(p.trails.length))
      .map((p) => ({ url: absoluteUrl(p.href), lastModified: lastModified(p.trails, stamps), changeFrequency: "weekly" as const, priority: 0.8 })),
    ...(catalog?.parks ?? [])
      .filter((p) => isIndexableHub(p.trails.length))
      .map((p) => ({ url: absoluteUrl(p.href), lastModified: lastModified(p.trails, stamps), changeFrequency: "weekly" as const, priority: 0.8 })),
    ...(catalog?.collections ?? []).map((c) => ({
      url: absoluteUrl(c.href),
      lastModified: lastModified(c.trails, stamps),
      changeFrequency: "weekly" as const,
      priority: 0.7,
    })),
    ...trails.map((trail) => ({
      url: absoluteUrl(trailHref(trail)),
      lastModified: date(stamps.get(trail.slug)),
      changeFrequency: "monthly" as const,
      priority: 0.8,
    })),
    // Only profiles whose owner turned on "Let search engines show my profile".
    ...profileEntries.map((profile) => ({
      url: absoluteUrl(`/u/${encodeURIComponent(profile.username)}`),
      lastModified: date(profile.updated_at),
      changeFrequency: "weekly" as const,
      priority: 0.4,
    })),
    { url: absoluteUrl("/whats-new"), lastModified: announced, changeFrequency: "monthly", priority: 0.3 },
    { url: absoluteUrl("/privacy"), lastModified: new Date(LEGAL_UPDATED.privacy), changeFrequency: "yearly", priority: 0.2 },
    { url: absoluteUrl("/terms"), lastModified: new Date(LEGAL_UPDATED.terms), changeFrequency: "yearly", priority: 0.2 },
    { url: absoluteUrl("/guidelines"), lastModified: new Date(LEGAL_UPDATED.guidelines), changeFrequency: "yearly", priority: 0.2 },
  ];
}
