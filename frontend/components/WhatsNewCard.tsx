"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { X } from "lucide-react";
import { useAuth } from "./AuthProvider";
import {
  activeDock,
  cardAllowedOn,
  firstSentence,
  pickUnseen,
  readSeen,
  safeLink,
  seenThrough,
  writeSeen,
  type Announcement,
} from "@/lib/announcements";
import { getAnnouncements, getUnseenAnnouncement, markAnnouncementSeen } from "@/lib/announcementsApi";
import { whenIdle } from "@/lib/whenIdle";
import ui from "./ui.module.css";
import styles from "./WhatsNewCard.module.css";

/** Toasts stack above the card on phones instead of covering it (see Toaster.module.css). */
function reserveToastSpace(card: HTMLElement | null) {
  if (!card) return;
  const root = document.documentElement;
  const observer = new ResizeObserver(() =>
    root.style.setProperty("--bottom-ui-offset", `calc(${card.offsetHeight}px + 0.5rem)`),
  );
  observer.observe(card);
  return () => {
    observer.disconnect();
    root.style.removeProperty("--bottom-ui-offset");
  };
}

const findDock = () => activeDock(document, (query) => window.matchMedia(query).matches);
const noDock = () => null;
const subscribeNone = () => () => {};
/** Pages come and go under the root: watch for a dock appearing or leaving,
 *  and for the width crossing a dock's data-dock-media. */
function subscribeDom(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener("resize", onChange);
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", onChange);
  };
}

/**
 * What's new: the newest announcement, once, as a small corner card (never
 * a modal; nothing takes focus). It counts as seen as soon as it appears, on
 * the account when signed in (so it holds on every device) and in this
 * browser when not; ✕, Escape or "Try it" puts it away. Past ones are on
 * /whats-new.
 *
 * Nothing happens until the page has loaded and gone idle: the fetch, the
 * card and its heading font (Fraunces upright, which nothing above the fold
 * on / uses) all stay out of the first paint and the LCP window.
 */
export default function WhatsNewCard() {
  const { status } = useAuth();
  const pathname = usePathname();
  const allowed = cardAllowedOn(pathname);
  const [card, setCard] = useState<Announcement | null>(null);
  // One decision per visit: a later page, or signing in, never brings up another.
  const decided = useRef(false);
  const titleId = useId();
  const bodyId = useId();
  // A page's dock (Explore), followed across navigations; none: the corner.
  const dock = useSyncExternalStore(card ? subscribeDom : subscribeNone, findDock, noDock);

  useEffect(() => {
    if (status === "loading" || !allowed || decided.current) return;
    decided.current = true;
    let settled = false;
    const controller = new AbortController();
    const local = readSeen(globalThis.localStorage);

    const choose = async (): Promise<Announcement | null> => {
      if (status === "signedIn") {
        const unseen = await getUnseenAnnouncement(controller.signal);
        if (!unseen) return null;
        // If this fails it may show once more on a later visit; not worth hiding it for.
        const recorded = markAnnouncementSeen(unseen.id).catch(() => undefined);
        // Already seen in this browser before signing in: the account catches up, quietly.
        if (local.includes(unseen.id)) {
          await recorded;
          return null;
        }
        return unseen;
      }
      const list = await getAnnouncements(controller.signal);
      const unseen = pickUnseen(list, local);
      if (unseen) writeSeen(globalThis.localStorage, seenThrough(list, unseen.id));
      return unseen;
    };

    const cancelIdle = whenIdle(() => {
      choose()
        .then((unseen) => {
          settled = true;
          if (!unseen || controller.signal.aborted) return;
          // Signed in, this browser remembers it too.
          writeSeen(globalThis.localStorage, [unseen.id]);
          setCard(unseen);
        })
        .catch(() => {
          // API unreachable: no card this time; it can show on a later visit.
          settled = true;
        });
    });
    return () => {
      cancelIdle();
      // Interrupted before deciding (sign-in finishing, a set-up page, strict
      // mode's re-run): let the next run decide instead.
      if (!settled) {
        controller.abort();
        decided.current = false;
      }
    };
  }, [status, allowed]);

  if (!card || !allowed) return null;

  const link = safeLink(card.link_url);
  const short = firstSentence(card.body);
  const trimmed = short !== card.body;
  const dismiss = (event?: { currentTarget: HTMLElement }) => {
    // Focus was in the card: hand it to the page rather than losing it.
    if (event && document.activeElement && event.currentTarget.closest("aside")?.contains(document.activeElement)) {
      const main = document.querySelector<HTMLElement>("main");
      if (main) {
        if (!main.hasAttribute("tabindex")) main.setAttribute("tabindex", "-1");
        main.focus({ preventScroll: true });
      }
    }
    setCard(null);
  };

  const docked = dock !== null;
  const aside = (
    <aside
      className={docked ? `${styles.card} ${styles.docked}` : styles.card}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      // Docked, it's in the flow: toasts needn't make room for it.
      ref={docked ? undefined : reserveToastSpace}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          dismiss(event);
        }
      }}
    >
      <div className={styles.head}>
        <p className={styles.kicker}>What&apos;s new</p>
        <button
          type="button"
          className={styles.close}
          onClick={dismiss}
          aria-label={`Dismiss: ${card.title}`}
          title="Dismiss"
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      <h2 id={titleId} className={styles.title}>
        {card.title}
      </h2>
      {/* Phones get the first sentence and "Read more"; the rest stays on
          /whats-new. CSS picks one (display: none hides the other from
          screen readers too). */}
      <p id={bodyId} className={styles.text}>
        {trimmed ? (
          <>
            <span className={styles.wide}>{card.body}</span>
            <span className={styles.narrow}>{short}</span>
          </>
        ) : (
          card.body
        )}
      </p>
      <div className={styles.actions}>
        {link && card.link_label ? (
          <Link href={link} className={ui.primary} onClick={() => setCard(null)}>
            {card.link_label}
          </Link>
        ) : null}
        <Link href="/whats-new" className={styles.more} onClick={() => setCard(null)}>
          {trimmed ? (
            <>
              <span className={styles.wide}>All updates</span>
              <span className={styles.narrow}>
                Read more<span className={styles.srOnly}>: {card.title}</span>
              </span>
            </>
          ) : (
            "All updates"
          )}
        </Link>
      </div>
    </aside>
  );
  return docked ? createPortal(aside, dock) : aside;
}
