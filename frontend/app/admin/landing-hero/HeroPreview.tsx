"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, Search } from "lucide-react";
import HeroCredit from "@/app/landing/HeroCredit";
import type { LandingPhoto } from "@/lib/landingPhotos";
import type { Viewport } from "@/lib/heroContrast";
import styles from "./page.module.css";

/**
 * The landing hero drawn at its real size (1440 x 900, or 390 x 844 on a phone) and
 * scaled down to fit: the photo cropped around its focal point, the scrim,
 * the headline, search box and credit on top, so readability can be judged.
 */
export default function HeroPreview({
  photo,
  viewport,
  scrimBackground,
  variant,
  winter,
}: {
  photo: LandingPhoto;
  viewport: Viewport;
  /** The landing page's scrim at this size, as the page draws it: edge fades plus the radial headline shade (lib/heroContrast). */
  scrimBackground: string;
  variant: "desktop" | "phone";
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
      >
        <div
          className={`${styles.previewHero} ${variant === "phone" ? styles.previewPhone : ""}`}
          style={{ width: viewport.width, height: viewport.height, transform: `scale(${scale})` }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- a scaled mock, not a page image */}
          <img src={photo.src} alt="" className={styles.previewImage} style={{ objectPosition: photo.position }} />
          <div className={styles.previewScrim} style={{ background: scrimBackground }} />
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
          <div className={styles.previewFoot}>
            <span>Privacy · Terms</span>
            <HeroCredit photo={photo} />
          </div>
        </div>
      </div>
      <figcaption className={styles.previewCaption}>
        {variant === "desktop" ? "Desktop" : "Phone"} · {viewport.width} × {viewport.height}
      </figcaption>
    </figure>
  );
}
