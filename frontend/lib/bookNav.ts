/**
 * How the Trail Journal's book turns: pure, so it can be tested without a DOM.
 *
 * Desktop shows one section per two-page spread. A phone shows one page: a
 * section that fits whole ("all"), or its two halves (0 then 1) one at a time.
 * Pages are numbered like the desktop book, two per section, so a phone's
 * "page 7" is the same page as on a computer.
 */

export type Part = "all" | 0 | 1;

/** Where the book is open: a section and, on a phone, which part of it. */
export type Place = { section: number; part: Part };

/**
 * One turn of the book: to another section (entering at its first page, or
 * its last when going back a page), or to the other half of a phone's section.
 */
export type Step = { kind: "section"; to: number; atEnd: boolean } | { kind: "part"; to: 0 | 1 } | null;

export function step(place: Place, dir: 1 | -1, count: number, single: boolean): Step {
  if (single && dir === 1 && place.part === 0) return { kind: "part", to: 1 };
  if (single && dir === -1 && place.part === 1) return { kind: "part", to: 0 };
  const to = place.section + dir;
  if (to < 0 || to >= count) return null;
  return { kind: "section", to, atEnd: single && dir === -1 };
}

/** The first (dir -1) or last (dir 1) page of the book. */
export function jump(place: Place, dir: 1 | -1, count: number, single: boolean): Step {
  const to = dir === 1 ? count - 1 : 0;
  if (to === place.section) {
    // Already in that section; on a phone, still go to its first or last half.
    if (single && place.part !== "all" && place.part !== (dir === 1 ? 1 : 0)) return { kind: "part", to: dir === 1 ? 1 : 0 };
    return null;
  }
  return { kind: "section", to, atEnd: single && dir === 1 };
}

export type BookAction = "next" | "prev" | "first" | "last";

/** The book's keys: arrows turn a page, Home and End go to the covers' ends. */
export function keyAction(key: string): BookAction | null {
  switch (key) {
    case "ArrowRight":
      return "next";
    case "ArrowLeft":
      return "prev";
    case "Home":
      return "first";
    case "End":
      return "last";
    default:
      return null;
  }
}

/** Fingers move at least this far sideways for a swipe. */
export const SWIPE_MIN_PX = 48;

/**
 * A touch that moved (dx, dy): 1 to turn forward (swiped left), -1 back
 * (swiped right), 0 when it was a tap or mostly a vertical scroll.
 */
export function swipeDirection(dx: number, dy: number): 1 | -1 | 0 {
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
  return dx < 0 ? 1 : -1;
}

/** The page numbers on show: "Pages 3–4 of 36", or "Page 3 of 36" for half a section. */
export function pageIndicator(place: Place, count: number, single: boolean): string {
  const first = place.section * 2 + 1;
  const total = count * 2;
  if (single && place.part !== "all") return `Page ${first + place.part} of ${total}`;
  return `Pages ${first}–${first + 1} of ${total}`;
}

/** The label of the arrow that takes `s` ("Next page: Exploration"). */
export function turnLabel(s: Step, dir: 1 | -1, name: (section: number) => string, current: number): string {
  const which = dir === 1 ? "Next page" : "Previous page";
  if (!s) return dir === 1 ? "No next page" : "No previous page";
  if (s.kind === "part") return `${which}: ${name(current)}${s.to === 1 ? ", continued" : ""}`;
  return `${which}: ${name(s.to)}`;
}

/**
 * The section slug in a journal URL: ?page=…, or the older ?section=… that
 * links from before the page turns still carry.
 */
export function journalPageParam(page: string | null, section: string | null): string | null {
  return page || section || null;
}

/**
 * Which part of a section to show first when the book opens there: its
 * whole if that fits, else the first half, or the last when turning back.
 */
export function enteringPart(fits: boolean, atEnd: boolean): Part {
  if (fits) return "all";
  return atEnd ? 1 : 0;
}

/** Whether a key press belongs to something else on the page (a field, a dialog, a shortcut). */
export function keyIsForSomethingElse(event: {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  defaultPrevented: boolean;
  target: { tagName?: string; isContentEditable?: boolean; closest?: (selector: string) => unknown } | null;
}): boolean {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return true;
  const target = event.target;
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return Boolean(target.closest?.("dialog, [role='dialog'], [role='slider'], [role='listbox'], [role='menu']"));
}

/** How a page turns: a 3D flip, or a quick cross-fade for readers who ask for less motion. */
export function turnKind(reducedMotion: boolean): "flip" | "fade" {
  return reducedMotion ? "fade" : "flip";
}
