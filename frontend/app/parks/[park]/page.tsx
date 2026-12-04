import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Breadcrumbs, CollectionChips, LinkChips, TrailCards } from "@/components/hubs/HubParts";
import ParkMap from "@/components/hubs/ParkMap";
import styles from "@/components/hubs/hubs.module.css";
import { getCatalog } from "@/lib/catalogServer";
import {
  collectionsFor,
  isHike,
  isIndexableHub,
  isWinterTrail,
  parkDescription,
  parkIntro,
  parkOfficialLinks,
  parkTitle,
  TERRAIN_ORDER,
  trailCount,
  type Catalog,
  mapTrails,
} from "@/lib/hubs";
import { provinceHref, provinceName } from "@/lib/places";
import { absoluteUrl, SITE_NAME, trailHref } from "@/lib/site";
import { TERRAIN_LABELS } from "@/lib/terrain";
import { breadcrumbJsonLd, jsonLdScript, type Crumb } from "@/lib/trailSeo";

type Props = { params: Promise<{ park: string }> };

// Rebuilt at most hourly from the catalogue.
export const revalidate = 3600;

function findPark(catalog: Catalog, slug: string) {
  return catalog.parks.find((p) => p.slug === decodeURIComponent(slug)) ?? null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const park = findPark(await getCatalog(), (await params).park);
  if (!park) return { title: "Park not found", robots: { index: false } };
  const title = parkTitle(park);
  const description = parkDescription(park);
  return {
    title,
    description,
    alternates: { canonical: park.href },
    // A park with one or two trails is too thin to rank; it still links on.
    ...(isIndexableHub(park.trails.length) ? {} : { robots: { index: false, follow: true } }),
    openGraph: { type: "website", siteName: SITE_NAME, locale: "en_CA", url: park.href, title, description },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function ParkPage({ params }: Props) {
  const catalog = await getCatalog();
  const park = findPark(catalog, (await params).park);
  if (!park) notFound();

  const hikes = park.trails.filter(isHike);
  const winter = park.trails.filter(isWinterTrail);
  const province = park.provinces[0];
  const crumbs: Crumb[] = [
    { name: "Home", href: "/" },
    ...(province ? [{ name: provinceName(province) ?? province, href: provinceHref(province) }] : []),
    { name: park.name, href: park.href },
  ];
  const collections = collectionsFor(catalog, park.href);
  const official = parkOfficialLinks(park);
  const neighbours = catalog.parks
    .filter((p) => p.slug !== park.slug && province && p.provinces.includes(province))
    .slice(0, 8);
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        name: `Best hikes in ${park.name}`,
        url: absoluteUrl(park.href),
        description: parkDescription(park),
        about: { "@type": "Park", name: park.name },
        mainEntity: {
          "@type": "ItemList",
          numberOfItems: hikes.length,
          itemListElement: hikes.map((trail, i) => ({
            "@type": "ListItem",
            position: i + 1,
            name: trail.name,
            url: absoluteUrl(trailHref(trail)),
          })),
        },
      },
      breadcrumbJsonLd(crumbs, absoluteUrl),
    ],
  };

  return (
    <main className={styles.page}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(jsonLd) }} />
      <div className={styles.wrap}>
        <Breadcrumbs crumbs={crumbs} />
        <h1 className={styles.title}>Best hikes in {park.name}</h1>
        <p className={styles.intro}>{parkIntro(park)}</p>

        {collections.length > 0 && (
          <section className={styles.section} aria-labelledby="browse">
            <h2 id="browse" className={styles.sectionTitle}>
              Browse {park.name}
            </h2>
            <CollectionChips collections={collections} />
          </section>
        )}

        <section className={styles.section} aria-labelledby="map">
          <h2 id="map" className={styles.sectionTitle}>
            Map of {park.name} trails
          </h2>
          <ParkMap trails={mapTrails(park.trails)} exploreHref={`/trail-list?park=${encodeURIComponent(park.name)}&view=map`} />
        </section>

        {TERRAIN_ORDER.map((level) => {
          const group = hikes.filter((t) => t.terrain === level);
          if (!group.length) return null;
          return (
            <section key={level} className={styles.section} aria-labelledby={`level-${level}`}>
              <h2 id={`level-${level}`} className={styles.sectionTitle}>
                {TERRAIN_LABELS[level]} hikes in {park.name} ({group.length})
              </h2>
              <TrailCards trails={group} showPlace={false} />
            </section>
          );
        })}

        {winter.length > 0 && (
          <section className={styles.section} aria-labelledby="winter">
            <h2 id="winter" className={styles.sectionTitle}>
              Winter trails in {park.name} ({winter.length})
            </h2>
            <p className={styles.sectionNote}>
              Listed for winter hiking, snowshoeing or cross-country skiing. Check avalanche and trail conditions
              before you go.
            </p>
            <TrailCards trails={winter} showPlace={false} />
          </section>
        )}

        {official.length > 0 && (
          <section className={styles.section} aria-labelledby="official">
            <h2 id="official" className={styles.sectionTitle}>
              Official links
            </h2>
            <ul className={styles.links}>
              {official.map((link) => (
                <li key={link.href}>
                  <a href={link.href} target="_blank" rel="noopener noreferrer">
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}

        {neighbours.length > 0 && province && (
          <section className={styles.section} aria-labelledby="more-parks">
            <h2 id="more-parks" className={styles.sectionTitle}>
              More parks in {provinceName(province)}
            </h2>
            <LinkChips links={neighbours.map((p) => ({ href: p.href, label: `${p.name} (${trailCount(p.trails.length)})` }))} />
            <p className={styles.sectionNote} style={{ marginTop: "0.9rem" }}>
              <Link href={provinceHref(province)} className={styles.inlineLink}>
                All hikes in {provinceName(province)}
              </Link>
            </p>
          </section>
        )}
      </div>
    </main>
  );
}
