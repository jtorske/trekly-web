/**
 * What's new: which announcement card to show, and where. The announcements
 * themselves are data (backend catalog_data/announcements.json, served by
 * /api/announcements); the API only ever returns active, published ones.
 *
 * Shown once: the card is recorded as seen as soon as it appears (on the
 * account when signed in, in this browser when not), and ✕ hides it. Seeing
 * the newest one counts every older one as seen too, so nobody gets a queue.
 */

export interface Announcement {
  id: string;
  title: string;
  body: string;
  link_url: string | null;
  link_label: string | null;
  published_at: string;
}

/** Signed-out visitors' seen ids, per browser. */
export const SEEN_STORAGE_KEY = "trekly.announcements-seen";
const MAX_STORED = 50;

export function parseSeen(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function readSeen(storage: Pick<Storage, "getItem"> | undefined): string[] {
  try {
    return parseSeen(storage?.getItem(SEEN_STORAGE_KEY));
  } catch {
    return []; // private mode, blocked storage
  }
}

/** Adds ids to this browser's seen list. False if the browser wouldn't store it. */
export function writeSeen(storage: Pick<Storage, "getItem" | "setItem"> | undefined, ids: string[]): boolean {
  try {
    if (!storage) return false;
    const next = [...new Set([...ids, ...readSeen(storage)])].slice(0, MAX_STORED);
    storage.setItem(SEEN_STORAGE_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false; // the card still hides for this visit
  }
}

/** Newest first, as the API sends them; sorted again in case. */
function newestFirst(list: Announcement[]): Announcement[] {
  return [...list].sort((a, b) => b.published_at.localeCompare(a.published_at) || b.id.localeCompare(a.id));
}

/** The card to show: the newest announcement, unless it's been seen. Older ones never queue up. */
export function pickUnseen(list: Announcement[], seen: Iterable<string>): Announcement | null {
  const newest = newestFirst(list)[0];
  if (!newest) return null;
  return new Set(seen).has(newest.id) ? null : newest;
}

/** The ids that seeing `id` covers: it and everything published before it. */
export function seenThrough(list: Announcement[], id: string): string[] {
  const ordered = newestFirst(list);
  const index = ordered.findIndex((a) => a.id === id);
  return index < 0 ? [id] : ordered.slice(index).map((a) => a.id);
}

/**
 * A page with a busy left column (Explore's list) renders an empty element
 * with this id where the card may sit in the flow, instead of floating over
 * the list in the corner.
 */
export const WHATS_NEW_DOCK_ID = "whats-new-dock";

/**
 * The page's dock, if it has one and it applies at this width: a dock with
 * data-dock-media (the landing page's, phones only) is used only while that
 * media query matches; elsewhere the card floats in the corner as usual.
 */
export function activeDock(doc: Pick<Document, "getElementById">, matches: (query: string) => boolean): HTMLElement | null {
  const dock = doc.getElementById(WHATS_NEW_DOCK_ID);
  if (!dock) return null;
  const media = dock.dataset.dockMedia;
  return !media || matches(media) ? dock : null;
}

/**
 * Pages where the card stays out of the way: sign-in and set-up flows, a
 * shared trip plan (read by someone's emergency contact), and What's new
 * itself.
 */
export function cardAllowedOn(pathname: string): boolean {
  return !/^\/(signup|welcome|login|auth|forgot-password|reset-password|share|whats-new)(\/|$)/.test(pathname);
}

/** The card's text on phones: the first sentence (the whole body if there's only one). */
export function firstSentence(body: string): string {
  return body.match(/^[\s\S]*?[.!?](?=\s|$)/)?.[0] ?? body;
}

/** A "Try it" link, only ever a path on Trekly. */
export function safeLink(url: string | null): string | null {
  return url && url.startsWith("/") && !url.startsWith("//") ? url : null;
}

export function formatAnnouncementDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-CA", { year: "numeric", month: "long", day: "numeric", timeZone: "America/Edmonton" });
}
