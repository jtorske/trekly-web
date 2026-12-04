"use client";

/**
 * A park page's map: Explore's map, loaded only when asked for, so the page
 * itself ships no map code (MapLibre is the biggest script on the site) and
 * stays fast for search engines and phones.
 */
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { trailHref } from "@/lib/site";
import { trailTitles } from "@/lib/trailOrder";
import type { TrailListItem, TrailSearchItem } from "@/lib/trailsApi";
import styles from "./hubs.module.css";

const ExploreMap = dynamic(() => import("@/app/trail-list/ExploreMap"), {
  ssr: false,
  loading: () => <p className={styles.sectionNote}>Loading the map…</p>,
});

export default function ParkMap({ trails, exploreHref }: { trails: TrailListItem[]; exploreHref: string }) {
  const router = useRouter();
  const [shown, setShown] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const mapTrails = useMemo(
    () =>
      trails
        .filter((t) => t.latitude != null && t.longitude != null)
        .map(
          (t) =>
            ({
              has_watchable_campgrounds: false,
              trail_permit: false,
              booked_through: null,
              ...t,
              latitude: t.latitude ?? null,
              longitude: t.longitude ?? null,
              distance_away_km: null,
            }) as TrailSearchItem,
        ),
    [trails],
  );
  const titles = useMemo(() => trailTitles(mapTrails), [mapTrails]);
  const byId = useMemo(() => new Map(mapTrails.map((t) => [t.id, t])), [mapTrails]);

  if (!shown) {
    return (
      <div className={styles.mapPlaceholder}>
        <p className={styles.sectionNote}>
          {mapTrails.length} trailheads on a topographic map.{" "}
          <Link href={exploreHref} className={styles.inlineLink}>
            Open in Explore
          </Link>
        </p>
        <button type="button" className={styles.mapButton} onClick={() => setShown(true)}>
          Show the map
        </button>
      </div>
    );
  }
  return (
    <div className={styles.mapBox}>
      <ExploreMap
        trails={mapTrails}
        titles={titles}
        hoveredId={null}
        selectedId={selectedId}
        getInitialView={() => null}
        fitKey="park"
        fitToResults
        follow={false}
        showFollow={false}
        onFollowChange={() => undefined}
        onSelect={setSelectedId}
        onOpen={(id) => {
          const trail = byId.get(id);
          if (trail) router.push(trailHref(trail));
        }}
        onViewChange={() => undefined}
        onBoundsChange={() => undefined}
      />
    </div>
  );
}
