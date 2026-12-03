/** Pure helpers for /admin/landing-hero's list (kept free of the API client so tests can import them). */
import type { AdminHeroImage, HeroSeason } from "./landingHeroAdminApi";

/** A season tab's photos: its own and the both-season ones, in rotation order. */
export function tabImages(images: AdminHeroImage[], season: HeroSeason): AdminHeroImage[] {
  return images
    .filter((image) => image.season === season || image.season === "all")
    .sort((a, b) => a.sort_order - b.sort_order || (a.created_at ?? "").localeCompare(b.created_at ?? ""));
}

/** `ids` with the one at `from` moved to `to` (drag and drop, or the arrow buttons). */
export function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return items;
  const next = items.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}
