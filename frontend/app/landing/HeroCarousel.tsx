"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import LocalPhoto from "@/components/LocalPhoto";
import { DEFAULT_HERO_SETTINGS, type HeroSettings, type LandingPhoto } from "@/lib/landingPhotos";
import { createHeroRotation, heroMode, type HeroRotation } from "@/lib/heroRotation";
import HeroCredit from "./HeroCredit";
import HeroPicture from "./HeroPicture";
import RememberPhoto from "./RememberPhoto";
import styles from "./page.module.css";

/**
 * Where each photo's slow zoom (1.00 to 1.06 over its turn, .slideShown in
 * page.module.css) is anchored: the photo drifts away from this point, so
 * the direction changes from one photo to the next.
 */
const DRIFT_ORIGINS = ["30% 40%", "70% 60%", "65% 30%", "35% 70%", "50% 35%", "40% 55%", "75% 45%", "25% 50%"];

/** Runs `callback` once the browser is idle after the page has loaded. */
function whenIdle(callback: () => void): () => void {
  let idle: number | undefined;
  let timer: number | undefined;
  const schedule = () => {
    if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(callback, { timeout: 4000 });
    else timer = window.setTimeout(callback, 1500);
  };
  if (document.readyState === "complete") schedule();
  else window.addEventListener("load", schedule, { once: true });
  return () => {
    window.removeEventListener("load", schedule);
    if (idle !== undefined) window.cancelIdleCallback(idle);
    window.clearTimeout(timer);
  };
}

/**
 * The landing hero's backdrop. It opens on the photo the server picked for
 * this visit (the page's LCP image), then, once the page is idle, crossfades
 * through the rest of the season's set, loading only the next photo shortly
 * before its turn. It holds still while the tab is hidden or the hero is off
 * screen, and never moves under prefers-reduced-motion. The credit line
 * (in the foot, beside `legal`) always belongs to the photo on show.
 */
export default function HeroCarousel({
  photos,
  start,
  settings = DEFAULT_HERO_SETTINGS,
  legal,
  children,
}: {
  photos: LandingPhoto[];
  start: number;
  settings?: HeroSettings;
  /** The foot's left side (Privacy · Terms); the photo credit takes the right. */
  legal?: ReactNode;
  children: ReactNode;
}) {
  const [shown, setShown] = useState(start);
  const [incoming, setIncoming] = useState<number | null>(null);
  const [leaving, setLeaving] = useState<number | null>(null);
  const rotation = useRef<HeroRotation | null>(null);
  const shownRef = useRef(start);
  const heroRef = useRef<HTMLDivElement>(null);
  const { intervalMs, fadeMs, rotate } = settings;
  // The drift lasts the photo's whole time on screen: fading in, shown, fading out.
  const driftMs = intervalMs + 2 * fadeMs;

  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const conditions = { count: photos.length, rotate, reducedMotion: motion.matches, tabVisible: true, onScreen: true };
    if (heroMode(conditions) === "still") return;

    let fadeTimer: number | undefined;
    let r: HeroRotation | null = null;
    let observer: IntersectionObserver | undefined;

    const sync = () => {
      conditions.reducedMotion = motion.matches;
      conditions.tabVisible = document.visibilityState === "visible";
      if (!r) return;
      if (heroMode(conditions) === "rotating") r.play();
      else r.pause();
    };

    // Nothing but the first photo loads until the page has settled.
    const cancelIdle = whenIdle(() => {
      r = createHeroRotation({
        count: photos.length,
        start,
        intervalMs,
        onPreload: (index) => setIncoming(index),
        onShow: (index) => {
          setLeaving(shownRef.current);
          shownRef.current = index;
          setShown(index);
          setIncoming(null);
          window.clearTimeout(fadeTimer);
          fadeTimer = window.setTimeout(() => setLeaving(null), fadeMs);
        },
      });
      rotation.current = r;
      if (heroRef.current && "IntersectionObserver" in window) {
        observer = new IntersectionObserver(([entry]) => {
          conditions.onScreen = entry.isIntersecting;
          sync();
        });
        observer.observe(heroRef.current);
      }
      sync();
    });

    document.addEventListener("visibilitychange", sync);
    motion.addEventListener("change", sync);
    return () => {
      cancelIdle();
      r?.pause();
      observer?.disconnect();
      rotation.current = null;
      window.clearTimeout(fadeTimer);
      document.removeEventListener("visibilitychange", sync);
      motion.removeEventListener("change", sync);
    };
  }, [photos, start, intervalMs, fadeMs, rotate]);

  // Below: the photo fading out. On top: the one on show (fading in when it
  // has just arrived). Mounted but invisible: the next one, loading.
  const slides = [leaving, shown, incoming].filter(
    (index, i, all): index is number => index !== null && all.indexOf(index) === i,
  );

  return (
    <>
      <div ref={heroRef} className={styles.backdropContainer}>
        {slides.map((index) => {
          const photo = photos[index];
          const isStart = index === start;
          const isShown = index === shown;
          const state = isShown ? styles.slideShown : index === leaving ? styles.slideLeaving : "";
          // Only the photo on show is described; the rest are hidden layers.
          const described = isShown && Boolean(photo.alt);
          const slideState = isShown ? "shown" : index === leaving ? "leaving" : "next";
          const onLoad = index === incoming ? () => rotation.current?.loaded(index) : undefined;
          if (photo.sources) {
            // Admin photos: their own AVIF / WebP files, with a portrait crop for tall screens.
            return (
              <HeroPicture
                key={photo.src}
                sources={photo.sources}
                alt={described ? photo.alt! : ""}
                hidden={!described}
                first={isStart}
                position={photo.position}
                className={`${styles.backdrop} ${styles.art} ${styles.slide} ${state}`}
                style={{
                  transitionDuration: `${fadeMs}ms`,
                  animationDuration: `${driftMs}ms`,
                  transformOrigin: DRIFT_ORIGINS[index % DRIFT_ORIGINS.length],
                }}
                data-hero-slide={slideState}
                onLoad={onLoad}
              />
            );
          }
          return (
            <LocalPhoto
              key={photo.src}
              src={photo.src}
              alt={described ? photo.alt! : ""}
              aria-hidden={described ? undefined : true}
              sizes="100vw"
              // Only the server's pick is preloaded; the rest load one at a
              // time, near their turn. No fetchPriority="high": the page's LCP
              // is the hero text, and a high-priority photo competes with the
              // fonts and CSS it needs (Lighthouse mobile A/B, 2026-12-03: LCP
              // 4.46 s with preload only, 5.27 s with high priority).
              {...(isStart
                ? { preload: true }
                : { loading: "eager" as const, fetchPriority: "low" as const })}
              className={`${styles.backdrop} ${styles.slide} ${state}`}
              style={{
                ...(photo.position ? { objectPosition: photo.position } : {}),
                transitionDuration: `${fadeMs}ms`,
                animationDuration: `${driftMs}ms`,
                transformOrigin: DRIFT_ORIGINS[index % DRIFT_ORIGINS.length],
              }}
              data-hero-slide={slideState}
              onLoad={onLoad}
            />
          );
        })}
      </div>
      <RememberPhoto src={photos[shown].src} />

      {children}

      <footer className={styles.foot}>
        {legal}
        <HeroCredit photo={photos[shown]} />
      </footer>
    </>
  );
}
