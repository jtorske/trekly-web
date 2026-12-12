"use client";

import type { CSSProperties, SyntheticEvent } from "react";
import { preload } from "react-dom";
import type { HeroSources } from "@/lib/landingPhotos";
import { fallbackSrc, landscapeSizes, pictureSources, preloads, srcSet } from "@/lib/heroPicture";

/**
 * An admin photo as a <picture>: its own AVIF / WebP files straight from
 * Storage (no next/image re-encode), with a portrait crop for tall screens
 * (lib/heroPicture.ts). Laid out like next/image's `fill`.
 */
export default function HeroPicture({
  sources,
  alt,
  hidden,
  first,
  position,
  className,
  style,
  onLoad,
  ...data
}: {
  sources: HeroSources;
  alt: string;
  hidden: boolean;
  /** The visit's first photo: preloaded (no fetchPriority high: the LCP is the hero text). */
  first: boolean;
  /** CSS object-position of the focal point on the photo as shot. */
  position?: string;
  className: string;
  style?: CSSProperties;
  onLoad?: (event: SyntheticEvent<HTMLImageElement>) => void;
  "data-hero-slide"?: string;
}) {
  if (first) {
    for (const p of preloads(sources)) {
      preload(p.href, { as: "image", type: p.type, media: p.media, imageSrcSet: p.srcSet, imageSizes: p.sizes });
    }
  }
  const vars = {
    "--hero-position": position ?? "50% 50%",
    "--hero-position-portrait": sources.portraitPosition,
  } as CSSProperties;
  return (
    <picture>
      {pictureSources(sources).map((s) => (
        <source key={`${s.media ?? "all"}-${s.type}`} media={s.media} type={s.type} srcSet={s.srcSet} sizes={s.sizes} />
      ))}
      <img
        src={fallbackSrc(sources)}
        srcSet={srcSet(sources.landscape, "webp")}
        sizes={landscapeSizes(sources.landscape)}
        alt={alt}
        aria-hidden={hidden || undefined}
        decoding="async"
        {...(first ? {} : { loading: "eager" as const, fetchPriority: "low" as const })}
        className={className}
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", ...vars, ...style }}
        onLoad={onLoad}
        {...data}
      />
    </picture>
  );
}
