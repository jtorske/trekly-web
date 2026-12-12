"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { preload } from "react-dom";
import { fileFor, srcSetOf, trailImageFiles } from "@/lib/storedImage";
import { DEFAULT_TOPO_MAP, TOPO_MAPS } from "@/lib/topoMaps";
import { photoCredit, routeMapCredit, shownTrailImage, trailImageAlt, type ShownTrailImage } from "@/lib/trailPhoto";
import type { TrailPhoto as Photo, TrailRouteMap } from "@/lib/trailsApi";
import styles from "./TrailPhoto.module.css";

const TOPO_STYLE = { "--topo-map": `url(${TOPO_MAPS[DEFAULT_TOPO_MAP].src})` } as CSSProperties;

/**
 * A trail's approved photo; without one, its route map (the stored route on
 * the topo style); without either, the topo fallback (contour lines). The
 * trail name is written over both fallbacks. Each falls through to the next
 * if its image fails to load, so a trail never shows a broken image.
 * `hero` is the trail page banner; `thumb` fills a card. The credit line is
 * a separate component because on cards it has to sit outside the card's link;
 * `onShownChange` says which image is on screen so the credit can follow it.
 */
export default function TrailPhoto({
  photo,
  routeMap,
  name,
  place = null,
  winter = false,
  variant,
  mini = false,
  priority = false,
  onShownChange,
}: {
  photo: Photo | null | undefined;
  routeMap?: TrailRouteMap | null;
  name: string;
  /** The trail's park or region, for the alt text ("Lake Agnes Tea House, Banff National Park: the trail"). */
  place?: string | null;
  /** The photo is the trail's winter photo (alt text says so). */
  winter?: boolean;
  /** Called when the shown image changes ("photo", "map" or null for the topo fallback). */
  onShownChange?: (shown: ShownTrailImage) => void;
  variant: "hero" | "thumb";
  /** A very small thumb: the fallbacks leave out the trail name, which wouldn't fit. */
  mini?: boolean;
  /** Above the fold on first paint (Explore's first cards): load now, at high priority. */
  priority?: boolean;
}) {
  const [failed, setFailed] = useState<readonly string[]>([]);
  const pick = (image: Photo | TrailRouteMap | null | undefined) =>
    image ? (variant === "hero" ? image.hero_url : image.thumb_url) : null;
  const photoUrl = pick(photo);
  const mapUrl = pick(routeMap);
  const kind = shownTrailImage(photo ? photoUrl : null, routeMap ? mapUrl : null, failed);
  const shown =
    kind === "photo" && photo && photoUrl
      ? { url: photoUrl, image: photo, kind }
      : kind === "map" && routeMap && mapUrl
        ? { url: mapUrl, image: routeMap, kind }
        : null;

  useEffect(() => {
    onShownChange?.(kind);
  }, [kind, onShownChange]);

  // The hero is the page's LCP: its stored sizes as a srcset, preloaded at high priority.
  const heroFiles = shown && variant === "hero" ? trailImageFiles({ ...shown.image, hero_url: shown.url }) : null;
  const heroSrcSet = heroFiles ? srcSetOf(heroFiles) : undefined;
  // A ski network map's medium is its phone copy (fewer labels, no legend): wider screens take the full map.
  const heroSizes = shown?.kind === "map" && routeMap?.network ? NETWORK_HERO_SIZES : HERO_SIZES;
  if (heroFiles) {
    preload(fileFor(heroFiles, 1000), { as: "image", imageSrcSet: heroSrcSet, imageSizes: heroSizes, fetchPriority: "high" });
  }

  return (
    <div className={`${styles.frame} ${styles[variant]}`}>
      {shown && variant === "hero" ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element -- stored renditions, never /_next/image */}
          <img
            key={shown.url}
            className={styles.image}
            src={fileFor(heroFiles!, 1000)}
            srcSet={heroSrcSet}
            alt={trailImageAlt(name, shown.kind, shown.kind === "photo" ? photo?.scope : null, place, winter && shown.kind === "photo", shown.kind === "photo" ? photo?.caption : null)}
            width={shown.image.width}
            height={shown.image.height}
            sizes={heroSizes}
            fetchPriority="high"
            decoding="async"
            onError={() => setFailed((list) => [...list, shown.url])}
          />
          {shown.kind === "map" && (
            <div className={`${styles.fallback} ${styles.mapLabel}`} aria-hidden="true">
              {!mini && <span className={styles.fallbackName}>{name}</span>}
            </div>
          )}
        </>
      ) : shown ? (
        <>
          {/* Thumbs stay plain <img>: Storage's 640 px WebP already fits a card. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            key={shown.url}
            className={styles.image}
            src={shown.url}
            alt={trailImageAlt(name, shown.kind, shown.kind === "photo" ? photo?.scope : null, place, winter && shown.kind === "photo", shown.kind === "photo" ? photo?.caption : null)}
            width={shown.image.width}
            height={shown.image.height}
            loading={priority ? "eager" : "lazy"}
            fetchPriority={priority ? "high" : "auto"}
            decoding="async"
            onError={() => setFailed((list) => [...list, shown.url])}
          />
          {shown.kind === "map" && (
            <div className={`${styles.fallback} ${styles.mapLabel}`} aria-hidden="true">
              {!mini && <span className={styles.fallbackName}>{name}</span>}
            </div>
          )}
        </>
      ) : (
        <div className={styles.fallback} style={TOPO_STYLE} aria-hidden="true">
          <div className={styles.contours} />
          {!mini && <span className={styles.fallbackName}>{name}</span>}
        </div>
      )}
    </div>
  );
}

/**
 * How wide the trail page hero shows: the page width up to 48rem
 * (app/trails/page.module.css .wrap). The browser picks the stored size from
 * it. Phones (up to 30rem) are given as 330px so 2x and 3x screens both pick
 * the 1000 px medium, sharp at that size, rather than the 1600 px hero.
 */
const HERO_SIZES = "(max-width: 30rem) 330px, (max-width: 48rem) 100vw, 48rem";
/** A ski network map: phones its medium (phone copy), anything wider the full 1600 px map. */
const NETWORK_HERO_SIZES = "(max-width: 30rem) 330px, 1200px";

/**
 * The photo's credit; `place` (the park, or the region) is named for a photo
 * of the park rather than the trail. With no photo but a route map, the
 * map's data credit (pass `routeMap`).
 */
export function PhotoCredit({
  photo,
  routeMap,
  place,
  className,
}: {
  photo: Photo | null | undefined;
  routeMap?: TrailRouteMap | null;
  place?: string | null;
  className?: string;
}) {
  const credit = photo ? photoCredit(photo, place) : routeMap ? routeMapCredit(routeMap.route_credit) : null;
  if (!credit) return null;
  const classes = `${styles.credit} ${className ?? ""}`;
  return credit.href ? (
    <a className={classes} href={credit.href} title={credit.title ?? undefined} target="_blank" rel="noopener noreferrer">
      {credit.text}
    </a>
  ) : (
    <span className={classes}>{credit.text}</span>
  );
}
