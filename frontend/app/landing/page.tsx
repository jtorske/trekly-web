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
 * A single pen stroke under the headline's seasonal word: thin, a little
 * uneven, lifting at the end as a hand would. Drawn in once on load (static
 * under prefers-reduced-motion). The CSS keeps the viewBox's aspect, so the
 * line scales evenly.
 */
function Squiggle() {
  return (
    <svg aria-hidden="true" className={styles.squiggle} viewBox="0 0 100 8" preserveAspectRatio="none">
      <path
        pathLength={1}
        d="M1.5 5.7 C9 4.9 15.5 5.5 23 5 C31 4.4 38 5.4 47 4.9 C56 4.4 63 4.7 72 4.2 C80 3.8 87.5 4.3 93.5 3.7 C96 3.45 97.7 3.1 98.6 2.5"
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
