"use client";

import { useEffect, useRef, useState, type CSSProperties, type FocusEvent, type PointerEvent, type ReactNode } from "react";
import LocalPhoto from "@/components/LocalPhoto";
import { DEFAULT_HERO_SETTINGS, type HeroSettings, type LandingPhoto } from "@/lib/landingPhotos";
import { createHeroRotation, heroMode, nextIndex, previousIndex, type HeroRotation } from "@/lib/heroRotation";
import HeroCredit from "./HeroCredit";
import HeroPicture from "./HeroPicture";
import HeroProgress from "./HeroProgress";
import HeroTrailCard from "./HeroTrailCard";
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
 * Arrow keys step through the photos, except while typing (the search box
 * uses them for its suggestions) or with a modifier held.
 */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/**
 * The landing hero: a full-screen photo that is also a real trail. It opens
 * on the photo the server picked for this visit (the page's LCP image), then,
 * once the page is idle, crossfades through the rest of the season's set in
 * order, loading only the next photo shortly before its turn. Story bars at
 * the foot show where it is (click one to jump, arrow keys step); resting
 * the pointer on the bars or the trail card pauses it, as does a hidden tab
 * or the hero being off screen, and it never moves by itself under
 * prefers-reduced-motion (the bars and keys still work). The trail card and
 * the credit always belong to the photo on show.
 */
export default function HeroCarousel({
  photos,
  start,
  settings = DEFAULT_HERO_SETTINGS,
  winter,
  legal,
  children,
}: {
  photos: LandingPhoto[];
  start: number;
  settings?: HeroSettings;
  winter: boolean;
  /** Privacy · Terms, at the foot beside the credit. */
  legal?: ReactNode;
  children: ReactNode;
}) {
  const [shown, setShown] = useState(start);
  const [incoming, setIncoming] = useState<number | null>(null);
  const [leaving, setLeaving] = useState<number | null>(null);
  // The page has settled: the trail card's weather may load.
  const [ready, setReady] = useState(false);
  // The active bar: running or paused, how far it had got, and a counter that
  // restarts its animation from there.
  const [bar, setBar] = useState({ playing: false, elapsed: 0, epoch: 0 });
  const rotation = useRef<HeroRotation | null>(null);
  const shownRef = useRef(start);
  const heroRef = useRef<HTMLDivElement>(null);
  const syncRef = useRef<() => void>(() => {});
  const hoverRef = useRef(false);
  const { intervalMs, fadeMs, rotate } = settings;
  // The side the headline sits on: the photo's own, held while the search
  // has focus (so the box never jumps away from someone typing).
  const wantedSide = photos[shown].textSide ?? "left";
  const [side, setSide] = useState(wantedSide);
  const [fading, setFading] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  // The drift lasts the photo's whole time on screen: fading in, shown, fading out.
  const driftMs = intervalMs + 2 * fadeMs;
  // With rotation off, one photo per visit: no bars, no keys.
  const stepping = rotate && photos.length > 1;

  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const conditions = {
      count: photos.length,
      rotate,
      reducedMotion: motion.matches,
      tabVisible: true,
      onScreen: true,
      hovered: false,
    };
    let fadeTimer: number | undefined;
    let observer: IntersectionObserver | undefined;
    let idle = false;

    const r = createHeroRotation({
      count: rotate ? photos.length : 1,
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
      onChange: () => setBar((b) => ({ playing: r.playing(), elapsed: r.elapsed(), epoch: b.epoch + 1 })),
    });
    rotation.current = r;

    const sync = () => {
      conditions.reducedMotion = motion.matches;
      conditions.tabVisible = document.visibilityState === "visible";
      conditions.hovered = hoverRef.current;
      // Nothing but the first photo loads until the page has settled.
      if (idle && heroMode(conditions) === "rotating") r.play();
      else r.pause();
    };
    syncRef.current = sync;

    const cancelIdle = whenIdle(() => {
      idle = true;
      setReady(true);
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
      r.pause();
      observer?.disconnect();
      rotation.current = null;
      syncRef.current = () => {};
      window.clearTimeout(fadeTimer);
      document.removeEventListener("visibilitychange", sync);
      motion.removeEventListener("change", sync);
    };
  }, [photos, start, intervalMs, fadeMs, rotate]);

  useEffect(() => {
    if (!stepping) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      if (isTyping(event.target)) return;
      const r = rotation.current;
      if (!r) return;
      const from = r.current();
      r.goTo(event.key === "ArrowRight" ? nextIndex(from, photos.length) : previousIndex(from, photos.length));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stepping, photos.length]);

  useEffect(() => {
    if (wantedSide === side) return;
    const lead = stageRef.current;
    let timer: number | undefined;
    const cross = () => {
      if (lead?.querySelector(":focus-within, :focus")) return;
      setFading(true);
      timer = window.setTimeout(() => {
        setSide(wantedSide);
        setFading(false);
      }, 300);
    };
    // Out, across, back in; or, while typing, once focus leaves the column.
    const onFocusOut = () => window.setTimeout(cross, 0);
    lead?.addEventListener("focusout", onFocusOut);
    const start = window.setTimeout(cross, 0);
    return () => {
      lead?.removeEventListener("focusout", onFocusOut);
      window.clearTimeout(start);
      window.clearTimeout(timer);
    };
  }, [wantedSide, side]);

  const hover = (on: boolean) => {
    hoverRef.current = on;
    syncRef.current();
  };
  const hoverProps = {
    onPointerEnter: (event: PointerEvent) => event.pointerType === "mouse" && hover(true),
    onPointerLeave: (event: PointerEvent) => event.pointerType === "mouse" && hover(false),
    onFocus: () => hover(true),
    onBlur: (event: FocusEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) hover(false);
    },
  };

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

      {/* The side fade behind the headline column, crossing over with it. */}
      {(["left", "right"] as const).map((s) => (
        <div
          key={s}
          aria-hidden="true"
          className={`${styles.scrimSide} ${s === "left" ? styles.scrimLeft : styles.scrimRight}`}
          data-on={side === s ? "" : undefined}
          style={{ "--side-fade": `${fadeMs}ms` } as CSSProperties}
        />
      ))}
      <div ref={stageRef} className={styles.stage} data-text-side={side} data-fading={fading ? "" : undefined}>
        {children}
      </div>

      <div className={styles.bottom}>
        {/* The card crossfades with its photo: the old one fades out in the first half, the new one in over the second. */}
        <div className={styles.cardStack} {...hoverProps}>
          {[leaving, shown]
            .filter((index, i, all): index is number => index !== null && all.indexOf(index) === i)
            .map((index) => (
              <HeroTrailCard
                key={photos[index].src}
                photo={photos[index]}
                winter={winter}
                ready={ready}
                hidden={index !== shown}
                className={index === shown ? styles.cardShown : styles.cardLeaving}
                style={{ "--card-fade": `${fadeMs}ms` } as CSSProperties}
              />
            ))}
        </div>
        {stepping && (
          <HeroProgress
            photos={photos}
            shown={shown}
            intervalMs={intervalMs}
            bar={bar}
            onJump={(index) => rotation.current?.goTo(index)}
            {...hoverProps}
          />
        )}
        <div className={styles.meta}>
          {/* A photo linked to a trail credits its photographer here; an unlinked one does in its card. */}
          {photos[shown].trail && <HeroCredit photo={photos[shown]} />}
          {legal}
        </div>
      </div>
    </>
  );
}
