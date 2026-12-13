import type { Metadata } from "next";
import { cookies } from "next/headers";
import { preload } from "react-dom";
import Link from "next/link";
import { LANDING_PHOTO_COOKIE, heroSetFor, pickLandingPhoto } from "@/lib/landingPhotos";
import { getHeroSets } from "@/lib/landingHeroServer";
import { getSeasonOnServer } from "@/lib/trailsServer";
import { absoluteUrl, OFFICIAL_PROFILES, SITE_ALTERNATE_NAME, SITE_NAME, SITE_TITLE, SITE_URL } from "@/lib/site";
import { jsonLdScript } from "@/lib/trailSeo";
import { parkHref } from "@/lib/places";
import ui from "@/components/ui.module.css";
import HeroCarousel from "./HeroCarousel";
import TrailSearch from "./TrailSearch";
import styles from "./page.module.css";

const DESCRIPTION =
  "Find Canada's best hikes, from day trips to multi-night routes. Check backcountry campsites, plan your trip and pack the right gear.";

export const metadata: Metadata = {
  // Brand first, so searches for "Trekly" match it at a glance.
  title: { absolute: SITE_TITLE },
  alternates: { canonical: absoluteUrl("/") },
  description: DESCRIPTION,
};

/** schema.org Organization + WebSite (with the Explore search as its SearchAction). */
const SITE_JSON_LD = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": `${SITE_URL}/#organization`,
      name: SITE_NAME,
      alternateName: SITE_ALTERNATE_NAME,
      url: absoluteUrl("/"),
      logo: absoluteUrl("/apple-icon.png"),
      ...(OFFICIAL_PROFILES.length ? { sameAs: OFFICIAL_PROFILES } : {}),
      description: "Canadian day hikes and backcountry trips: trails, campsites, trip plans and gear.",
    },
    {
      "@type": "WebSite",
      "@id": `${SITE_URL}/#website`,
      name: SITE_NAME,
      alternateName: SITE_ALTERNATE_NAME,
      url: absoluteUrl("/"),
      inLanguage: "en-CA",
      publisher: { "@id": `${SITE_URL}/#organization` },
      potentialAction: {
        "@type": "SearchAction",
        target: {
          "@type": "EntryPoint",
          urlTemplate: `${absoluteUrl("/trail-list")}?q={search_term_string}`,
        },
        "query-input": "required name=search_term_string",
      },
    },
  ],
};

/**
 * The page is one screen with no scrolling, so its crawlable text is a
 * visually hidden paragraph and links to the park hubs (shown if a keyboard
 * user tabs into them). Each park name is a hub at /parks/<slug>
 * (checked live, 2026-12-13).
 */
const ABOUT =
  "Trekly lists hikes across Canada's national and provincial parks, with each trail's difficulty, distance, " +
  "route map, current conditions, campsites and the gear to bring, in summer and in winter.";

const PARK_HUBS = [
  "Banff National Park",
  "Jasper National Park",
  "Yoho National Park",
  "Kootenay National Park",
  "Kananaskis Country",
  "Waterton Lakes National Park",
  "Mount Revelstoke National Park",
  "Garibaldi Provincial Park",
  "Pacific Rim National Park Reserve",
  "Gros Morne National Park",
  "Cape Breton Highlands National Park",
  "Fundy National Park",
];

/**
 * The headline's face (Fraunces upright, Latin), preloaded on / only: the
 * headline is the page's LCP element. The site-wide Fraunces (app/fonts.ts)
 * isn't preloaded, and next/font can't scope a preload to one route, so this
 * is the same WOFF2 served from public/fonts with its @font-face in
 * page.module.css. Bump the -v1 if the file changes.
 */
const HEADLINE_FONT = "/fonts/fraunces-latin-v1.woff2";

/**
 * The trail squiggle from the Trekly logo (public/TreklyLogoW.svg, its
 * stroke path), flattened to a 10:1 box to sit under the headline's
 * seasonal word, and drawn in once on load like a pen stroke (static under
 * prefers-reduced-motion). The CSS keeps the same aspect, so the stroke
 * scales evenly.
 */
