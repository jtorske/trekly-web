/**
 * The landing hero's photos. The admin picks a set per season on
 * /admin/landing-hero (GET /api/landing-hero); a season with no photos there
 * falls back to the built-in pools below. Each visit opens on one photo,
 * picked on the server, and never the same one twice in a row for a
 * returning visitor; the carousel then rotates through the rest.
 */
export interface LandingCredit {
  author: string;
  /** "CC BY-SA 4.0", "All rights reserved". */
  license?: string | null;
  /** The licence's deed. */
  licenseHref?: string | null;
  /** The photo's source page. */
  href?: string | null;
  /** For a photo from another source: the site it came from ("Pexels"), linked to href. */
  site?: string | null;
}

/** One size of an admin photo: WebP always, AVIF when the server could make it. */
export interface HeroRendition {
  w: number;
  h: number;
  webp: string;
  avif: string | null;
}

/** An admin photo's own files (lib/heroPicture.ts picks between them). */
export interface HeroSources {
  /** The photo as shot, smallest first. */
  landscape: HeroRendition[];
  /** 9:16 crops around the focal point, for portrait screens. */
  portrait: HeroRendition[];
  /** The focal point inside the portrait crop, as CSS object-position. */
  portraitPosition: string;
}

/**
 * The trail a hero photo shows (linked on /admin/landing-hero): what the
 * landing page's trail card says, and where to read today's weather.
 */
export interface HeroTrail {
  id: string;
  slug: string;
  name: string;
  park_name: string | null;
  terrain: "easy" | "moderate" | "difficult" | "extreme";
  distance_km: number | null;
  route_type: string | null;
  typical_duration_nights: number | null;
  /** Any of winter_hike, snowshoe, xc_ski. */
  winter_activities: string[];
  /** Set when only part of the trail is a winter route. */
  winter_route_ends: string | null;
  latitude: number | null;
  longitude: number | null;
  max_elevation_m: number | null;
  trailhead: { latitude: number; longitude: number; elevation_m: number | null } | null;
}

export interface LandingPhoto {
  /** Image URL (Supabase Storage, or a path under public/). Also what the "last photo" cookie stores. */
  src: string;
  width?: number;
  height?: number;
  /** CSS object-position: the focal point, so phones crop around it. */
  position?: string;
  /** Empty for a purely decorative photo. */
  alt?: string;
  /** Where it is, shown subtly with the credit: "Emerald Lake, Yoho". */
  title?: string | null;
  /** Shown in small text under the hero; none for Jordan's own built-in photos. */
  credit?: LandingCredit | null;
  /** Admin photos' AVIF / WebP renditions; without them, the public/images WebP copies (components/LocalPhoto). */
  sources?: HeroSources | null;
  /** The trail it shows, for the trail card; none for an unlinked photo. */
  trail?: HeroTrail | null;
  /** The side the headline sits on (desktop): the photo's darker half. Left when unset. */
  textSide?: "left" | "right";
}

export interface HeroSettings {
  intervalMs: number;
  /** The crossfade's length. */
  fadeMs: number;
  /** Off: one photo per visit, no rotation. */
  rotate: boolean;
}

export const DEFAULT_HERO_SETTINGS: HeroSettings = { intervalMs: 7000, fadeMs: 1000, rotate: true };

export const LANDING_PHOTOS: LandingPhoto[] = [
  { src: "/images/IMG_9031.jpeg" },
  { src: "/images/IMG_8988.jpeg" },
  { src: "/images/IMG_8873.jpeg" },
  { src: "/images/IMG_9332.jpeg" },
  { src: "/images/IMG_9336.jpeg" },
];

/**
 * Winter's built-in pool (Nov 15 - Apr 15, by app/season.py through GET
 * /api/season): Wikimedia Commons photos under Creative Commons licences,
 * resized and re-encoded as WebP. The same three are the admin set's seed
 * (backend/scripts/landing_hero_seed.py).
 */
