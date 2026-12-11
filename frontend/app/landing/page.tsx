import type { Metadata } from "next";
import { Suspense } from "react";
import { cookies } from "next/headers";
import { preload } from "react-dom";
import Link from "next/link";
import { ArrowRight, Compass, Map as MapIcon, Mountain, Snowflake, Tent } from "lucide-react";
import { FooterNotice } from "@/components/SiteFooter";
import { WHATS_NEW_DOCK_ID } from "@/lib/announcements";
import { LANDING_PHOTO_COOKIE, heroSetFor, pickLandingPhoto } from "@/lib/landingPhotos";
import { getHeroSets } from "@/lib/landingHeroServer";
import { getSeasonOnServer } from "@/lib/trailsServer";
import { FEATURED_DEMO, demoProfileHref } from "@/lib/demo";
import {
  absoluteUrl,
  OFFICIAL_PROFILES,
  SITE_ALTERNATE_NAME,
  SITE_NAME,
  SITE_TITLE,
  SITE_URL,
} from "@/lib/site";
import { jsonLdScript } from "@/lib/trailSeo";
import HeroActions from "./HeroActions";
import HeroCarousel from "./HeroCarousel";
import PopularTrails, { PopularTrailsFallback } from "./PopularTrails";
import TrailSearch from "./TrailSearch";
import styles from "./page.module.css";

export const metadata: Metadata = {
  // Brand first, so searches for "Trekly" match it at a glance.
  title: { absolute: SITE_TITLE },
  alternates: { canonical: absoluteUrl("/") },
  description:
    "Find Canada's best hikes, from day trips to multi-night routes. Check backcountry campsites, plan your trip and pack the right gear.",
};

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

