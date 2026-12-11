import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
import { NOINDEX_PATHS } from "./lib/site";

function origin(url: string | undefined, fallback: string): string {
  try {
    return new URL(url || fallback).origin;
  } catch {
    return new URL(fallback).origin;
  }
}

/**
 * Where the browser may fetch, XHR or open sockets to. Everything the app
 * calls: its own origin (Next.js), the API, Supabase (auth, storage uploads
 * and realtime), Open-Meteo for trail forecasts, and OpenFreeMap for
 * Explore's map (style, tiles, fonts and sprites, all on one host).
 */
function connectSources(): string {
  const supabase = origin(process.env.NEXT_PUBLIC_SUPABASE_URL, "http://127.0.0.1:44321");
  const sources = [
    "'self'",
    origin(process.env.NEXT_PUBLIC_API_URL, "http://localhost:8000"),
    supabase,
    supabase.replace(/^http/, "ws"),
    "https://api.open-meteo.com",
    "https://tiles.openfreemap.org",
  ];
  // Sentry's ingest host, only once a DSN is set (lib/sentryOptions.ts).
  if (process.env.NEXT_PUBLIC_SENTRY_DSN) sources.push(origin(process.env.NEXT_PUBLIC_SENTRY_DSN, "https://sentry.io"));
  // Vercel's comments toolbar on preview deployments.
  if (process.env.VERCEL_ENV === "preview") sources.push("https://vercel.live", "wss://ws-us3.pusher.com");
  return sources.join(" ");
}

/**
 * Only Supabase Storage's public objects may be optimized. Paths are unique
 * per upload (a new photo is a new path), so results are cached for 31 days.
 * Against the local stack (http://127.0.0.1) Next won't fetch private
 * addresses, so images are served as they are.
 */
function supabaseImages(): NextConfig["images"] {
  const supabase = new URL(origin(process.env.NEXT_PUBLIC_SUPABASE_URL, "http://127.0.0.1:44321"));
  if (supabase.protocol !== "https:") return { unoptimized: true };
  return {
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 31 * 24 * 60 * 60,
    remotePatterns: [{ protocol: "https", hostname: supabase.hostname, pathname: "/storage/v1/object/public/**" }],
  };
}

const nextConfig: NextConfig = {
  // Inlined at build time for Sentry (lib/sentryOptions.ts): which
  // deployment this is, and the commit it was built from.
  env: {
    NEXT_PUBLIC_SENTRY_ENVIRONMENT:
      process.env.VERCEL_ENV === "production" ? "production" : process.env.VERCEL_ENV ? "preview" : "local",
    NEXT_PUBLIC_SENTRY_RELEASE: process.env.VERCEL_GIT_COMMIT_SHA ?? "",
    // Which deployment this is, for links meant to be shared (lib/site.ts shareOrigin).
    NEXT_PUBLIC_VERCEL_ENV: process.env.VERCEL_ENV ?? "",
  },
  // Lets a second instance (e.g. the local end-to-end stack on another port)
  // run alongside `npm run dev` without sharing build output.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  turbopack: {
    root: __dirname,
  },
  // Sentry's tracing code is left out of the frontend (browser, Node and
  // edge): it was ~70 KB more JavaScript on every page before the first
  // paint. Errors are still reported; traces come from the API on Render
  // (backend/app/observability.py, 10% in production). Next won't let
  // defineServer override this key, so it can't be browser-only.
  compiler: {
    define: { __SENTRY_TRACING__: false },
  },
  // next/image for the trail page hero and avatars: resized to what each
  // screen needs, as AVIF or WebP (components/TrailPhoto.tsx, Avatar.tsx).
  images: supabaseImages(),
  async redirects() {
    return [
      // The landing page is served at / only; old links and bookmarks to
      // /landing get a 301 so search engines fold them into /.
      { source: "/landing", destination: "/", statusCode: 301 },
      // Saved trails live on a profile tab now; old links and bookmarks land there.
      { source: "/saved-trails", destination: "/profile?tab=trails", permanent: false },
      // Search lives in Explore's box now. The query string comes along, so
      // /search?tab=hikers&q=ana opens Explore's Hikers tab for "ana".
      { source: "/search", destination: "/trail-list", permanent: true },
      // The park and province pages' parents: the one index of both.
      { source: "/provinces", destination: "/parks", permanent: true },
      { source: "/hikes", destination: "/parks", permanent: true },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // No other site may frame Trekly (clickjacking on account actions),
          // and the browser only talks to the services in connectSources().
          // No script/style policy yet: that needs its own pass over Next's
          // inline scripts.
          { key: "Content-Security-Policy", value: `frame-ancestors 'none'; connect-src ${connectSources()}` },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // Location only for Trekly's own pages: Explore's "Use my location".
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(self)" },
          // Only production may be indexed: previews (and local builds) say
          // noindex on every response, as robots.txt and the page metadata do.
          ...(process.env.VERCEL_ENV === "production" ? [] : [{ key: "X-Robots-Tag", value: "noindex, nofollow" }]),
        ],
      },
      // Versioned font files (the landing headline's preloaded face): the
      // name changes with the file, so they can be cached for good.
      {
        source: "/fonts/:file*.woff2",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      // Personal, signed-in, auth and share pages: crawlable (robots.txt
      // doesn't block them) but never indexed.
      ...NOINDEX_PATHS.map((path) => ({
        source: `${path}/:path*`,
        headers: [{ key: "X-Robots-Tag", value: "noindex" }],
      })),
      // Shared trip links and plans: never indexed, and the token in the URL
      // never leaves in a Referer header (the page links to official sites).
      ...["/share/:path*", "/guide/plans/:path*"].map((source) => ({
        source,
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      })),
    ];
  },
};

// Source maps go to Sentry only when SENTRY_AUTH_TOKEN (with SENTRY_ORG and
// SENTRY_PROJECT) is set in Vercel; without it the build skips the upload.
const uploadSourceMaps = Boolean(process.env.SENTRY_AUTH_TOKEN && process.env.SENTRY_ORG && process.env.SENTRY_PROJECT);

export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  telemetry: false,
  sourcemaps: { disable: !uploadSourceMaps, deleteSourcemapsAfterUpload: true },
  release: { name: process.env.VERCEL_GIT_COMMIT_SHA, create: uploadSourceMaps },
  widenClientFileUpload: uploadSourceMaps,
  // The browser sends events to a path on this site (random per build) that
  // Vercel rewrites to Sentry's ingest, so ad and tracker blockers, which
  // block *.ingest.sentry.io, don't swallow visitors' errors.
  tunnelRoute: true,
});