export const WINTER_LANDING_PHOTOS: LandingPhoto[] = [
  {
    src: "/images/winter-emerald-lake-dusk.webp",
    title: "Emerald Lake, Yoho",
    credit: {
      author: "JLRPHOTO",
      license: "CC BY-SA 4.0",
      licenseHref: "https://creativecommons.org/licenses/by-sa/4.0/",
      href: "https://commons.wikimedia.org/wiki/File:Emerald_Lake_Yoho_Winter_BC.jpg",
    },
  },
  {
    src: "/images/winter-lake-louise.webp",
    title: "Lake Louise, Banff",
    credit: {
      author: "Jack Borno",
      license: "CC BY-SA 3.0",
      licenseHref: "https://creativecommons.org/licenses/by-sa/3.0/",
      href: "https://commons.wikimedia.org/wiki/File:Lake_Louise_Winter_-_panoramio.jpg",
    },
  },
  {
    src: "/images/winter-emerald-lake-ice.webp",
    position: "center 65%",
    title: "Emerald Lake, Yoho",
    credit: {
      author: "Natulive Canada",
      license: "CC BY-SA 4.0",
      licenseHref: "https://creativecommons.org/licenses/by-sa/4.0/",
      href: "https://commons.wikimedia.org/wiki/File:Emerald_Lake_in_Winter.jpg",
    },
  },
];

/** The built-in pool for the season (summer when the season isn't known). */
export function landingPhotosFor(season: "summer" | "winter" | null): LandingPhoto[] {
  return season === "winter" ? WINTER_LANDING_PHOTOS : LANDING_PHOTOS;
}

// ---------------------------------------------------------------- admin sets

/** GET /api/landing-hero (backend app/routers/landing_hero.py). */
export interface ApiHeroImage {
  id: string;
  url: string;
  medium_url: string;
  small_url: string;
  width: number;
  height: number;
  focal_x: number;
  focal_y: number;
  title: string | null;
  author: string;
  license: string;
  license_url: string | null;
  source_url: string | null;
  /** "commons", "openverse", "owner" or "external" (an upload from another source). */
  source?: string;
  alt: string;
  /** Null for photos made before the AVIF renditions. */
  sources?: {
    landscape: HeroRendition[];
    portrait: HeroRendition[];
    portrait_x: number;
    portrait_y: number;
  } | null;
  /** The linked trail (GET /api/landing-hero); null when none, or it was retired. */
  trail?: HeroTrail | null;
  /** "left" (default) or "right". */
  text_side?: string;
}

export interface ApiHeroSettings {
  interval_ms: number;
  transition: string;
  transition_ms: number;
  rotate: boolean;
}

export interface ApiHeroSet {
  settings: ApiHeroSettings;
  images: ApiHeroImage[];
}

export interface ApiHeroSets {
  winter: ApiHeroSet;
  summer: ApiHeroSet;
}

export const MAX_HERO_PHOTOS = 8;

/** "50% 65%": a focal point (percent across, down) as CSS object-position. */
export function focalPosition(x: number, y: number): string {
  const clamp = (n: number) => Math.round(Math.min(100, Math.max(0, Number.isFinite(n) ? n : 50)) * 10) / 10;
  return `${clamp(x)}% ${clamp(y)}%`;
}

export function httpUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}

export function photoFromApi(image: ApiHeroImage): LandingPhoto {
  return {
    src: image.url,
    width: image.width,
    height: image.height,
    position: focalPosition(image.focal_x, image.focal_y),
    alt: image.alt,
    title: image.title,
    credit: {
      author: image.author,
      license: image.license,
      licenseHref: httpUrl(image.license_url),
      href: httpUrl(image.source_url),
      site: image.source === "external" ? sourceSite(image.source_url) : null,
    },
    sources: sourcesFromApi(image.sources),
    trail: image.trail?.slug && image.trail.name ? image.trail : null,
    textSide: image.text_side === "right" ? "right" : "left",
  };
}

function sourcesFromApi(sources: ApiHeroImage["sources"]): HeroSources | null {
  const usable = (list: HeroRendition[] | undefined) =>
    (list ?? []).filter((r) => httpUrl(r.webp) && r.w > 0).map((r) => ({ ...r, avif: httpUrl(r.avif) }))
      .sort((a, b) => a.w - b.w);
  const landscape = usable(sources?.landscape);
  if (!sources || landscape.length === 0) return null;
  return {
    landscape,
    portrait: usable(sources.portrait),
    portraitPosition: focalPosition(sources.portrait_x, sources.portrait_y),
  };
}

