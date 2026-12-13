"use client";

import { useEffect, useId, useState } from "react";
import { X } from "lucide-react";
import ui from "@/components/ui.module.css";
import { heroTrailFromItem } from "@/lib/heroTrailCard";
import type { HeroTrail } from "@/lib/landingPhotos";
import { searchTrails, type TrailPickItem } from "@/lib/trailsApi";
import styles from "./page.module.css";

/** The picked trail: its card details, or only its id when it was retired. */
export type LinkedTrail = { id: string; trail: HeroTrail | null } | null;

/**
 * "Linked trail" for a hero photo: search the catalogue by name and pick the
 * trail the photo shows. The landing page's card then names it and links to
 * it. Optional; Remove unlinks it.
 */
export default function TrailPicker({ value, onChange }: { value: LinkedTrail; onChange: (next: LinkedTrail) => void }) {
  const id = useId();
  const [query, setQuery] = useState("");
  // Results for the query they answer, so a stale answer never shows.
  const [found, setFound] = useState<{ q: string; items: TrailPickItem[] } | null>(null);
  const q = query.trim();
  const results = found && found.q === q ? found.items : [];
  const searching = q.length >= 2 && found?.q !== q;

  useEffect(() => {
    if (q.length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      searchTrails(q, controller.signal, { limit: 6 })
        .then((items) => setFound({ q, items }))
        .catch(() => {
          if (!controller.signal.aborted) setFound({ q, items: [] });
        });
    }, 250);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [q]);

  const pick = (item: TrailPickItem) => {
    onChange({ id: item.id, trail: heroTrailFromItem(item) });
    setQuery("");
  };

  return (
    <div className={ui.field}>
      <label className={ui.label} htmlFor={`${id}-q`}>
        Linked trail <span className={styles.muted}>(optional)</span>
      </label>
      {value && (
        <div className={styles.linkedTrail}>
          <span>
            {value.trail ? (
              <>
                <b>{value.trail.name}</b>
                {value.trail.park_name && <span className={styles.muted}> · {value.trail.park_name}</span>}
              </>
            ) : (
              <span className={styles.muted}>A trail that&apos;s no longer in the catalogue</span>
            )}
          </span>
          <button type="button" className={ui.secondary} onClick={() => onChange(null)}>
            <X size={14} aria-hidden="true" /> Remove
          </button>
        </div>
      )}
      <input
        id={`${id}-q`}
        className={ui.input}
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={value ? "Search to link another trail" : "Search trails by name, e.g. Emerald Lake"}
        aria-describedby={`${id}-hint`}
        autoComplete="off"
      />
      {results.length > 0 && (
        <ul className={styles.trailResults} aria-label="Trails">
          {results.map((item) => (
            <li key={item.id}>
              <button type="button" onClick={() => pick(item)}>
                <b>{item.name}</b>
                {item.park_name && <span className={styles.muted}> · {item.park_name}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <p id={`${id}-hint`} className={ui.hint}>
        {searching
          ? "Searching…"
          : "The landing page's card names this trail, with its facts, today's weather and a link to it. Without one, the card shows the location and credit."}
      </p>
    </div>
  );
}