/** Whether the demo profile is there to link to; cached for ten minutes, false on any failure. */
async function demoProfileExists(): Promise<boolean> {
  try {
    const response = await fetch(`${API_BASE}/api/profiles/${FEATURED_DEMO}`, {
      next: { revalidate: 600 },
      signal: AbortSignal.timeout(1500),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** The biggest park and province pages (app/parks, app/provinces), linked from the hero. */
const POPULAR_PLACES = [
  { label: "Banff", href: "/parks/banff-national-park" },
  { label: "Jasper", href: "/parks/jasper-national-park" },
  { label: "Kananaskis", href: "/parks/kananaskis-country" },
  { label: "Alberta", href: "/provinces/alberta" },
  { label: "British Columbia", href: "/provinces/british-columbia" },
  { label: "All parks", href: "/parks" },
];

/** "Why Trekly", three points per season. */
const WHY = {
  winter: [
    {
      icon: Snowflake,
      title: "The parks' own winter lists",
      text: "Winter hiking, snowshoe and groomed ski trails, taken from the lists the parks publish each season.",
    },
    {
      icon: Mountain,
      title: "Avalanche terrain and conditions",
      text: "ATES avalanche terrain ratings where the park gives one, plus the weather forecast for the trail.",
    },
    {
      icon: Compass,
      title: "Plans with Trekly Guide",
      text: "Say when and how far; Trekly Guide picks trails that suit the day and builds the plan.",
    },
  ],
  summer: [
    {
      icon: MapIcon,
      title: "Trail maps and routes",
      text: "Routes, elevation profiles and GPX for day hikes and multi-night trips across Canada.",
    },
    {
      icon: Tent,
      title: "Backcountry campsites",
      text: "See the campgrounds on each route and get an alert when a site opens up.",
    },
    {
      icon: Compass,
      title: "Plans with Trekly Guide",
      text: "Say when and how far; Trekly Guide picks trails that suit you and builds the plan.",
    },
  ],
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
        target: { "@type": "EntryPoint", urlTemplate: `${absoluteUrl("/trail-list")}?q={search_term_string}` },
        "query-input": "required name=search_term_string",
      },
    },
  ],
};

/**
 * The italic display face of the headline (the page's LCP element) and the
 * section titles, preloaded on / only. The site-wide Fraunces in app/fonts.ts
 * isn't preloaded (a534747: elsewhere it would compete with a page's main
 * photo), so here the file was only found once the CSS had loaded and the
 * first paint waited on it. next/font can't scope a preload to one route (its
 * fonts share one CSS chunk, so a preloaded file is preloaded everywhere):
 * this is the same WOFF2 (Fraunces-italic-latin), served from public/fonts
 * with its @font-face in page.module.css. Bump the -v1 if the file changes.
 */
const HEADLINE_FONT = "/fonts/fraunces-italic-latin-v1.woff2";

export default async function LandingPage() {
  preload(HEADLINE_FONT, { as: "font", type: "font/woff2", crossOrigin: "anonymous" });
  // Picked per request (reading the cookie makes the page dynamic), so the
  // first paint already shows this visit's photo: no client-side swap. The
  // carousel then rotates through the rest of the pool from there.
  const lastSrc = (await cookies()).get(LANDING_PHOTO_COOKIE)?.value;
  // Winter photos and words from Nov 15 to Apr 15 (app/season.py).
  // All three in parallel, each cached, so the hero set adds no wait.
  const [season, showDemo, heroSets] = await Promise.all([getSeasonOnServer(), demoProfileExists(), getHeroSets()]);
  const winter = season === "winter";
  // The admin's set for the season (/admin/landing-hero), else the built-in pool.
  const { photos, settings } = heroSetFor(season, heroSets);
  const photo = pickLandingPhoto(photos, lastSrc);
  const start = photos.indexOf(photo);

  return (
    <main className={styles.page}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(SITE_JSON_LD) }} />
      {/* data-landing-hero: the navbar stays light-on-photo only over this part. */}
      <div className={styles.hero} data-landing-hero="">
        <HeroCarousel photos={photos} start={start} settings={settings}>
          <div aria-hidden="true" className={styles.scrim} />

          <section className={styles.section}>
            <div className={styles.content}>
              {/* The headline, subtext and search: the only part with a dark band behind it. */}
              <div className={styles.lead}>
                <h1 className={styles.headline}>
                  {winter ? "Find winter trails with Trekly" : "Find your next trail with Trekly"}
                </h1>

                {/* Phones get the two-line version, wider screens the full one. */}
                {winter ? (
                  <p className={styles.subtext}>
                    <span className={styles.short}>
                      Winter hikes, snowshoe routes and ski trails across Canada, with maps and conditions.
                    </span>
                    <span className={styles.long}>
                      Canadian winter hiking trails, snowshoe routes and groomed ski trails from the parks&apos; own
                      winter lists, with maps, conditions and trip&nbsp;plans.
                    </span>
                  </p>
                ) : (
                  <p className={styles.subtext}>
                    <span className={styles.short}>
                      Day hikes and backpacking routes across Canada, with trail maps and campsites.
                    </span>
                    <span className={styles.long}>
                      Canada&apos;s best hiking trails, from day hikes in Banff to multi-night backpacking routes,
                      with trail maps, backcountry campsites and trip&nbsp;plans.
                    </span>
                  </p>
                )}

                <TrailSearch />
              </div>

              <HeroActions winter={winter} onPhoto />

              <nav aria-label="Popular places to hike" className={styles.places}>
                <span className={styles.placesLabel}>Popular</span>
                <ul className={styles.placeList}>
                  {POPULAR_PLACES.map((place) => (
                    <li key={place.href}>
                      <Link href={place.href} className={styles.placeLink}>
                        {place.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </nav>

              {showDemo && (
                <p className={styles.demo}>
                  Just looking?{" "}
                  <Link href={demoProfileHref} className={styles.demoLink}>
                    See a demo profile
                    <ArrowRight size={15} aria-hidden="true" />
                  </Link>
                </p>
              )}
            </div>
          </section>
        </HeroCarousel>
      </div>

      <div className={styles.below}>
        {/* Phones: What's new sits here, in the flow, instead of floating over
            the bottom of the one-screen hero (the place chips). The media
            query matches the card's own full-width phone layout. */}
        <div id={WHATS_NEW_DOCK_ID} data-dock-media="(max-width: 640px)" className={styles.whatsNewDock} />

        <Suspense fallback={<PopularTrailsFallback />}>
          <PopularTrails winter={winter} />
        </Suspense>

        <section aria-labelledby="why-trekly" className={styles.band}>
          <h2 id="why-trekly" className={styles.bandTitle}>
            Why Trekly
          </h2>
          <ul className={styles.why}>
            {WHY[winter ? "winter" : "summer"].map((item) => (
              <li key={item.title} className={styles.whyItem}>
                <item.icon size={22} aria-hidden="true" className={styles.whyIcon} />
                <h3 className={styles.whyTitle}>{item.title}</h3>
                <p className={styles.whyText}>{item.text}</p>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="landing-cta" className={`${styles.band} ${styles.cta}`}>
          <h2 id="landing-cta" className={styles.ctaTitle}>
            {winter ? "Ready for the snow?" : "Ready for your next trail?"}
          </h2>
          <p className={styles.ctaText}>
            {winter
              ? "Save trails, log your hikes and plan your winter trips. Free, on any device."
              : "Save trails, log your hikes and plan your trips. Free, on any device."}
          </p>
          <HeroActions winter={winter} />
        </section>
      </div>

      <FooterNotice className={styles.footer} />
    </main>
  );
}
