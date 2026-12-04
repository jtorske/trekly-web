import { API_BASE, ApiError, apiFetch } from "./api";
import { getSupabaseClient } from "./supabaseClient";
import type { TrailListItem, TrailPhoto } from "./trailsApi";

/**
 * Trail photo review (photo admins only). The backend checks
 * PHOTO_ADMIN_USER_IDS on every call; the page only hides itself.
 */
/** Stored keys: high = trail, medium = nearby, park (older searches: low / off_topic). */
export type Confidence = "high" | "medium" | "park" | "low" | "off_topic";

export type CandidateSource = "commons" | "openverse" | "pixabay" | "pexels";

export interface PhotoCandidate {
  id: string;
  source: CandidateSource;
  origin: string | null;
  confidence: Confidence;
  title: string;
  preview_url: string;
  image_url: string;
  width: number;
  height: number;
  photographer: string;
  license: string;
  license_url: string | null;
  source_url: string;
  distance_m: number | null;
  /** What distance_m is measured from: the stored route, or the trailhead (older searches). */
  distance_from?: "route" | "trailhead";
  /** Why it got its confidence: "Names Brazeau Lake", "0.4 km from the route". */
  match?: string | null;
  /** Below the 1600px search minimum (found by the 1024px fallback). */
  low_res: boolean;
  /** Winter candidates: what the photo shows when it isn't the trail ("Lake Louise in winter"); approving keeps it. */
  caption?: string | null;
  /** Winter candidates: the camera date, "2019-02" or "2019"; null when there's none. */
  taken_on?: string | null;
  /** Winter candidates: why it reads as winter ('says "frozen"; taken in winter'). */
  winter_evidence?: string | null;
}

/**
 * A trail's photo slots: "summer" is its main photo (shown all year, and in
 * winter mode when there's no winter photo); "winter" is a snow photo for
 * trails listed for winter use, shown in winter mode only.
 */
export type PhotoSeason = "summer" | "winter";

export interface ReviewTrail {
  trail: TrailListItem;
  /** Which slot this entry reviews. */
  season: PhotoSeason;
  /** The slot's current photo (the main photo, or the winter photo). */
  current_photo: TrailPhoto | null;
  destination: string | null;
  best_confidence: Confidence | null;
  /** Preselected candidate; null starts the trail on the topo fallback. */
  default_choice: string | null;
  candidates: PhotoCandidate[];
  /** When these candidates were loaded; newer than review.reviewed_at means "To review". */
  candidates_loaded_at: string | null;
  review: {
    decision: "approved" | "rejected" | "uploaded";
    candidate_id: string | null;
    reviewed_at?: string | null;
  } | null;
}

const BASE = "/api/admin/trail-photos";

/** "?season=winter" for the winter slot; the main photo needs nothing. */
const slot = (season: PhotoSeason) => (season === "winter" ? "?season=winter" : "");

/** One review entry per trail and slot: a winter-listed trail has two. */
export const reviewKey = (item: Pick<ReviewTrail, "trail" | "season">) => `${item.trail.id}:${item.season}`;

export const trailPhotosAdminApi = {
  isAdmin: () => apiFetch<{ admin: true }>(`${BASE}/me`, { auth: true }),
  list: () => apiFetch<ReviewTrail[]>(BASE, { auth: true }),
  approve: (trailId: string, candidateId: string, season: PhotoSeason = "summer") =>
    apiFetch<TrailPhoto>(`${BASE}/${trailId}/approve${slot(season)}`, {
      method: "POST",
      auth: true,
      body: { candidate_id: candidateId },
    }),
  reject: (trailId: string, season: PhotoSeason = "summer") =>
    apiFetch<void>(`${BASE}/${trailId}/reject${slot(season)}`, { method: "POST", auth: true }),
  removePhoto: (trailId: string, season: PhotoSeason = "summer") =>
    apiFetch<void>(`${BASE}/${trailId}/photo${slot(season)}`, { method: "DELETE", auth: true }),

  /** Your own photo as the raw request body; the server resizes it and credits your profile name. */
  async upload(trailId: string, file: File, season: PhotoSeason = "summer"): Promise<TrailPhoto> {
    const { data } = await getSupabaseClient().auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new ApiError("Sign in to continue.", 401);
    let response: Response;
    try {
      response = await fetch(`${API_BASE}${BASE}/${trailId}/upload${slot(season)}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": file.type },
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
    return payload as TrailPhoto;
  },
};

/**
 * Trail: shows the trail or a landmark on it (named, or taken within 1 km of
 * the route). Nearby: within 3 km of the route. Park: representative of the
 * park, not this trail (older searches' weak matches count here too).
 */
export const CONFIDENCE_LABELS: Record<Confidence, string> = {
  high: "Trail",
  medium: "Nearby",
  park: "Park",
  low: "Park",
  off_topic: "Park",
};

/** The class name for a label's colour: the three labels, whatever key stored them. */
export const CONFIDENCE_TONE: Record<Confidence, "toneTrail" | "toneNearby" | "tonePark"> = {
  high: "toneTrail",
  medium: "toneNearby",
  park: "tonePark",
  low: "tonePark",
  off_topic: "tonePark",
};

export const SOURCE_LABELS: Record<CandidateSource, string> = {
  commons: "Commons",
  openverse: "Openverse",
  pixabay: "Pixabay",
  pexels: "Pexels",
};
