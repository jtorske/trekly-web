"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useAuth } from "@/components/AuthProvider";
import styles from "./page.module.css";

// Only signed-in visitors get the Guide button, so only they load its code.
const GuideLauncher = dynamic(() => import("@/components/guide/GuideLauncher"), {
  loading: () => (
    <span className={`${styles.button} ${styles.secondary}`} aria-hidden="true">
      Plan with Trekly Guide
    </span>
  ),
});

/**
 * The hero's two buttons (and the closing call to action's): Explore in the
 * current season, then "Sign up free", or for someone signed in, "Plan with
 * Trekly Guide". The server can't see the session (it lives in the
 * browser), so the page renders "Sign up free" and swaps it once known.
 */
export default function HeroActions({ winter, onPhoto = false }: { winter: boolean; onPhoto?: boolean }) {
  const { status } = useAuth();
  const season = winter ? "winter" : "summer";
  return (
    <div className={`${styles.actions} ${onPhoto ? styles.actionsOnPhoto : ""}`}>
      {/* ?season= opens Explore in this season once (ExploreClient), whatever was picked before. */}
      <Link href={`/trail-list?season=${season}`} className={`${styles.button} ${styles.primary}`}>
        {winter ? "Explore winter trails" : "Explore trails"}
      </Link>
      {status === "signedIn" ? (
        <GuideLauncher className={`${styles.button} ${styles.secondary}`} label="Plan with Trekly Guide" />
      ) : (
        <Link href="/signup" className={`${styles.button} ${styles.secondary}`}>
          Sign up free
        </Link>
      )}
    </div>
  );
}
