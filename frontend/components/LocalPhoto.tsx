"use client";

import type { CSSProperties, SyntheticEvent } from "react";
import { preload as preloadImage } from "react-dom";
import { fileFor, localImageFiles, srcSetOf } from "@/lib/storedImage";

/**
 * A photo from public/images filling its positioned parent (like next/image's
 * `fill`), from the WebP copies made by scripts/image_renditions.py: a srcset,
 * so phones fetch the small file. Never goes through /_next/image.
 */
export default function LocalPhoto({
  src,
  alt,
  sizes,
  preload = false,
  priority = false,
  className,
  style,
  onLoad,
  ...rest
}: {
  src: string;
  alt: string;
  sizes: string;
  /** Preload it (the visit's first hero, a step's photo). */
  preload?: boolean;
  /** Load at high priority (the page's LCP). */
  priority?: boolean;
  className?: string;
  style?: CSSProperties;
  onLoad?: (event: SyntheticEvent<HTMLImageElement>) => void;
  "aria-hidden"?: boolean;
  loading?: "eager" | "lazy";
  fetchPriority?: "high" | "low" | "auto";
  "data-hero-slide"?: string;
}) {
  const files = localImageFiles(src);
  const srcSet = srcSetOf(files);
  const fallback = fileFor(files, 1080);
  if (preload || priority) {
    preloadImage(fallback, { as: "image", imageSrcSet: srcSet, imageSizes: sizes, ...(priority ? { fetchPriority: "high" } : {}) });
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={fallback}
      srcSet={srcSet}
      sizes={sizes}
      alt={alt}
      decoding="async"
      {...(priority ? { fetchPriority: "high" as const } : {})}
      {...rest}
      className={className}
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", ...style }}
      onLoad={onLoad}
    />
  );
}
