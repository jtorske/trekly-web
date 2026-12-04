/**
 * The site-wide season theme: `data-season="summer" | "winter"` on <html>,
 * which swaps the palette tokens in app/globals.css.
 *
 * The server renders the attribute (app/layout.tsx), from the person's saved
 * choice in the `trekly-season` cookie, else the current season, so the
 * first paint is already right. SeasonThemeSync keeps it in step afterwards
 * (the Summer/Winter toggle, preferences loading, other tabs).
 */
import { parseStoredMode, resolveSeasonMode } from "./seasonMode.ts";
import type { SeasonMode } from "./trailsApi.ts";

/** The saved choice, mirrored from localStorage / preferences so the server can read it. */
export const SEASON_COOKIE = "trekly-season";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 400; // the most browsers keep a cookie

/** How long the colour fade class stays on (globals.css .season-fading). */
const FADE_MS = 450;

/**
 * The theme to render: the saved choice, else the current season, else summer
 * (the API can't be reached: summer is the theme everyone knows).
 */
export function themeFor(savedCookie: string | null | undefined, season: SeasonMode | null): SeasonMode {
  return resolveSeasonMode(parseStoredMode(savedCookie), season) ?? "summer";
}

/** The Set-Cookie string for a saved choice (null clears it: follow the season). */
export function seasonCookie(choice: SeasonMode | null, secure: boolean): string {
  const attrs = `; Path=/; SameSite=Lax${secure ? "; Secure" : ""}`;
  return choice ? `${SEASON_COOKIE}=${choice}; Max-Age=${COOKIE_MAX_AGE}${attrs}` : `${SEASON_COOKIE}=; Max-Age=0${attrs}`;
}

/** The saved choice from a Cookie header / document.cookie string (null: none). */
export function readSeasonCookie(cookies: string | undefined): SeasonMode | null {
  const value = cookies?.match(new RegExp(`(?:^|;\\s*)${SEASON_COOKIE}=([^;]*)`))?.[1];
  return parseStoredMode(value);
}

/** Remember the choice for the server's next render. */
export function writeSeasonCookie(choice: SeasonMode | null) {
  if (typeof document === "undefined") return;
  document.cookie = seasonCookie(choice, location.protocol === "https:");
}

/**
 * Show `mode` now. A change fades over ~0.35 s, except under reduced motion
 * (the CSS only animates with prefers-reduced-motion: no-preference).
 */
export function applySeasonTheme(mode: SeasonMode, root: HTMLElement = document.documentElement) {
  if (root.dataset.season === mode) return;
  root.classList.add("season-fading");
  root.dataset.season = mode;
  window.setTimeout(() => root.classList.remove("season-fading"), FADE_MS);
}
