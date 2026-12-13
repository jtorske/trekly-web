import { API_BASE, ApiError, apiFetch } from "./api";
import type { OwnLicense } from "./heroCredit";
import type { ApiHeroImage, ApiHeroSettings } from "./landingPhotos";
import { getSupabaseClient } from "./supabaseClient";

export { moveItem, tabImages } from "./landingHeroList";
export { CREDIT_LICENSES, licenseOption, type CreditLicense, type OwnLicense } from "./heroCredit";

/**
 * /admin/landing-hero's API (backend app/routers/landing_hero.py). The
 * backend checks the admin on every call; after each change the landing
 * page's cache is refreshed (app/api/landing-hero/revalidate), so the live
 * hero updates on the next visit.
 */

export type HeroSeason = "winter" | "summer";
export type ImageSeason = HeroSeason | "all";

export const OWN_LICENSES: { value: OwnLicense; label: string }[] = [
  { value: "all-rights-reserved", label: "All rights reserved" },
  { value: "cc-by-4.0", label: "CC BY 4.0" },
  { value: "cc-by-sa-4.0", label: "CC BY-SA 4.0" },
  { value: "cc0", label: "CC0 (public domain)" },
];

/** A photo from another source, as the upload sends it. */
export interface ExternalCredit {
  author: string;
  license_name: string;
  license_url: string;
  source_url: string;
}

export interface AdminHeroImage extends ApiHeroImage {
  /** The linked trail's id, kept even when that trail is retired (then `trail` is null). */
  trail_id: string | null;
  season: ImageSeason;
  source: "commons" | "openverse" | "owner" | "external";
  active: boolean;
  sort_order: number;
  created_at: string | null;
}

export interface AdminHeroState {
  images: AdminHeroImage[];
  settings: Record<HeroSeason, ApiHeroSettings>;
  max_per_season: number;
}

export interface HeroCandidate {
  id: string;
  source: string;
  origin: string | null;
  title: string;
  preview_url: string | null;
  width: number;
  height: number;
  author: string;
  license: string;
  license_url: string | null;
  source_url: string | null;
  /** Why it can't be added (licence, size, credit), or null. */
  problem: string | null;
  approved?: boolean;
}

export interface QueueTrail {
  trail_id: string;
  trail_name: string;
  decision: string | null;
  candidates: HeroCandidate[];
}

export interface ImageChanges {
  alt_text?: string;
  title?: string | null;
  focal_x?: number;
  focal_y?: number;
  active?: boolean;
  season?: ImageSeason;
  /** Uploads only: my own photo, or one from another source. */
  source?: "owner" | "external";
  author?: string;
  license?: string;
  license_url?: string | null;
  source_url?: string | null;
  /** The trail the photo shows (the landing page's trail card); null unlinks it. */
  trail_id?: string | null;
  /** The side the headline sits on (desktop). */
  text_side?: "left" | "right";
}

const BASE = "/api/admin/landing-hero";

async function token(): Promise<string> {
  const { data } = await getSupabaseClient().auth.getSession();
  const value = data.session?.access_token;
  if (!value) throw new ApiError("Log in to continue.", 401);
  return value;
}

/** Tells the landing page to drop its cached set; best effort (it refreshes within a minute anyway). */
export async function refreshLandingPage(): Promise<void> {
  try {
    await fetch("/api/landing-hero/revalidate", {
      method: "POST",
      headers: { Authorization: `Bearer ${await token()}` },
    });
  } catch {
    // The 60-second cache still picks the change up.
  }
}

async function changed<T>(request: Promise<T>): Promise<T> {
  const result = await request;
  await refreshLandingPage();
  return result;
}

export const landingHeroAdminApi = {
  state: () => apiFetch<AdminHeroState>(BASE, { auth: true }),
  winterQueue: () => apiFetch<QueueTrail[]>(`${BASE}/winter-queue`, { auth: true }),
  search: (q: string, source: "commons" | "openverse") =>
    apiFetch<{ results: HeroCandidate[]; hidden: number }>(
      `${BASE}/search?${new URLSearchParams({ q, source })}`,
      { auth: true },
    ),

  add: (body: { season: ImageSeason; origin: "queue" | "search"; candidate_id: string; trail_id?: string }) =>
    changed(apiFetch<AdminHeroImage>(`${BASE}/images`, { method: "POST", body, auth: true })),

  /** My own photo (credited to my profile name) under `license`, or someone else's under `external`. */
  async upload(
    file: File,
    season: ImageSeason,
    license: OwnLicense,
    options: { title?: string; external?: ExternalCredit } = {},
  ): Promise<AdminHeroImage> {
    const params = new URLSearchParams({ season, license });
    if (options.title?.trim()) params.set("title", options.title.trim());
    if (options.external) {
      params.set("credit", "external");
      for (const [key, value] of Object.entries(options.external)) params.set(key, value.trim());
    }
    let response: Response;
    try {
      response = await fetch(`${API_BASE}${BASE}/upload?${params}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${await token()}`, "Content-Type": file.type },
        body: file,
      });
    } catch {
      throw new ApiError("We couldn't reach Trekly. Check your connection and try again.", 0);
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = (payload as { detail?: unknown } | null)?.detail;
      throw new ApiError(typeof detail === "string" ? detail : "The upload didn't work. Try again.", response.status);
    }
    await refreshLandingPage();
    return payload as AdminHeroImage;
  },

  update: (id: string, body: ImageChanges) =>
    changed(apiFetch<AdminHeroImage>(`${BASE}/images/${id}`, { method: "PATCH", body, auth: true })),
  remove: (id: string) => changed(apiFetch<void>(`${BASE}/images/${id}`, { method: "DELETE", auth: true })),
  reorder: (season: HeroSeason, ids: string[]) =>
    changed(apiFetch<AdminHeroImage[]>(`${BASE}/order`, { method: "PUT", body: { season, ids }, auth: true })),
  saveSettings: (season: HeroSeason, body: { interval_ms: number; transition_ms: number; rotate: boolean }) =>
    changed(
      apiFetch<ApiHeroSettings>(`${BASE}/settings/${season}`, {
        method: "PUT",
        body: { ...body, transition: "crossfade" },
        auth: true,
      }),
    ),
};
