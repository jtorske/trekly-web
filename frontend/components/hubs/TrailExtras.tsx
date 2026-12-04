/**
 * The trail page's server-rendered extras: its FAQ (plain HTML, from the
 * trail's own data) and links on to nearby trails, the rest of the park and
 * the park and province pages.
 */
import Link from "next/link";
import type { Catalog } from "@/lib/hubs";
import { isIndexableHub } from "@/lib/hubs";
import { parkHref, provinceHref, provinceName } from "@/lib/places";
import type { TrailDetail } from "@/lib/trailsApi";
import { moreInPark, nearbyTrails, trailFaq } from "@/lib/trailSeo";
import { awayLabel, TrailCards } from "./HubParts";
import styles from "./hubs.module.css";

export function TrailFaq({ trail }: { trail: TrailDetail }) {
  const items = trailFaq(trail);
  return (
    <section className={styles.section} aria-labelledby="faq">
      <h2 id="faq" className={styles.sectionTitle}>
        {trail.name}: questions and answers
      </h2>
      <dl className={styles.faq}>
        {items.map((item) => (
          <div key={item.question}>
            <dt>{item.question}</dt>
            <dd>
              {item.answer}
              {item.source && (
                <>
                  {" "}
                  <span className={styles.faqSource}>
                    Source:{" "}
                    <a href={item.source.href} target="_blank" rel="noopener noreferrer" className={styles.inlineLink}>
                      {item.source.label}
                    </a>
                  </span>
                </>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function RelatedTrails({ trail, catalog }: { trail: TrailDetail; catalog: Catalog }) {
  const nearby = nearbyTrails(trail, catalog.trails);
  const shown = new Set(nearby.map((n) => n.trail.id));
  const more = moreInPark(trail, catalog.trails, shown);
  const park = trail.park_name ? catalog.parks.find((p) => p.name === trail.park_name) : null;
  const province = trail.province_code ? catalog.provinces.find((p) => p.code === trail.province_code) : null;
  return (
    <>
      {nearby.length > 0 && (
        <section className={styles.section} aria-labelledby="nearby">
          <h2 id="nearby" className={styles.sectionTitle}>
            Nearby trails
          </h2>
          <TrailCards trails={nearby.map((n) => n.trail)} notes={new Map(nearby.map((n) => [n.trail.id, awayLabel(n.km)]))} />
        </section>
      )}
      {park && more.length > 0 && (
        <section className={styles.section} aria-labelledby="more-in-park">
          <h2 id="more-in-park" className={styles.sectionTitle}>
            More in {park.name}
          </h2>
          <TrailCards trails={more} showPlace={false} />
        </section>
      )}
      {(park || province) && (
        <p className={styles.section}>
          {park && (
            <Link href={parkHref(park.name)} className={styles.inlineLink}>
              {isIndexableHub(park.trails.length) ? `All ${park.trails.length} hikes in ${park.name}` : `Hiking in ${park.name}`}
            </Link>
          )}
          {park && province && " · "}
          {province && (
            <Link href={provinceHref(province.code)} className={styles.inlineLink}>
              Best hikes in {provinceName(province.code)}
            </Link>
          )}
        </p>
      )}
    </>
  );
}
