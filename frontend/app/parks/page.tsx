import type { Metadata } from "next";
import Link from "next/link";
import { Breadcrumbs, LinkChips } from "@/components/hubs/HubParts";
import styles from "@/components/hubs/hubs.module.css";
import { getCatalog } from "@/lib/catalogServer";
import { isHike, trailCount } from "@/lib/hubs";
import { absoluteUrl } from "@/lib/site";
import { breadcrumbJsonLd, jsonLdScript } from "@/lib/trailSeo";

// Rendered per request (the catalogue fetch is cached for minutes), so a
// build never depends on the API being awake.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Hiking in Canada by Province and Park",
  description:
    "Every Canadian park and province on Trekly, with how many hikes each has: Banff, Jasper, Kananaskis, Gros Morne and more, from day hikes to backpacking trips.",
  alternates: { canonical: "/parks" },
};

export default async function ParksIndexPage() {
  const catalog = await getCatalog();
  const crumbs = [
    { name: "Home", href: "/" },
    { name: "Parks", href: "/parks" },
  ];
  const hikes = catalog.trails.filter(isHike).length;
  return (
    <main className={styles.page}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: jsonLdScript({ "@context": "https://schema.org", ...breadcrumbJsonLd(crumbs, absoluteUrl) }),
        }}
      />
      <div className={styles.wrap}>
        <Breadcrumbs crumbs={crumbs} />
        <h1 className={styles.title}>Hiking in Canada by province and park</h1>
        <p className={styles.intro}>
          Trekly lists {hikes} hikes in {catalog.parks.length} parks and protected areas across{" "}
          {catalog.provinces.length} provinces and territories. Pick a province for its best hikes, or a park for its
          trails by difficulty, its winter routes and a map.
        </p>
        {catalog.provinces.map((province) => (
          <section key={province.code} className={styles.section} aria-labelledby={`p-${province.code}`}>
            <h2 id={`p-${province.code}`} className={styles.sectionTitle}>
              <Link href={province.href}>
                {province.name} ({trailCount(province.trails.length)})
              </Link>
            </h2>
            <LinkChips
              links={province.parks.map((p) => ({
                href: p.href,
                label: `${p.name} (${p.trails.filter((t) => t.province_code === province.code).length})`,
              }))}
            />
          </section>
        ))}
      </div>
    </main>
  );
}
