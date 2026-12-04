import type { MetadataRoute } from "next";
import { absoluteUrl, isIndexable } from "@/lib/site";

/**
 * Never crawled: the API, the admin area and token pages. Personal, signed-in and auth
 * pages are crawlable but answer noindex (NOINDEX_PATHS, sent as an
 * X-Robots-Tag by next.config.ts): a robots.txt block would hide that
 * noindex from search engines, and a linked-to URL could still be listed.
 */
// Share links and trip plans carry tokens: never fetched at all.
const DISALLOWED = ["/api/", "/admin", "/share/", "/guide/plans"];

export default function robots(): MetadataRoute.Robots {
  // Vercel previews (and local builds) are kept out of search entirely.
  if (!isIndexable()) return { rules: { userAgent: "*", disallow: "/" } };
  return {
    rules: { userAgent: "*", allow: "/", disallow: DISALLOWED },
    sitemap: absoluteUrl("/sitemap.xml"),
  };
}
