"use client";

import { useEffect, useState, type CSSProperties } from "react";
import Link from "next/link";
import { trailFacts, weatherLine, type CardWeather } from "@/lib/heroTrailCard";
import type { LandingPhoto } from "@/lib/landingPhotos";
import { trailHref } from "@/lib/site";
import { getSnowConditions } from "@/lib/snowConditions";
import { useUnits } from "@/lib/useUnits";
import HeroCredit from "./HeroCredit";
import styles from "./page.module.css";

/** Today's weather at the trailhead, once the page is idle; null until then, or when Open-Meteo can't say. */
function useCardWeather(photo: LandingPhoto, ready: boolean): CardWeather | null {
  const trail = photo.trail;
  const [weather, setWeather] = useState<{ id: string; value: CardWeather | null } | null>(null);
  useEffect(() => {
    if (!ready || !trail) return;
    const controller = new AbortController();
    getSnowConditions(trail, controller.signal)
      .then((value) => setWeather({ id: trail.id, value }))
      .catch(() => {
        if (!controller.signal.aborted) setWeather({ id: trail.id, value: null });
      });
    return () => controller.abort();
  }, [ready, trail]);
  return weather && trail && weather.id === trail.id ? weather.value : null;
}

/**
 * The frosted card at the foot of the hero for the photo on show. Linked to
 * a trail: its park, name, "Easy · 4.8 km · Snowshoe", today's temperature
 * and recent snow (no line when the weather is unknown) and "View trail",
 * the whole card one link. Unlinked: where it is and the photo credit.
 * Nothing for a photo with neither (Jordan's own built-in ones).
 */
export default function HeroTrailCard({
  photo,
  winter,
  ready,
  className = "",
  style,
  hidden = false,
}: {
  photo: LandingPhoto;
  winter: boolean;
  /** The page has settled: the weather may load. */
  ready: boolean;
  className?: string;
  style?: CSSProperties;
  /** The card fading out: inert (out of the tab order and the accessibility tree). */
  hidden?: boolean;
}) {
  const [units] = useUnits();
  const weather = weatherLine(useCardWeather(photo, ready), units);
  const trail = photo.trail;

  if (trail) {
    return (
      <Link
        href={trailHref(trail)}
        className={`${styles.card} ${styles.cardLink} ${className}`}
        style={style}
        inert={hidden}
        data-hero-card={photo.src}
      >
        {trail.park_name && <span className={styles.cardPark}>{trail.park_name}</span>}
        <span className={styles.cardName}>{trail.name}</span>
        <span className={styles.cardFacts}>{trailFacts(trail, winter, units)}</span>
        {weather && <span className={styles.cardWeather}>{weather}</span>}
        <span className={styles.cardCta}>
          View trail <span aria-hidden="true">→</span>
        </span>
      </Link>
    );
  }

  if (!photo.title && !photo.credit) return null;
  return (
    <div className={`${styles.card} ${className}`} style={style} inert={hidden} data-hero-card={photo.src}>
      <HeroCredit photo={photo} inCard />
    </div>
  );
}
