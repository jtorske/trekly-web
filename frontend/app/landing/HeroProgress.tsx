"use client";

import type { CSSProperties, FocusEvent, PointerEvent } from "react";
import type { LandingPhoto } from "@/lib/landingPhotos";
import styles from "./page.module.css";

/**
 * Story bars: one thin segment per photo at the foot of the hero, the ones
 * already shown full, the current one filling over its turn (paused with
 * the rotation), the rest empty. Each is a button that jumps to its photo.
 * Under reduced motion the current one is simply full.
 */
export default function HeroProgress({
  photos,
  shown,
  intervalMs,
  bar,
  onJump,
  ...hover
}: {
  photos: LandingPhoto[];
  shown: number;
  intervalMs: number;
  /** The rotation's state: running or not, and how far into the turn. `epoch` restarts the fill. */
  bar: { playing: boolean; elapsed: number; epoch: number };
  onJump(index: number): void;
  onPointerEnter?(event: PointerEvent): void;
  onPointerLeave?(event: PointerEvent): void;
  onFocus?(event: FocusEvent): void;
  onBlur?(event: FocusEvent): void;
}) {
  return (
    <div className={styles.progress} role="group" aria-label="Photos" {...hover}>
      {photos.map((photo, index) => {
        const name = photo.trail?.name ?? photo.title ?? null;
        const state = index < shown ? "done" : index === shown ? "active" : "todo";
        const fill: CSSProperties | undefined =
          state === "active"
            ? {
                animationDuration: `${intervalMs}ms`,
                animationDelay: `-${Math.round(bar.elapsed)}ms`,
                animationPlayState: bar.playing ? "running" : "paused",
              }
            : undefined;
        return (
          <button
            key={photo.src}
            type="button"
            className={styles.segment}
            aria-label={`Photo ${index + 1} of ${photos.length}${name ? `: ${name}` : ""}`}
            aria-current={index === shown ? "true" : undefined}
            onClick={() => onJump(index)}
          >
            <span
              // A new key restarts the fill from `elapsed` (after a pause, or a new photo).
              key={state === "active" ? `a${bar.epoch}` : state}
              className={styles.segmentFill}
              data-state={state}
              style={fill}
            />
          </button>
        );
      })}
    </div>
  );
}
