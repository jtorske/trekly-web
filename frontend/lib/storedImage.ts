import local from "./localImages.generated.json" with { type: "json" };

/**
 * Images are served as stored, never through Vercel's image optimizer
 * (/_next/image): trail photos and route maps from their Storage renditions,
 * the photos in public/images from the WebP copies made by
 * scripts/image_renditions.py. A srcset across the stored sizes lets phones
 * fetch small files and desktops larger ones.
 */
export type StoredFile = { url: string; width: number };

/** Trail photo / route map renditions (backend app/trail_photos.py, scripts/route_maps.py). */
export const THUMB_WIDTH = 640;
export const MEDIUM_WIDTH = 1000;

/** "a.webp 640w, b.webp 1000w": duplicates and empty URLs dropped, narrowest first. */
export function srcSetOf(files: StoredFile[]): string {
  const seen = new Set<string>();
  return [...files]
    .filter((f) => f.url && f.width > 0)
    .sort((a, b) => a.width - b.width)
    .filter((f) => (seen.has(f.url) ? false : (seen.add(f.url), true)))
    .map((f) => `${f.url} ${f.width}w`)
    .join(", ");
}

/** The narrowest file at least `width` wide, else the widest: a plain src for browsers without srcset. */
export function fileFor(files: StoredFile[], width: number): string {
  const sorted = [...files].filter((f) => f.url).sort((a, b) => a.width - b.width);
  return (sorted.find((f) => f.width >= width) ?? sorted[sorted.length - 1])?.url ?? "";
}

/**
 * A trail photo's or route map's stored sizes: thumb (640), medium (1000,
 * absent when the hero is that narrow) and hero (its own width).
 */
export function trailImageFiles(image: {
  hero_url: string;
  medium_url?: string | null;
  thumb_url?: string | null;
  width: number;
}): StoredFile[] {
  const files: StoredFile[] = [];
  if (image.thumb_url) files.push({ url: image.thumb_url, width: Math.min(THUMB_WIDTH, image.width) });
  if (image.medium_url && image.width > MEDIUM_WIDTH) files.push({ url: image.medium_url, width: MEDIUM_WIDTH });
  files.push({ url: image.hero_url, width: image.width });
  return files;
}

const LOCAL = local as Record<string, { url: string; width: number; height: number }[]>;

/** A public/images photo's WebP copies; the original alone if none were made. */
export function localImageFiles(src: string): StoredFile[] {
  return LOCAL[src]?.map(({ url, width }) => ({ url, width })) ?? [{ url: src, width: 1920 }];
}
