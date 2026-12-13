/**
 * The landing hero's slideshow timing, kept free of React so it can be tested
 * with fake timers. The hero starts on the photo the server picked, then
 * steps through the set in order (the story bars at the foot show where it
 * is), wrapping round at the end.
 *
 * Only one photo is ever fetched ahead: the next one, `preloadLeadMs` before
 * its turn. If it hasn't finished loading by then, the hero waits for it
 * rather than fading to a half-loaded image. Pausing (hover, a hidden tab)
 * keeps the time already spent on the photo, so the bar picks up where it
 * stopped; `goTo` jumps to a photo as soon as it has loaded.
 */

export interface RotationTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface HeroRotationOptions {
  /** How many photos are in the set. Fewer than two never rotates. */
  count: number;
  /** The photo already on screen (the server's pick). */
  start: number;
  /** Time each photo stays up. */
  intervalMs?: number;
  /** How long before its turn the next photo starts loading. */
  preloadLeadMs?: number;
  timers?: RotationTimers;
  /** Milliseconds, for how long a photo has been up. */
  now?: () => number;
  /** Start loading this photo; call `loaded(index)` once it has. */
  onPreload(index: number): void;
  /** Crossfade to this photo. */
  onShow(index: number): void;
  /** Playing or paused changed, or a new photo started: redraw the progress bar. */
  onChange?(): void;
}

export interface HeroRotation {
  /** Begins (or, after `pause`, resumes) the countdown on the current photo. */
  play(): void;
  /** Stops the countdown, keeping the time spent so far (hover, a hidden tab). */
  pause(): void;
  /** Show this photo next, as soon as it has loaded (even while paused). */
  goTo(index: number): void;
  /** The photo passed to `onPreload` has finished loading. */
  loaded(index: number): void;
  current(): number;
  /** How long the current photo has been up, not counting pauses. */
  elapsed(): number;
  playing(): boolean;
}

export const HERO_INTERVAL_MS = 7000;
export const HERO_PRELOAD_LEAD_MS = 2000;

/** The photo after `index`, wrapping round. */
export function nextIndex(index: number, count: number): number {
  return count > 0 ? (index + 1) % count : 0;
}

/** The photo before `index`, wrapping round. */
export function previousIndex(index: number, count: number): number {
  return count > 0 ? (index - 1 + count) % count : 0;
}

export function createHeroRotation(options: HeroRotationOptions): HeroRotation {
  const {
    count,
    intervalMs = HERO_INTERVAL_MS,
    preloadLeadMs = Math.min(HERO_PRELOAD_LEAD_MS, intervalMs),
    timers = globalThis,
    now = () => Date.now(),
    onPreload,
    onShow,
    onChange,
  } = options;

  let current = options.start;
  let next: number | undefined;
  let nextLoaded = false;
  // `next`'s turn has come: it shows the moment it has loaded.
  let due = false;
  // `next` was asked for (goTo): it shows once loaded even while paused.
  let jumped = false;
  let playing = false;
  // Time on the current photo before the latest play(), and when that began.
  let banked = 0;
  let since = 0;
  let timer: unknown;

  const clear = () => {
    if (timer !== undefined) timers.clearTimeout(timer);
    timer = undefined;
  };

  const elapsed = () => banked + (playing ? now() - since : 0);

  const advance = () => {
    if (next === undefined) return;
    current = next;
    next = undefined;
    nextLoaded = false;
    due = false;
    jumped = false;
    banked = 0;
    since = now();
    onShow(current);
    if (playing) schedule(intervalMs);
    onChange?.();
  };

  /** Start loading `index` (by default the photo after this one), once. */
  const preload = (index: number = nextIndex(current, count)) => {
    if (next === index) return;
    next = index;
    nextLoaded = false;
    onPreload(index);
  };

  const becomeDue = () => {
    timer = undefined;
    preload(next);
    due = true;
    if (nextLoaded) advance();
  };

  // Counts down `remaining` ms to the next photo's turn, preloading it
  // `preloadLeadMs` before that.
  const schedule = (remaining: number) => {
    clear();
    const untilPreload = remaining - preloadLeadMs;
    if (untilPreload > 0) {
      timer = timers.setTimeout(() => {
        timer = undefined;
        preload(next);
        timer = timers.setTimeout(becomeDue, preloadLeadMs);
      }, untilPreload);
    } else {
      preload(next);
      timer = timers.setTimeout(becomeDue, Math.max(0, remaining));
    }
  };

  return {
    play() {
      if (playing || count < 2) return;
      playing = true;
      since = now();
      if (due) {
        if (nextLoaded) advance();
      } else {
        schedule(intervalMs - banked);
      }
      onChange?.();
    },
    pause() {
      if (!playing) return;
      banked = elapsed();
      playing = false;
      clear();
      onChange?.();
    },
    goTo(index) {
      if (count < 2 || index < 0 || index >= count || !Number.isInteger(index)) return;
      if (index === current) {
        // Back on the photo already up: drop a jump still loading.
        if (jumped) {
          next = undefined;
          nextLoaded = false;
          due = false;
          jumped = false;
          if (playing) schedule(intervalMs - elapsed());
        }
        return;
      }
      clear();
      preload(index);
      due = true;
      jumped = true;
      if (nextLoaded) advance();
    },
    loaded(index) {
      if (index !== next) return;
      nextLoaded = true;
      if (due && (playing || jumped)) advance();
    },
    current: () => current,
    elapsed,
    playing: () => playing,
  };
}

export interface HeroConditions {
  /** Photos in the season's set. */
  count: number;
  /** The admin's "rotate" setting. */
  rotate: boolean;
  /** prefers-reduced-motion: reduce. */
  reducedMotion: boolean;
  /** The tab is visible. */
  tabVisible: boolean;
  /** Some of the hero is in the viewport. */
  onScreen: boolean;
  /** The pointer rests on the photo (hover pauses, like a story). */
  hovered?: boolean;
}

/**
 * "still": no automatic turns for the whole visit (reduced motion, rotation
 * off, or only one photo); "paused": would rotate, but the tab is hidden,
 * the hero is off screen or the pointer rests on it; "rotating".
 */
export function heroMode(c: HeroConditions): "still" | "paused" | "rotating" {
  if (c.reducedMotion || !c.rotate || c.count < 2) return "still";
  return c.tabVisible && c.onScreen && !c.hovered ? "rotating" : "paused";
}
