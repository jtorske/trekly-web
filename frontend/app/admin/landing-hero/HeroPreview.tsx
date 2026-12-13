"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, Search } from "lucide-react";
import HeroCredit from "@/app/landing/HeroCredit";
import HeroTrailCard from "@/app/landing/HeroTrailCard";
import type { LandingPhoto } from "@/lib/landingPhotos";
import type { Viewport } from "@/lib/heroContrast";
import styles from "./page.module.css";

/**
 * The landing hero drawn at its real size (1440 x 900, or 390 x 844 on a
 * phone) and scaled down to fit: the photo cropped around its focal point,
 * the page's shade, the headline column, the navbar's links, the trail card,
 * the story bars and the credit, so readability can be judged.
 */
export default function HeroPreview({
  photo,
  viewport,
  scrimBackground,
  variant,
  side = "left",
  winter,
}: {
  photo: LandingPhoto;
  viewport: Viewport;
  /** The landing page's shade at this size, as the page draws it (lib/heroContrast). */
  scrimBackground: string;
  variant: "desktop" | "phone";
  /** The headline's side (desktop). */
  side?: "left" | "right";
  winter: boolean;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.25);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const measure = () => setScale(element.clientWidth / viewport.width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [viewport.width]);

  return (
    <figure className={styles.previewFigure}>
      <div
        ref={frame}
        className={styles.previewFrame}
        style={{ aspectRatio: `${viewport.width} / ${viewport.height}` }}
        aria-hidden="true"
        inert
      >
        <div
          className={`${styles.previewHero} ${variant === "phone" ? styles.previewPhone : side === "right" ? styles.previewRight : ""}`}
          style={{ width: viewport.width, height: viewport.height, transform: `scale(${scale})` }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- a scaled mock, not a page image */}
          <img src={photo.src} alt="" className={styles.previewImage} style={{ objectPosition: photo.position }} />
          <div className={styles.previewScrim} style={{ background: scrimBackground }} />
          <div className={styles.previewNav}>
            <span>Explore</span>
            <span>Log in</span>
          </div>
          <div className={styles.previewContent}>
            <p className={styles.previewHeadline}>{winter ? "Find your winter trail" : "Find your next trail"}</p>
            <div className={styles.previewSearch}>
              <Search size={20} />
              <span>Search by trail, park or town</span>
              <b>
                <ArrowRight size={20} />
              </b>
            </div>
            <p className={styles.previewMapLink}>Explore the map →</p>
          </div>
          <div className={styles.previewBottom}>
            <div className={styles.previewCard}>
              <HeroTrailCard photo={photo} winter={winter} ready={false} />
            </div>
            <div className={styles.previewBars}>
              <i data-done="" />
              <i />
              <i />
            </div>
            <div className={styles.previewMeta}>
              {photo.trail && <HeroCredit photo={photo} />}
              <span>Privacy · Terms</span>
            </div>
          </div>
        </div>
      </div>
      <figcaption className={styles.previewCaption}>
        {variant === "desktop" ? "Desktop" : "Phone"} · {viewport.width} × {viewport.height}
      </figcaption>
    </figure>
  );
}
