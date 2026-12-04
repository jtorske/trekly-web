/**
 * Where Trekly lives, for canonical URLs, the sitemap and social cards, and
 * whether this deployment may be indexed at all.
 *
 * Only the production deployment is indexable: Vercel previews (and local
 * builds) answer robots.txt with "Disallow: /", send X-Robots-Tag: noindex
 * and mark every page noindex, so a preview URL never shows up in search.
 */

/** Trekly's home. trekly-web.vercel.app and www.trekly.ca 308-redirect here (Vercel domain settings). */
const PRODUCTION_SITE_URL = "https://trekly.ca";

function originOf(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value.startsWith("http") ? value : `https://${value}`).origin;
  } catch {
    return null;
  }
}

/**
 * The public site's origin, no trailing slash: https://trekly.ca unless
 * NEXT_PUBLIC_SITE_URL says otherwise. Previews and local builds use it too,
 * so their canonical URLs and cards point at the real site.
 */
export const SITE_URL = originOf(process.env.NEXT_PUBLIC_SITE_URL) ?? PRODUCTION_SITE_URL;

export const SITE_NAME = "Trekly";

/** The brand-first title the landing page uses (and any page without its own title). */
export const SITE_TITLE = "Trekly: Canadian Hiking Trails, Maps & Trip Plans";

/** Another name people search for, for the Organization/WebSite structured data. */
export const SITE_ALTERNATE_NAME = "Trekly Hiking";

/**
 * Trekly's official profiles elsewhere (Instagram, etc.), as full URLs. They
 * become the Organization's sameAs, which helps search engines tie them to
 * the site. Add them here as they go live.
 */
export const OFFICIAL_PROFILES: string[] = ["https://github.com/jtorske/trekly-web"];

/**
 * Pages that are never indexed: signed-in, personal, auth and share pages.
 * next.config.ts sends X-Robots-Tag: noindex on each (and everything below it).
 */
export const NOINDEX_PATHS = [
  "/activity",
  "/admin",
  "/alerts",
  "/auth",
  "/forgot-password",
  "/gear",
  "/guide/plans",
  "/journal",
  "/login",
  "/notifications",
  "/plans",
  "/profile",
  "/reset-password",
  "/saved-trails",
  "/settings",
  "/share",
  "/signup",
  "/welcome",
];

/** True only on Vercel's production deployment. */
export function isIndexable(env: Record<string, string | undefined> = process.env): boolean {
  return env.VERCEL_ENV === "production";
}

/**
 * The origin for links people copy and send (trip-plan share links): the
 * public site in production, wherever the page is open elsewhere, so a link
 * made on a preview or local build points at the data it was made with.
 * NEXT_PUBLIC_VERCEL_ENV is inlined by next.config.ts.
 */
export function shareOrigin(here: string, vercelEnv: string | undefined = process.env.NEXT_PUBLIC_VERCEL_ENV): string {
  return vercelEnv === "production" ? SITE_URL : here.replace(/\/$/, "");
}

/** An absolute URL on the public site for a path like "/trails/lake-agnes". */
export function absoluteUrl(path: string): string {
  return `${SITE_URL}${path.startsWith("/") ? path : `/${path}`}`;
}

/**
 * A trail page's path. Every API trail carries its slug; the id form is
 * only a fallback and the server answers it with a 301 to the slug.
 */
export function trailHref(trail: { slug?: string | null; id: string }, search?: string): string {
  const base = trail.slug ? `/trails/${encodeURIComponent(trail.slug)}` : `/trails?id=${encodeURIComponent(trail.id)}`;
  if (!search) return base;
  return `${base}${base.includes("?") ? "&" : "?"}${search.replace(/^[?&]/, "")}`;
}
