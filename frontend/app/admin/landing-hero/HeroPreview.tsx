"use client";

import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import HeroCredit from "@/app/landing/HeroCredit";
import type { LandingPhoto } from "@/lib/landingPhotos";
import { scrimGradient, type Scrim, type Viewport } from "@/lib/heroContrast";
import styles from "./page.module.css";

/**
 * The landing hero drawn at its real size (1440 x 900, or 390 x 602 on a phone) and
 * scaled down to fit: the photo cropped around its focal point, the scrim,
 * the headline, search box and credit on top, so readability can be judged.
 */
export default function HeroPreview({
  photo,
  viewport,
  scrim,
  variant,
  winter,
}: {
  photo: LandingPhoto;
  viewport: Viewport;
  /** The landing page's scrim at this size (lib/heroContrast). */
  scrim: Scrim;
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
          <div className={styles.previewScrim} style={{ background: scrimGradient(scrim) }} />
          <div className={styles.previewContent}>
            <p className={styles.previewHeadline}>{winter ? "Winter trails are waiting" : "Your next trail is waiting"}</p>
            <p className={styles.previewSubtext}>
              {winter
                ? "Snowshoe routes, winter walks and groomed ski trails from the parks' own winter lists. Check conditions and pack the right gear."
                : "Trekly finds Canada's best hikes, from day trips to multi-night routes. Check backcountry campsites, plan your trip and pack the right gear."}
            </p>
            <div className={styles.previewSearch}>
              <span>
                <Search size={18} /> Search trails
              </span>
              <b>Search</b>
            </div>
          </div>
          <div className={styles.previewCredit}>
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
