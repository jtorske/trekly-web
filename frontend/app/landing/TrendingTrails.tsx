import Link from "next/link";
import { trailHref } from "@/lib/site";
import { TERRAIN_LABELS } from "@/lib/terrain";
import { seasonPhoto, seasonRouteMap } from "@/lib/trailPhoto";
import { trendingTrails } from "@/lib/trailsServer";
import type { TrailListItem } from "@/lib/trailsApi";
import { formatDistance } from "@/lib/units";
import styles from "./page.module.css";

/**
 * The card's picture: the season's photo, else the route map, else none
 * (topo). No alt text: the link already reads the trail's name and facts.
 */
function cardImage(trail: TrailListItem, winter: boolean) {
  const photo = seasonPhoto(trail, winter);
  if (photo?.thumb_url) {
    return {
      src: photo.thumb_url,
      srcSet: photo.medium_url ? `${photo.thumb_url} 640w, ${photo.medium_url} 1000w` : undefined,
    };
  }
  const map = seasonRouteMap(trail, winter);
  if (map?.thumb_url) return { src: map.thumb_url, srcSet: undefined };
  return null;
}

/** "Easy · 4.4 km": a partial winter route says so instead of the summer distance. */
export function cardFacts(trail: TrailListItem, winter: boolean): string {
  const partialWinter = winter && Boolean(trail.winter_route_ends);
  const distance = partialWinter
    ? "Shorter winter route"
    : trail.distance_km
      ? formatDistance(trail.distance_km, "metric")
      : null;
  return [TERRAIN_LABELS[trail.terrain], distance].filter(Boolean).join(" · ");
}

/**
 * The one section under the landing photo: "Trending this week" (or "Popular
 * winter trails" in winter), six photo-led cards, the name and facts over a
 * dark fade at the bottom. A sideways row on phones, a grid on wider screens.
 * Streamed in after the hero (page.tsx wraps it in Suspense), so the API call
 * never holds up the photo and headline; nothing at all when the API is down.
 */
export default async function TrendingTrails({ winter }: { winter: boolean }) {
  let trails: TrailListItem[];
  try {
    trails = await trendingTrails(winter ? "winter" : "summer");
  } catch {
    return null;
  }
  if (!trails.length) return null;
  return (
    <section aria-labelledby="trending-trails" className={styles.trending}>
      <h2 id="trending-trails" className={styles.trendingTitle}>
        {winter ? "Popular winter trails" : "Trending this week"}
      </h2>
      <ul className={styles.trendingRow}>
        {trails.map((trail) => {
          const image = cardImage(trail, winter);
          return (
            <li key={trail.id}>
              <Link href={trailHref(trail)} className={styles.trendingCard}>
                {image ? (
                  // Pre-sized WebP renditions straight from Storage (no optimizer).
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={image.src}
                    srcSet={image.srcSet}
                    sizes="(max-width: 639px) 78vw, (max-width: 1023px) 46vw, 400px"
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className={styles.trendingPhoto}
                  />
                ) : (
                  <span aria-hidden="true" className={styles.trendingPhoto} />
                )}
                <span className={styles.trendingBody}>
                  <span className={styles.trendingName}>{trail.name}</span>
                  <span className={styles.trendingFacts}>{cardFacts(trail, winter)}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Holds the section's place while it streams in, so nothing jumps. */
export function TrendingTrailsFallback() {
  return <div aria-hidden="true" className={`${styles.trending} ${styles.trendingPlaceholder}`} />;
}
