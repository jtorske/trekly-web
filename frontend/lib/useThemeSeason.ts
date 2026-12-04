"use client";

import { useSyncExternalStore } from "react";
import type { SeasonMode } from "./trailsApi";

/** Follows <html data-season> (lib/seasonTheme.ts): for things CSS can't theme, like map styles. */
function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-season"] });
  return () => observer.disconnect();
}

const snapshot = (): SeasonMode => (document.documentElement.dataset.season === "winter" ? "winter" : "summer");

/** The theme on screen. On the server it's unknown: summer, then the real value on hydration. */
export function useThemeSeason(): SeasonMode {
  return useSyncExternalStore(subscribe, snapshot, () => "summer");
}