function Squiggle() {
  return (
    <svg aria-hidden="true" className={styles.squiggle} viewBox="-2 -1.5 104 13" preserveAspectRatio="none">
      <path
        pathLength={1}
        d="M99.35 0.16 C98.93 0.16 90.99 0.16 78.87 0.18 C69.71 0.20 61.92 0.38 53.06 0.44 C46.97 0.49 40.92 0.63 37.78 0.70 C34.82 0.76 31.83 0.89 29.23 0.96 C26.33 1.03 22.53 1.19 19.49 1.32 C16.80 1.43 14.29 1.67 11.69 1.84 C9.09 2.01 6.50 2.18 3.90 2.46 C2.66 2.59 1.51 2.70 0.86 2.91 C0.51 3.03 0.64 3.21 0.86 3.34 C1.72 3.86 5.18 4.11 7.78 4.29 C10.92 4.49 14.92 4.50 19.14 4.57 C20.12 4.58 20.76 4.63 27.74 4.65 C34.71 4.67 48.00 4.67 55.17 4.70 C64.94 4.72 69.25 4.89 74.23 4.95 C77.35 4.99 79.86 5.36 82.46 5.62 C83.97 5.77 84.85 6.05 85.50 6.26 C86.95 6.74 84.20 7.12 83.56 7.34 C82.22 7.78 78.59 7.81 75.45 7.92 C72.67 8.01 69.72 8.15 66.89 8.28 C64.22 8.40 61.27 8.63 58.34 8.69 C55.13 8.76 52.18 9.01 49.36 9.29 C46.76 9.49 44.81 9.62 43.51 9.70 C42.86 9.74 42.22 9.79 41.56 9.83"
      />
    </svg>
  );
}

export default async function LandingPage() {
  preload(HEADLINE_FONT, {
    as: "font",
    type: "font/woff2",
    crossOrigin: "anonymous",
  });
  // Picked per request (reading the cookie makes the page dynamic), so the
  // first paint already shows this visit's photo: no client-side swap. The
  // carousel then rotates through the rest of the pool from there.
  const lastSrc = (await cookies()).get(LANDING_PHOTO_COOKIE)?.value;
  // Winter photos and words from Nov 15 to Apr 15 (app/season.py). Both
  // cached, in parallel.
  const [season, heroSets] = await Promise.all([getSeasonOnServer(), getHeroSets()]);
  const winter = season === "winter";
  // The admin's set for the season (/admin/landing-hero), else the built-in pool.
  const { photos, settings } = heroSetFor(season, heroSets);
  const photo = pickLandingPhoto(photos, lastSrc);
  const start = photos.indexOf(photo);

  return (
    <main className={styles.page}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(SITE_JSON_LD) }} />
      {/* data-landing-hero: the navbar's light-on-photo look (components/Navbar.tsx). */}
      <div className={styles.hero} data-landing-hero="">
        <HeroCarousel
          photos={photos}
          start={start}
          settings={settings}
          winter={winter}
          legal={
            // Keyed: it crosses to the client carousel, which lists it beside
            // the photo credit, and React warns about an unkeyed element there.
            <nav key="legal" aria-label="Legal" className={styles.legal}>
              <Link href="/privacy">Privacy</Link>
              <span aria-hidden="true"> · </span>
              <Link href="/terms">Terms</Link>
            </nav>
          }
        >
          <div aria-hidden="true" className={styles.scrim} />
          {/* Left third on desktop, centred near the top third on phones. */}
          <section className={styles.lead}>
            <h1 className={styles.headline}>
              Find your{" "}
              <span className={styles.seasonWord}>
                {winter ? "winter" : "next"}
                <Squiggle />
              </span>{" "}
              trail
            </h1>
            {/* The page's crawlable summary (the meta description), for search engines and screen readers. */}
            <p className={ui.srOnly}>{DESCRIPTION}</p>
            <TrailSearch />
            <Link href="/trail-list?view=map" className={styles.mapLink}>
              Explore the map <span aria-hidden="true">→</span>
            </Link>
          </section>
          <nav aria-label="Parks" className={styles.seoLinks}>
            <p>{ABOUT}</p>
            <ul>
              {PARK_HUBS.map((park) => (
                <li key={park}>
                  <Link href={parkHref(park)}>Hiking in {park}</Link>
                </li>
              ))}
              <li>
                <Link href="/parks">Every park and province</Link>
              </li>
            </ul>
          </nav>
        </HeroCarousel>
      </div>
    </main>
  );
}
