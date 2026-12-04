"use client";

import { useEffect } from "react";
import { applySeasonTheme } from "@/lib/seasonTheme";
import { useSeasonMode } from "@/lib/useSeasonMode";

/**
 * Keeps <html data-season> in step with the Summer/Winter choice after the
 * first paint (the server already rendered the right one): the toggle, the
 * signed-in preferences arriving, a change in another tab.
 */
export default function SeasonThemeSync() {
  const { mode } = useSeasonMode();
  useEffect(() => {
    if (mode) applySeasonTheme(mode);
  }, [mode]);
  return null;
}
