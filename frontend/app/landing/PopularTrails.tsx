import Link from "next/link";
import { StackedTrailCard } from "@/components/hubs/HubParts";
import { byPopularity, isHike, isWinterTrail } from "@/lib/hubs";
import { catalogTrails } from "@/lib/trailsServer";
import type { TrailListItem } from "@/lib/trailsApi";
import styles from "./page.module.css";

const COUNT = 4;

/** The season's most popular trails: winter-listed ones in winter, hikes in summer. */
export function popularTrails(all: TrailListItem[], winter: boolean, count = COUNT): TrailListItem[] {
  return all
    .filter((t) => !t.retired_at && (winter ? isWinterTrail(t) : isHike(t)))
    .sort(byPopularity)
    .slice(0, count);
}

/**
 * "Popular winter trails" under the hero: a row of stacked trail cards
 * (photo on top), swiped sideways on phones. Streamed in after the hero (the page
 * wraps it in Suspense), so the catalogue fetch never holds up the photo
 * and headline. Nothing at all when the API is down.
 */
export default async function PopularTrails({ winter }: { winter: boolean }) {
  let trails: TrailListItem[];
  try {
    trails = popularTrails(await catalogTrails(), winter);
  } catch {
    return null;
  }
  if (!trails.length) return null;
  const season = winter ? "winter" : "summer";
  return (
    <section aria-labelledby="popular-trails" className={styles.band}>
      <div className={styles.bandHead}>
        <h2 id="popular-trails" className={styles.bandTitle}>
          {winter ? "Popular winter trails" : "Popular trails"}
        </h2>
        <Link href={`/trail-list?season=${season}`} className={styles.bandLink}>
          See all
        </Link>
      </div>
      <ul className={styles.trailRow}>
        {trails.map((trail) => (
          <li key={trail.id}>
            <StackedTrailCard trail={trail} winter={winter} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Same height as the cards, so nothing jumps when they stream in. */
export function PopularTrailsFallback() {
  return <div aria-hidden="true" className={`${styles.band} ${styles.bandPlaceholder}`} />;
}
