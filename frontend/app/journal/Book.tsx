"use client";

import { createContext, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type TouchEvent } from "react";
import { jump, keyAction, turnKind, keyIsForSomethingElse, pageIndicator, step, swipeDirection, turnLabel, type Part, type Place, type Step } from "@/lib/bookNav";
import styles from "./journal.module.css";

const DESKTOP_QUERY = "(min-width: 860px)";
const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

function useMedia(query: string, serverValue: boolean) {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => serverValue,
  );
}

/** Which page of a section to draw: a side of a desktop spread, or a phone's one page. */
export type View = "left" | "right" | "single";

/**
 * A phone page's part, from the book. `part` is what to show; when it is
 * "all" and the section doesn't fit, the page splits and shows `fallback`
 * (its last half when the reader turned back into it). `set` is there only
 * for the page in view, which reports its split back to the book; the faces
 * of a turning leaf keep their own.
 */
export type PartControl = { part: Part; fallback: 0 | 1; set?: (part: Part) => void };
export const PartContext = createContext<PartControl | null>(null);

type Flip = { to: number; toPart: Part; toFallback: 0 | 1; fromPart: Part; dir: 1 | -1 };

/**
 * An open book of `count` sections. Desktop shows each section as a
 * two-page spread; phones show one page, splitting a section that doesn't
 * fit into two. A turn is a CSS 3D page flip, or a short fade with reduced
 * motion.
 *
 * The book is driven by `at` (the URL): its arrows, page edges, keys and
 * swipes call `onNavigate(section)`, and it turns once `at` changes, so
 * Back and Forward turn it too. Only a phone's halves turn without a URL.
 *
 * `render(section, view, active)` draws a page; `active` is false for the
 * faces of a leaf mid-turn, so pages can hold off one-time effects until
 * they settle. `name(section)` labels the arrows and is announced after a turn.
 */
