import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Breadcrumbs, CollectionChips, TrailCards } from "@/components/hubs/HubParts";
import styles from "@/components/hubs/hubs.module.css";
import { getCatalog } from "@/lib/catalogServer";
import { collectionDescription, collectionIntro, collectionTitle, type Catalog } from "@/lib/hubs";
import { kmBetween, pointOf, CITIES, NEAR_CITY_KM } from "@/lib/places";
import { absoluteUrl, SITE_NAME, trailHref } from "@/lib/site";
import { formatWholeDistance } from "@/lib/units";
import { breadcrumbJsonLd, jsonLdScript, type Crumb } from "@/lib/trailSeo";

type Props = { params: Promise<{ collection: string }> };

export const revalidate = 3600;

function findCollection(catalog: Catalog, slug: string) {
  return catalog.collections.find((c) => c.slug === decodeURIComponent(slug)) ?? null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const collection = findCollection(await getCatalog(), (await params).collection);
  if (!collection) return { title: "Not found", robots: { index: false } };
  const title = collectionTitle(collection);
  const description = collectionDescription(collection);
  return {
    title,
    description,
    alternates: { canonical: collection.href },
    openGraph: { type: "website", siteName: SITE_NAME, locale: "en_CA", url: collection.href, title, description },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function CollectionPage({ params }: Props) {
  const catalog = await getCatalog();
  const collection = findCollection(catalog, (await params).collection);
  if (!collection) notFound();

  const crumbs: Crumb[] = [
    { name: "Home", href: "/" },
    ...(collection.parent ? [collection.parent] : []),
    { name: collection.heading, href: collection.href },
  ];
  // "Near Calgary": each card says how far its trailhead is.
  const city = CITIES.find((c) => collection.where === `near ${c.name}`);
  const notes = city
    ? new Map(
        collection.trails.flatMap((t) => {
          const point = pointOf(t);
          return point ? [[t.id, `${formatWholeDistance(kmBetween(point, city), "metric")} from ${city.name}`] as const] : [];
        }),
      )
    : undefined;
  const siblings = catalog.collections.filter(
    (c) => c.slug !== collection.slug && (c.where === collection.where || c.kind === collection.kind && c.parent?.href === collection.parent?.href),
  );
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        name: collection.heading,
        url: absoluteUrl(collection.href),
        description: collectionDescription(collection),
        mainEntity: {
          "@type": "ItemList",
          numberOfItems: collection.trails.length,
          itemListElement: collection.trails.map((trail, i) => ({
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
        <h1 className={styles.title}>{collection.heading}</h1>
        <p className={styles.intro}>{collectionIntro(collection)}</p>
        {city && (
          <p className={styles.sectionNote} style={{ marginTop: "0.75rem" }}>
            Distances are straight lines to each trailhead, up to {formatWholeDistance(NEAR_CITY_KM, "metric")}; the drive is longer.
          </p>
        )}

        <section className={styles.section} aria-labelledby="trails">
          <h2 id="trails" className={styles.sectionTitle}>
            The {collection.trails.length} trails, most popular first
          </h2>
          <TrailCards trails={collection.trails} notes={notes} />
        </section>

        {siblings.length > 0 && (
          <section className={styles.section} aria-labelledby="more">
            <h2 id="more" className={styles.sectionTitle}>
              More ways to browse
            </h2>
            <CollectionChips collections={siblings.slice(0, 10)} />
          </section>
        )}

        {collection.parent && (
          <p className={styles.section}>
            <Link href={collection.parent.href} className={styles.inlineLink}>
              All hikes in {collection.parent.name}
            </Link>
          </p>
        )}
      </div>
    </main>
  );
}
