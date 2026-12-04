import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Breadcrumbs, CollectionChips, LinkChips, TrailCards } from "@/components/hubs/HubParts";
import styles from "@/components/hubs/hubs.module.css";
import { getCatalog } from "@/lib/catalogServer";
import {
  collectionsFor,
  isHike,
  isIndexableHub,
  isWinterTrail,
  provinceDescription,
  provinceIntro,
  provinceTitle,
  trailCount,
  type Catalog,
} from "@/lib/hubs";
import { absoluteUrl, SITE_NAME, trailHref } from "@/lib/site";
import { breadcrumbJsonLd, jsonLdScript, type Crumb } from "@/lib/trailSeo";

type Props = { params: Promise<{ province: string }> };

export const revalidate = 3600;

/** How many of the province's most popular hikes the page lists. */
const TOP_HIKES = 12;

function findProvince(catalog: Catalog, slug: string) {
  return catalog.provinces.find((p) => p.slug === decodeURIComponent(slug)) ?? null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const province = findProvince(await getCatalog(), (await params).province);
  if (!province) return { title: "Province not found", robots: { index: false } };
  const title = provinceTitle(province);
  const description = provinceDescription(province);
  return {
    title,
    description,
    alternates: { canonical: province.href },
    ...(isIndexableHub(province.trails.length) ? {} : { robots: { index: false, follow: true } }),
    openGraph: { type: "website", siteName: SITE_NAME, locale: "en_CA", url: province.href, title, description },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function ProvincePage({ params }: Props) {
  const catalog = await getCatalog();
  const province = findProvince(catalog, (await params).province);
  if (!province) notFound();

  const hikes = province.trails.filter(isHike);
  const top = hikes.slice(0, TOP_HIKES);
  const outsideParks = hikes.filter((t) => !t.park_name);
  const winter = province.trails.filter(isWinterTrail);
  const crumbs: Crumb[] = [
    { name: "Home", href: "/" },
    { name: province.name, href: province.href },
  ];
  const collections = collectionsFor(catalog, province.href);
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        name: `Best hikes in ${province.name}`,
        url: absoluteUrl(province.href),
        description: provinceDescription(province),
        about: { "@type": "AdministrativeArea", name: province.name },
        mainEntity: {
          "@type": "ItemList",
          numberOfItems: top.length,
          itemListElement: top.map((trail, i) => ({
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
        <h1 className={styles.title}>Best hikes in {province.name}</h1>
        <p className={styles.intro}>{provinceIntro(province)}</p>

        {province.parks.length > 0 && (
          <section className={styles.section} aria-labelledby="parks">
            <h2 id="parks" className={styles.sectionTitle}>
              Parks in {province.name}
            </h2>
            <LinkChips
              links={province.parks.map((p) => ({
                href: p.href,
                label: `${p.name} (${trailCount(p.trails.filter((t) => t.province_code === province.code).length)})`,
              }))}
            />
          </section>
        )}

        {collections.length > 0 && (
          <section className={styles.section} aria-labelledby="browse">
            <h2 id="browse" className={styles.sectionTitle}>
              Browse {province.name}
            </h2>
            <CollectionChips collections={collections} />
          </section>
        )}

        <section className={styles.section} aria-labelledby="top">
          <h2 id="top" className={styles.sectionTitle}>
            Most popular hikes in {province.name}
          </h2>
          <TrailCards trails={top} />
        </section>

        {outsideParks.length > 0 && (
          <section className={styles.section} aria-labelledby="outside">
            <h2 id="outside" className={styles.sectionTitle}>
              Hikes outside the parks ({outsideParks.length})
            </h2>
            <TrailCards trails={outsideParks} />
          </section>
        )}

        {winter.length > 0 && (
          <section className={styles.section} aria-labelledby="winter">
            <h2 id="winter" className={styles.sectionTitle}>
              Winter trails in {province.name} ({winter.length})
            </h2>
            <TrailCards trails={winter} />
          </section>
        )}
      </div>
    </main>
  );
}
