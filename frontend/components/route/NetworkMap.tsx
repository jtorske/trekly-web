"use client";

import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { ExpressionSpecification, Map as MapLibreMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { DIFFICULTY_COLOURS, LIT_COLOUR, networkBounds, networkGeoJSON } from "@/lib/skiNetwork";
import type { SeasonMode, TrailNetwork } from "@/lib/trailsApi";
import styles from "./NetworkMap.module.css";

/** OpenFreeMap, as on Explore (app/trail-list/ExploreMap.tsx): allowed in connect-src. */
const STYLE_URLS: Record<SeasonMode, string> = {
  summer: "https://tiles.openfreemap.org/styles/positron",
  winter: "https://tiles.openfreemap.org/styles/fiord",
};
/** See ExploreMap: the bundler moves MapLibre's worker, so point it at the emitted file. */
const WORKER_URL = new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).href;

/** Room for the legend (top left), the note (bottom) and the lodge label (right of its marker). */
const FIT_PADDING = { top: 40, right: 110, bottom: 110, left: 40 };

const CASING: Record<SeasonMode, string> = { summer: "#fefae0", winter: "#e2e9f3" };
const LABEL: Record<SeasonMode, { text: string; halo: string }> = {
  summer: { text: "#283618", halo: "#fefae0" },
  winter: { text: "#eef3f8", halo: "#0f1d33" },
};

const colour: ExpressionSpecification = [
  "match",
  ["get", "difficulty"],
  "easy",
  DIFFICULTY_COLOURS.easy,
  "intermediate",
  DIFFICULTY_COLOURS.intermediate,
  "difficult",
  DIFFICULTY_COLOURS.difficult,
  DIFFICULTY_COLOURS.unknown,
];

/** Line width by zoom, a little more for the main named trails. */
function width(minor: number, major: number): ExpressionSpecification {
  const w = (k: number): ExpressionSpecification => ["case", ["get", "major"], major * k, minor * k];
  return ["interpolate", ["linear"], ["zoom"], 12, w(0.7), 15, w(1.4), 17, w(2.4)];
}

/**
 * A ski trail network on a full-screen MapLibre map: every trail coloured
 * by difficulty (same colours as the static map), lit trails glowing, trail
 * names along the lines, and the lodge marked. Loaded only when opened.
 */
export default function NetworkMap({ network, season }: { network: TrailNetwork; season: SeasonMode }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const container = containerRef.current;
    const bounds = networkBounds(network);
    if (!container || !bounds) return;
    if (maplibregl.getWorkerUrl() !== WORKER_URL) maplibregl.setWorkerUrl(WORKER_URL);
    let map: MapLibreMap;
    try {
      map = new maplibregl.Map({
        container,
        style: STYLE_URLS[season],
        bounds,
        fitBoundsOptions: { padding: FIT_PADDING },
        attributionControl: { compact: false },
        dragRotate: false,
        pitchWithRotate: false,
      });
    } catch {
      queueMicrotask(() => setFailed(true));
      return;
    }
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.on("load", () => {
      // The dialog may still have been laying out when the map was made: fit again at its real size.
      map.resize();
      map.fitBounds(bounds, { padding: FIT_PADDING, duration: 0 });
      map.addSource("network", {
        type: "geojson",
        data: networkGeoJSON(network),
        attribution: "Ski trails © OpenStreetMap contributors (ODbL)",
      });
      map.addLayer({
        id: "network-lit",
        type: "line",
        source: "network",
        filter: ["get", "lit"],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": LIT_COLOUR, "line-opacity": 0.75, "line-width": width(9, 10.5) },
      });
      map.addLayer({
        id: "network-casing",
        type: "line",
        source: "network",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": CASING[season], "line-width": width(3.6, 4.8) },
      });
      map.addLayer({
        id: "network-line",
        type: "line",
        source: "network",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": colour, "line-width": width(2, 3) },
      });
      map.addLayer({
        id: "network-names",
        type: "symbol",
        source: "network",
        filter: ["has", "name"],
        minzoom: 13,
        layout: {
          "symbol-placement": "line",
          "text-field": ["get", "name"],
          "text-font": ["Noto Sans Bold"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 13, 11, 16, 14],
          "symbol-spacing": 280,
        },
        paint: { "text-color": LABEL[season].text, "text-halo-color": LABEL[season].halo, "text-halo-width": 1.6 },
      });
    });
    if (network.lodge) {
      const el = document.createElement("div");
      el.className = styles.lodge;
      const dot = document.createElement("span");
      dot.className = styles.lodgeDot;
      const name = document.createElement("span");
      name.className = styles.lodgeName;
      name.textContent = network.lodge.name;
      el.append(dot, name);
      new maplibregl.Marker({ element: el, anchor: "left", offset: [-9, 0] })
        .setLngLat([network.lodge.at[1], network.lodge.at[0]])
        .addTo(map);
    }
    return () => map.remove();
  }, [network, season]);

  if (failed) {
    return <p className={styles.failed}>The interactive map needs WebGL, which this browser doesn&apos;t have turned on.</p>;
  }
  // MapLibre sets position: relative on its container, so the frame does the positioning.
  return (
    <div className={styles.frame}>
      <div ref={containerRef} className={styles.map} />
    </div>
  );
}
