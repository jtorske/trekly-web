import type { Metadata } from "next";
import { cookies } from "next/headers";
import { preload } from "react-dom";
import Link from "next/link";
import { LANDING_PHOTO_COOKIE, heroSetFor, pickLandingPhoto } from "@/lib/landingPhotos";
import { getHeroSets } from "@/lib/landingHeroServer";
import { getSeasonOnServer } from "@/lib/trailsServer";
import { absoluteUrl, OFFICIAL_PROFILES, SITE_ALTERNATE_NAME, SITE_NAME, SITE_TITLE, SITE_URL } from "@/lib/site";
import { jsonLdScript } from "@/lib/trailSeo";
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
 * The headline's face (Fraunces upright, Latin), preloaded on / only: the
 * headline is the page's LCP element. The site-wide Fraunces (app/fonts.ts)
 * isn't preloaded, and next/font can't scope a preload to one route, so this
 * is the same WOFF2 served from public/fonts with its @font-face in
 * page.module.css. Bump the -v1 if the file changes.
 */
const HEADLINE_FONT = "/fonts/fraunces-latin-v1.woff2";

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
          legal={
            <nav aria-label="Legal" className={styles.legal}>
              <Link href="/privacy">Privacy</Link>
              <span aria-hidden="true"> · </span>
              <Link href="/terms">Terms</Link>
            </nav>
          }
        >
          <>
            <div aria-hidden="true" className={styles.scrim} />
            <section className={styles.center}>
              {/* The dark band sits behind this block only (.lead::before). */}
              <div className={styles.lead}>
                <h1 className={styles.headline}>{winter ? "Find your winter trail" : "Find your next trail"}</h1>
                {/* The page's crawlable summary (the meta description), for search engines and screen readers. */}
                <p className={ui.srOnly}>{DESCRIPTION}</p>
                <TrailSearch />
                <Link href="/trail-list?view=map" className={styles.mapLink}>
                  Explore the map <span aria-hidden="true">→</span>
                </Link>
              </div>
            </section>
          </>
        </HeroCarousel>
      </div>
    </main>
  );
}
