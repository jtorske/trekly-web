import { apiFetch } from "./api";
import type { Announcement } from "./announcements";

/** Every published announcement, newest first (public; cached a few minutes). */
export const getAnnouncements = (signal?: AbortSignal) => apiFetch<Announcement[]>("/api/announcements", { signal });

/** The one card to show the signed-in user, or null. */
export const getUnseenAnnouncement = (signal?: AbortSignal) =>
  apiFetch<{ announcement: Announcement | null }>("/api/me/announcements/unseen", { auth: true, signal }).then(
    (body) => body.announcement,
  );

/** They've seen it (and every older one), on every device. */
export const markAnnouncementSeen = (id: string) =>
  apiFetch<void>(`/api/me/announcements/${encodeURIComponent(id)}/seen`, { method: "PUT", auth: true });
