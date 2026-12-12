/**
 * Server-rendered pieces of the park, province and collection pages (and the
 * trail page's related trails): breadcrumbs, trail cards, link chips.
 * Plain HTML: no client JavaScript.
 */
import Link from "next/link";
import type { Collection } from "@/lib/hubs";
import { trailHref } from "@/lib/site";
import { TERRAIN_LABELS } from "@/lib/terrain";
import { formatDistance, formatElevation, formatWholeDistance } from "@/lib/units";
import type { TrailListItem } from "@/lib/trailsApi";
import { seasonPhoto, seasonRouteMap } from "@/lib/trailPhoto";
import { type Crumb, trailImageAlt, trailSummaryLine } from "@/lib/trailSeo";
import styles from "./hubs.module.css";

export function Breadcrumbs({ crumbs }: { crumbs: Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className={styles.crumbs}>
      <ol>
        {crumbs.map((crumb, i) => (
          <li key={crumb.href}>
            {i === crumbs.length - 1 ? (
              <span aria-current="page">{crumb.name}</span>
            ) : (
              <Link href={crumb.href}>{crumb.name}</Link>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

const DOG_LABELS = { on_leash: "Dogs on leash", not_allowed: "No dogs" } as const;

function thumb(trail: TrailListItem, winter: boolean): { src: string; alt: string } | null {
  // In winter, the trail's approved snow photo when it has one.
  const photo = seasonPhoto(trail, winter);
  if (photo?.thumb_url) return { src: photo.thumb_url, alt: trailImageAlt(trail, "photo", photo.scope) };
  // In winter, a winter-listed trail's map in its winter colours (or none).
  const map = seasonRouteMap(trail, winter);
  if (map?.thumb_url) return { src: map.thumb_url, alt: trailImageAlt(trail, "map", null) };
  return null;
}

export function TrailCard({
  trail,
  note,
  showPlace = true,
  winter = false,
}: {
  trail: TrailListItem;
  note?: string;
  showPlace?: boolean;
  /** Winter: the trail's winter photo when it has one. */
  winter?: boolean;
}) {
  const image = thumb(trail, winter);
  const gain = trail.elevation_gain_m ? `${formatElevation(trail.elevation_gain_m, "metric")} gain` : null;
  const dogs = trail.dog_policy && trail.dog_policy !== "unknown" ? DOG_LABELS[trail.dog_policy] : null;
  const place = showPlace ? trail.park_name || trail.region.split(",")[0] : null;
  return (
    <Link href={trailHref(trail)} className={styles.card}>
      {image ? (
        // Storage's 640 px thumb as it is (never /_next/image). A park page lists
        // dozens, so they load lazily, as they scroll near.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={image.src} alt={image.alt} width={84} height={84} loading="lazy" decoding="async" className={styles.thumb} />
      ) : (
        <span aria-hidden="true" className={styles.thumb} />
      )}
      <span className={styles.cardBody}>
        <span className={styles.cardName}>{trail.name}</span>
        <span className={styles.cardMeta}>
          {[trailSummaryLine(trail), gain, dogs, place, note].filter(Boolean).join(" · ")}
        </span>
      </span>
    </Link>
  );
}

/**
 * The landing page's card: the photo on top (16:10), the name, then two short
 * lines, "Easy · 11.1 km · 411 m gain" and the park. Nothing is cut off: long
 * names wrap, and a row of these stretches to its tallest card.
 */
export function StackedTrailCard({ trail, winter = false }: { trail: TrailListItem; winter?: boolean }) {
  const image = thumb(trail, winter);
  // A partial winter route: the summer distance and gain would mislead.
  const partialWinter = winter && Boolean(trail.winter_route_ends);
  const facts = [
    TERRAIN_LABELS[trail.terrain],
    partialWinter ? "Shorter winter route" : trail.distance_km ? formatDistance(trail.distance_km, "metric") : null,
    !partialWinter && trail.elevation_gain_m ? `${formatElevation(trail.elevation_gain_m, "metric")} gain` : null,
  ].filter(Boolean);
  const place = trail.park_name || trail.region.split(",")[0];
  return (
    <Link href={trailHref(trail)} className={styles.stacked}>
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element -- Storage's 640 px thumb, never /_next/image
        <img
          src={image.src}
          alt={image.alt}
          width={320}
          height={200}
          loading="lazy"
          decoding="async"
          className={styles.stackedPhoto}
        />
      ) : (
        <span aria-hidden="true" className={styles.stackedPhoto} />
      )}
      <span className={styles.stackedBody}>
        <span className={styles.cardName}>{trail.name}</span>
        <span className={styles.stackedLine}>{facts.join(" · ")}</span>
        {place && <span className={styles.stackedLine}>{place}</span>}
      </span>
    </Link>
  );
}

export function TrailCards({ trails, notes, showPlace }: { trails: TrailListItem[]; notes?: Map<string, string>; showPlace?: boolean }) {
  return (
    <ul className={styles.cards}>
      {trails.map((trail) => (
        <li key={trail.id}>
          <TrailCard trail={trail} note={notes?.get(trail.id)} showPlace={showPlace} />
        </li>
      ))}
    </ul>
  );
}

export function CollectionChips({ collections }: { collections: Collection[] }) {
  if (!collections.length) return null;
  return (
    <ul className={styles.chips}>
      {collections.map((c) => (
        <li key={c.slug}>
          <Link href={c.href} className={styles.chip}>
            {c.heading} ({c.trails.length})
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function LinkChips({ links }: { links: { href: string; label: string }[] }) {
  if (!links.length) return null;
  return (
    <ul className={styles.chips}>
      {links.map((link) => (
        <li key={link.href}>
          <Link href={link.href} className={styles.chip}>
            {link.label}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** "12 km away" for nearby trail cards. */
export function awayLabel(km: number): string {
  return km < 1 ? `under ${formatWholeDistance(1, "metric")} away` : `${formatWholeDistance(km, "metric")} away`;
}