const KNOWN_SITES: [string, string][] = [
  ["pexels.com", "Pexels"],
  ["unsplash.com", "Unsplash"],
  ["pixabay.com", "Pixabay"],
  ["flickr.com", "Flickr"],
  ["wikimedia.org", "Wikimedia Commons"],
  ["openverse.org", "Openverse"],
  ["500px.com", "500px"],
  ["instagram.com", "Instagram"],
];

/** The site a photo came from, by its page's host: "Pexels", else the bare host ("example.com"). */
export function sourceSite(url: string | null | undefined): string | null {
  const href = httpUrl(url);
  if (!href) return null;
  const host = new URL(href).hostname.toLowerCase().replace(/^www\./, "");
  const known = KNOWN_SITES.find(([domain]) => host === domain || host.endsWith(`.${domain}`));
  return known ? known[1] : host;
}

export function settingsFromApi(settings: ApiHeroSettings | null | undefined): HeroSettings {
  if (!settings) return DEFAULT_HERO_SETTINGS;
  return { intervalMs: settings.interval_ms, fadeMs: settings.transition_ms, rotate: settings.rotate };
}

export interface HeroSet {
  photos: LandingPhoto[];
  settings: HeroSettings;
  /** "admin": the season's set from /admin/landing-hero; "built-in": the fallback pool. */
  from: "admin" | "built-in";
}

/**
 * The hero for the season: the admin's set (its own photos plus the
 * both-season ones; the API already orders and caps them), or the built-in
 * pool when that's empty or the API couldn't be reached.
 */
export function heroSetFor(season: "summer" | "winter" | null, sets: ApiHeroSets | null): HeroSet {
  const set = sets?.[season === "winter" ? "winter" : "summer"];
  const photos = (set?.images ?? []).slice(0, MAX_HERO_PHOTOS).map(photoFromApi);
  if (photos.length === 0) {
    return { photos: landingPhotosFor(season), settings: DEFAULT_HERO_SETTINGS, from: "built-in" };
  }
  return { photos, settings: settingsFromApi(set?.settings), from: "admin" };
}

export interface CreditLine {
  /** "Emerald Lake, Yoho", shown quietly first. */
  place: string | null;
  author: string | null;
  authorHref: string | null;
  /** "on Pexels": photos from another source name the site, linked to the photo's page. */
  site: string | null;
  siteHref: string | null;
  license: string | null;
  licenseHref: string | null;
}

/**
 * What the line under the hero says for a photo: place, then "Photo:
 * author, licence" (or "Photo: author on Site, licence" for a photo from
 * another source), each linked when there's a safe link. Null for a photo
 * with neither (Jordan's own built-in ones).
 */
export function creditLine(photo: LandingPhoto): CreditLine | null {
  const place = photo.title?.trim() || null;
  const author = photo.credit?.author.trim() || null;
  if (!place && !author) return null;
  const href = author ? httpUrl(photo.credit?.href) : null;
  const site = author && href ? photo.credit?.site?.trim() || null : null;
  return {
    place,
    author,
    authorHref: site ? null : href,
    site,
    siteHref: site ? href : null,
    license: author ? photo.credit?.license?.trim() || null : null,
    licenseHref: author ? httpUrl(photo.credit?.licenseHref) : null,
  };
}

/** Remembers the last hero photo so the next visit shows a different one. */
export const LANDING_PHOTO_COOKIE = "trekly_hero";

/**
 * A random photo from the pool, other than the one shown last time (when
 * there's another to choose from).
 */
export function pickLandingPhoto(
  photos: LandingPhoto[],
  lastSrc: string | undefined,
  random: () => number = Math.random,
): LandingPhoto {
  const others = photos.filter((photo) => photo.src !== lastSrc);
  const pool = others.length > 0 ? others : photos;
  return pool[Math.min(Math.floor(random() * pool.length), pool.length - 1)];
}