export default function Book({
  count,
  at,
  onNavigate,
  render,
  name,
  label,
  actions,
}: {
  count: number;
  at: number;
  onNavigate: (section: number) => void;
  render: (section: number, view: View, active: boolean) => ReactNode;
  name: (section: number) => string;
  label: string;
  /** Buttons for the book's top-right corner ("Add past hikes"), kept inside its width. */
  actions?: ReactNode;
}) {
  const desktop = useMedia(DESKTOP_QUERY, true);
  const reduced = turnKind(useMedia(REDUCED_QUERY, false)) === "fade";
  const single = !desktop;
  const target = Math.min(Math.max(at, 0), count - 1);
  const [shown, setShown] = useState(target);
  const [part, setPart] = useState<Part>("all");
  const [fallback, setFallback] = useState<0 | 1>(0);
  const [flip, setFlip] = useState<Flip | null>(null);
  const [fadeKey, setFadeKey] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const liveRef = useRef<HTMLParagraphElement>(null);
  // Turns so far, and how many have settled: focus moves after a turn, never on load.
  const [turns, setTurns] = useState(0);
  const settled = useRef(0);
  // A phone turning back a page enters the previous section at its end.
  const [enterAtEnd, setEnterAtEnd] = useState<number | null>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);

  // Start the next turn as soon as the book is still and somewhere else is asked for.
  if (!flip && target !== shown) {
    const dir = target > shown ? 1 : -1;
    const toFallback: 0 | 1 = enterAtEnd === target ? 1 : 0;
    setEnterAtEnd(null);
    setTurns((n) => n + 1);
    if (reduced) {
      setShown(target);
      setPart("all");
      setFallback(toFallback);
      setFadeKey((k) => k + 1);
    } else {
      setFlip({ to: target, toPart: "all", toFallback, fromPart: part, dir });
    }
  }

  const finish = () => {
    if (!flip) return;
    setShown(flip.to);
    setPart(flip.toPart);
    setFallback(flip.toFallback);
    setFlip(null);
  };

  // Where the arrows count from: on desktop where the book is heading, so
  // quick clicks queue up turns; a phone waits for its page to settle.
  const place: Place = single ? { section: shown, part } : { section: target, part: "all" };
  const busy = single && (flip !== null || target !== shown);

  const take = useCallback(
    (s: Step) => {
      if (!s || busy) return;
      if (s.kind === "part") {
        setTurns((n) => n + 1);
        if (reduced) {
          setPart(s.to);
          setFadeKey((k) => k + 1);
        } else {
          setFlip({ to: shown, toPart: s.to, toFallback: s.to, fromPart: part, dir: s.to === 1 ? 1 : -1 });
        }
        return;
      }
      setEnterAtEnd(s.atEnd ? s.to : null);
      onNavigate(s.to);
    },
    [busy, reduced, shown, part, onNavigate],
  );

  const next = step(place, 1, count, single);
  const prev = step(place, -1, count, single);

  // The arrow keys, Home and End, wherever focus is, unless a field or dialog has it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const action = keyAction(event.key);
      if (!action || keyIsForSomethingElse(event as unknown as Parameters<typeof keyIsForSomethingElse>[0])) return;
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      if (action === "next") take(next);
      else if (action === "prev") take(prev);
      else take(jump(place, action === "last" ? 1 : -1, count, single));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // The page count as last drawn: a phone page that splits on arrival settles a frame later.
  const indicator = pageIndicator(place, count, single);
  const indicatorRef = useRef(indicator);
  useEffect(() => {
    indicatorRef.current = indicator;
  }, [indicator]);

  // Once a turn settles, say where we are and move focus to the new page's heading.
  useEffect(() => {
    if (flip || target !== shown || settled.current === turns) return;
    settled.current = turns;
    // A frame later, once a phone page that splits on arrival has swapped in its half.
    const frame = requestAnimationFrame(() => {
      const stage = stageRef.current;
      const heading = stage?.querySelector<HTMLElement>("[data-active-page] [data-page-title]");
      (heading ?? stage?.querySelector<HTMLElement>("[data-active-page]"))?.focus({ preventScroll: true });
      if (liveRef.current) liveRef.current.textContent = `${name(shown)}, ${indicatorRef.current.toLowerCase()}`;
    });
    return () => cancelAnimationFrame(frame);
  }, [flip, target, shown, name, turns]);

  const page = (index: number, view: View, active: boolean, extra: string, control?: PartControl) => (
    <div
      className={`${styles.sheet} ${extra}`}
      key={`${index}-${view}-${active}`}
      data-active-page={active || undefined}
      tabIndex={active ? -1 : undefined}
    >
      {control ? <PartContext.Provider value={control}>{render(index, view, active)}</PartContext.Provider> : render(index, view, active)}
    </div>
  );

  let slots: ReactNode;
  if (desktop) {
    const left = flip?.dir === -1 ? flip.to : shown;
    const right = flip?.dir === 1 ? flip.to : shown;
    slots = (
      <>
        <div className={`${styles.slot} ${styles.leftSlot}`}>{page(left, "left", !flip, styles.leftPage)}</div>
        <div className={`${styles.slot} ${styles.rightSlot}`}>{page(right, "right", !flip, styles.rightPage)}</div>
        {flip && (
          <>
            <div className={`${styles.cast} ${flip.dir === 1 ? styles.castForward : styles.castBack}`} aria-hidden="true" />
            <div
              className={`${styles.leaf} ${flip.dir === 1 ? styles.turnForward : styles.turnBack}`}
              onAnimationEnd={(event) => event.target === event.currentTarget && finish()}
              aria-hidden="true"
              inert
            >
              <div className={`${styles.face} ${styles.front}`}>{page(flip.dir === 1 ? shown : flip.to, "right", false, styles.rightPage)}</div>
              <div className={`${styles.face} ${styles.back}`}>{page(flip.dir === 1 ? flip.to : shown, "left", false, styles.leftPage)}</div>
            </div>
          </>
        )}
      </>
    );
  } else {
    const outgoing: PartControl = { part: flip ? flip.fromPart : part, fallback: flip ? (flip.fromPart === 1 ? 1 : 0) : fallback };
    const incoming: PartControl | null = flip ? { part: flip.toPart, fallback: flip.toFallback } : null;
    const live: PartControl = { part, fallback, set: setPart };
    // Forward, the leaf lifts the page away and the next lies beneath; back, the previous page comes down over this one.
    const under = !flip ? page(shown, "single", true, styles.rightPage, live) : flip.dir === 1 ? page(flip.to, "single", false, styles.rightPage, incoming!) : page(shown, "single", false, styles.rightPage, outgoing);
    slots = (
      <>
        <div className={`${styles.slot} ${styles.singleSlot}`}>{under}</div>
        {flip && (
          <>
            <div className={`${styles.cast} ${styles.castSingle} ${flip.dir === 1 ? styles.castForward : styles.castBack}`} aria-hidden="true" />
            <div
              className={`${styles.leaf} ${styles.singleLeaf} ${flip.dir === 1 ? styles.turnForwardSingle : styles.turnBackSingle}`}
              onAnimationEnd={(event) => event.target === event.currentTarget && finish()}
              aria-hidden="true"
              inert
            >
              <div className={`${styles.face} ${styles.front}`}>
                {flip.dir === 1 ? page(shown, "single", false, styles.rightPage, outgoing) : page(flip.to, "single", false, styles.rightPage, incoming!)}
              </div>
              <div className={`${styles.face} ${styles.back}`}>
                <div className={`${styles.sheet} ${styles.leftPage}`} />
              </div>
            </div>
          </>
        )}
      </>
    );
  }

  const onTouchStart = (event: TouchEvent) => {
    touch.current = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
  };
  const onTouchEnd = (event: TouchEvent) => {
    const start = touch.current;
    touch.current = null;
    if (!start || event.changedTouches.length !== 1) return;
    const dir = swipeDirection(event.changedTouches[0].clientX - start.x, event.changedTouches[0].clientY - start.y);
    if (dir === 1) take(next);
    else if (dir === -1) take(prev);
  };

  const nextLabel = turnLabel(next, 1, name, place.section);
  const prevLabel = turnLabel(prev, -1, name, place.section);

  return (
    <section className={styles.bookArea} aria-roledescription="book" aria-label={label}>
      <div
        ref={stageRef}
        className={`${styles.stage} ${desktop ? styles.spread : styles.single}`}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        onTouchCancel={() => (touch.current = null)}
      >
        <div className={styles.pages} key={reduced ? fadeKey : undefined} data-fade={reduced || undefined} data-palette="summer">
          {slots}
        </div>
        {/* The outer page edges turn the page too: a pointer shortcut, so out of the tab order (the arrows below are the buttons). */}
        {prev && (
          <button type="button" className={`${styles.edge} ${styles.edgePrev}`} onClick={() => take(prev)} tabIndex={-1} aria-hidden="true" title={prevLabel} />
        )}
        {next && (
          <button type="button" className={`${styles.edge} ${styles.edgeNext}`} onClick={() => take(next)} tabIndex={-1} aria-hidden="true" title={nextLabel} />
        )}
        {actions && <div className={styles.bookActions}>{actions}</div>}
        <nav className={styles.bookNav} aria-label="Journal pages">
          <button type="button" className={styles.turnButton} onClick={() => take(prev)} disabled={!prev} aria-label={prevLabel}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M15 5l-7 7 7 7" />
            </svg>
          </button>
          <p className={styles.pageCount}>{indicator}</p>
          <button type="button" className={styles.turnButton} onClick={() => take(next)} disabled={!next} aria-label={nextLabel}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M9 5l7 7-7 7" />
            </svg>
          </button>
        </nav>
      </div>
      <p ref={liveRef} className={styles.srOnly} aria-live="polite" />
    </section>
  );
}
