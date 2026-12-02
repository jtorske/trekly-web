"use client";

import { useEffect, useState } from "react";
import ui from "@/components/ui.module.css";
import { getTrailRoute, trailRouteGpxUrl, type TrailDetail, type TrailRoute as Route } from "@/lib/trailsApi";
import type { UnitSystem } from "@/lib/units";
import ElevationChart from "./ElevationChart";
import styles from "./TrailRoute.module.css";

export const GPX_NOTE = "For planning only. Carry a map and check conditions.";

const CAPTION: Record<string, string> = {
  out_and_back: "Elevation, one way to the turnaround",
  loop: "Elevation around the loop",
  point_to_point: "Elevation from start to finish",
};

function checkedLabel(iso: string): string {
  const date = new Date(`${iso}T12:00:00`);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleDateString("en-CA", { year: "numeric", month: "long", day: "numeric" });
}

/**
 * The trail page's route section: the route map, an elevation chart and a
 * GPX download, for trails whose route passed validation (backend
 * app/route_lines.py). Trails without one render nothing. The map image is
 * left out when it's already the page's hero (no photo). A written trailhead
 * access note (e.g. reached by boat) sits under the heading. In winter mode the
 * page hides this section when the winter route ends early (hideSummerStats).
 */
export default function TrailRoute({
  trail,
  units,
  className,
}: {
  trail: TrailDetail;
  units: UnitSystem;
  className?: string;
}) {
  const [loaded, setLoaded] = useState<{ id: string; route: Route | null } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    getTrailRoute(trail.id, controller.signal)
      .then((route) => setLoaded({ id: trail.id, route }))
      .catch(() => {
        if (!controller.signal.aborted) setLoaded({ id: trail.id, route: null });
      });
    return () => controller.abort();
  }, [trail.id]);

  const route = loaded?.id === trail.id ? loaded.route : null;
  if (!route?.line || !route.route_source) return null;
  const map = trail.photo ? trail.route_map : null;
  const source = route.route_source;
  const elevation = route.elevation_source;

  return (
    <section className={`${className ?? ""} ${styles.section}`} aria-labelledby="trail-route-title">
      <h2 id="trail-route-title" className={styles.title}>
        Route
      </h2>

      {route.trailhead_note && (
        <p className={styles.access}>
          <strong>Trailhead{route.trailhead_name ? `: ${route.trailhead_name}` : ""}.</strong>{" "}
          {route.trailhead_note.replace(/\.?$/, ".")}
        </p>
      )}

      {map && (
        <figure className={styles.map}>
          {/* eslint-disable-next-line @next/next/no-img-element -- pre-sized renditions; srcset picks medium or full */}
          <img
            src={map.hero_url}
            srcSet={map.medium_url ? `${map.medium_url} 1000w, ${map.hero_url} 1600w` : undefined}
            sizes="(max-width: 48rem) 100vw, 48rem"
            width={map.width}
            height={map.height}
            loading="lazy"
            decoding="async"
            alt={`Map of the ${trail.name} route with the trailhead and high point marked`}
          />
        </figure>
      )}

      {route.profile.length >= 2 && (
        <ElevationChart
          profile={route.profile}
          units={units}
          caption={CAPTION[route.route_type ?? ""] ?? "Elevation along the route"}
        />
      )}

      <div className={styles.gpx}>
        <a className={ui.secondary} href={trailRouteGpxUrl(trail.id)} download>
          Download GPX
        </a>
        <p className={styles.note}>{GPX_NOTE}</p>
      </div>

      <dl className={styles.credits}>
        <div>
          <dt>Route</dt>
          <dd>
            {source.dataset_url ? (
              <a href={source.dataset_url} target="_blank" rel="noopener noreferrer">
                {source.label}
              </a>
            ) : (
              source.label
            )}
            . {source.attribution}{" "}
            <a href={source.licence_url} target="_blank" rel="noopener noreferrer" title={source.licence}>
              Licence
            </a>
          </dd>
        </div>
        {elevation && (
          <div>
            <dt>Elevation</dt>
            <dd>
              {elevation.label}. {elevation.attribution}{" "}
              <a href={elevation.licence_url} target="_blank" rel="noopener noreferrer" title={elevation.licence}>
                Licence
              </a>
            </dd>
          </div>
        )}
        {route.checked_on && (
          <div>
            <dt>Checked</dt>
            <dd>{checkedLabel(route.checked_on)}</dd>
          </div>
        )}
      </dl>
    </section>
  );
}
