"use client";

import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { ExpressionSpecification, GeoJSONSource, LngLatBoundsLike, Map as MapLibreMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { Bounds, MapView } from "@/lib/exploreFilters";
import { TERRAIN_COLORS, TERRAIN_LABELS, type Terrain } from "@/lib/terrain";
import type { TrailSearchItem } from "@/lib/trailsApi";
import { CANADA_BOUNDS, CANADA_PADDING, canadaMinZoom, constrainView } from "@/lib/canadaMap";
import { popupFacts } from "@/lib/mapPopup";
import type { UnitSystem } from "@/lib/units";
import styles from "./page.module.css";
import { trailHref } from "@/lib/site";
import { seasonPhoto } from "@/lib/trailPhoto";
import { useThemeSeason } from "@/lib/useThemeSeason";
import type { SeasonMode } from "@/lib/trailsApi";

/**
 * OpenFreeMap: free OpenStreetMap vector tiles, no key or view limits, and
 * commercial use allowed with attribution, which MapLibre shows from the
 * tiles' own metadata. Everything (style, tiles, fonts, sprites) comes from
 * this one host, which next.config.ts allows in connect-src.
 */
const STYLE_URLS: Record<SeasonMode, string> = {
  summer: "https://tiles.openfreemap.org/styles/positron",
  // The winter theme's navy page: OpenFreeMap's cool dark-blue style.
  winter: "https://tiles.openfreemap.org/styles/fiord",
};

/**
 * Marker colours that read on each style (difficulty colours are the same in
 * both), and the veil over everything outside Canada: the page's own cream
 * or navy, so Canada stands out and the labels beyond it stay readable, dimmed.
 */
const MARKER_PAINT: Record<SeasonMode, { cluster: string; clusterText: string; ring: string; mask: string; maskOpacity: number }> = {
  summer: { cluster: "#283618", clusterText: "#fefae0", ring: "#ffffff", mask: "#fefae0", maskOpacity: 0.78 },
  winter: { cluster: "#eef3f8", clusterText: "#0f1d33", ring: "#0f1d33", mask: "#0f1d33", maskOpacity: 0.6 },
};

/** Our own sources and layers, carried over when the theme swaps the base style. */
const OWN_SOURCES = ["outside-canada", "trails", "off-season", "focus"];
const OWN_LAYERS = ["outside-canada", "off-points", "clusters", "cluster-count", "points", "focus"];
/**
 * The veil: everywhere but Canada's land and waters (Natural Earth, public
 * domain; built by scripts/canada_mask.py). Fetched once the map has loaded.
 */
const OUTSIDE_CANADA_URL = "/geo/outside-canada.json";

function paintMarkers(map: MapLibreMap, theme: SeasonMode) {
  const paint = MARKER_PAINT[theme];
  map.setPaintProperty("outside-canada", "fill-color", paint.mask);
  map.setPaintProperty("outside-canada", "fill-opacity", paint.maskOpacity);
  map.setPaintProperty("clusters", "circle-color", paint.cluster);
  map.setPaintProperty("clusters", "circle-stroke-color", paint.clusterText);
  map.setPaintProperty("cluster-count", "text-color", paint.clusterText);
  map.setPaintProperty("points", "circle-stroke-color", paint.ring);
  map.setPaintProperty("off-points", "circle-stroke-color", paint.ring);
}
/** Canada, for a first load with nothing to fit to yet. */
const toLngLat = (b: Bounds): LngLatBoundsLike => [
  [b.west, b.south],
  [b.east, b.north],
];
const CANADA = toLngLat(CANADA_BOUNDS);
/** Near me: about 150 km across on a phone, more on a wide screen. */
const NEAR_ZOOM = 8;
/** A home province never opens closer than this (Prince Edward Island). */
const AREA_MAX_ZOOM = 7.5;
/** After a focus moves the map, the next results are for that area: don't fit them elsewhere. */
const FOCUS_HOLD_MS = 1500;
const FIT_PADDING = 56;
const CLUSTER_MAX_ZOOM = 11;
/** Trails this close (about 300 m) share a trailhead: zooming won't part them. */
const SAME_SPOT_DEGREES = 0.003;
/** The list follows the map once it settles, not on every frame of a pan. */
const AREA_DEBOUNCE_MS = 300;
/**
 * MapLibre looks for its worker next to its own file at runtime, which the
 * bundler moves, so it ends up loading the page as the worker. This static
 * reference makes the build emit the worker and gives its real URL.
 */
const WORKER_URL = new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).href;

type PointProps = { id: string; terrain: Terrain };
type Point = GeoJSON.Feature<GeoJSON.Point, PointProps>;

function toFeatures(trails: TrailSearchItem[]): GeoJSON.FeatureCollection<GeoJSON.Point, PointProps> {
  return {
    type: "FeatureCollection",
    features: trails.flatMap((trail): Point[] =>
      trail.latitude == null || trail.longitude == null
        ? []
        : [{
            type: "Feature",
            geometry: { type: "Point", coordinates: [trail.longitude, trail.latitude] },
            properties: { id: trail.id, terrain: trail.terrain },
          }],
    ),
  };
}


const NONE: ReadonlySet<string> = new Set();
/** Trails that don't suit the season: small grey dots of their own, under the rest and never in their clusters. */
const OFF_SEASON_COLOR = "#9a9a8e";

/** The clustered markers and the greyed-out ones. */
function bySeason(trails: TrailSearchItem[], off: ReadonlySet<string>) {
  return { main: trails.filter((t) => !off.has(t.id)), off: trails.filter((t) => off.has(t.id)) };
}

/** Marker colour by difficulty (the legend and the cards' chips agree). */
const TERRAIN_COLOR: ExpressionSpecification = [
  "match",
  ["get", "terrain"],
  "easy",
  TERRAIN_COLORS.easy,
  "moderate",
  TERRAIN_COLORS.moderate,
  "difficult",
  TERRAIN_COLORS.difficult,
  TERRAIN_COLORS.extreme,
];

/** The marker popup, built from DOM nodes so trail data never becomes HTML. */
function popupContent(
  trail: TrailSearchItem,
  title: string,
  onOpen: (id: string) => void,
  { winter, units }: { winter: boolean; units: UnitSystem },
): HTMLElement {
  const root = document.createElement("div");
  root.className = styles.popup;
  const href = trailHref(trail);
  const photo = seasonPhoto(trail, winter);
  if (photo) {
    const img = document.createElement("img");
    img.className = styles.popupPhoto;
    img.src = photo.thumb_url;
    img.alt = "";
    img.width = 240;
    img.height = 135;
    img.decoding = "async";
    img.addEventListener("error", () => img.remove());
    root.append(img);
  }
  const body = document.createElement("div");
  body.className = styles.popupBody;
  const name = document.createElement("p");
  name.className = styles.popupName;
  name.textContent = title;
  body.append(name);
  // Difficulty, distance and winter activities: only what's known, and no row at all without any.
  const { terrain, facts } = popupFacts(trail, { winter, units });
  if (terrain || facts.length) {
    const meta = document.createElement("p");
    meta.className = styles.popupMeta;
    if (terrain) {
      const chip = document.createElement("span");
      chip.className = `${styles.terrainTag} ${styles[terrain]}`;
      chip.textContent = TERRAIN_LABELS[terrain];
      meta.append(chip);
    }
    if (facts.length) {
      // One run of text, so a wrapped line never starts with a separator.
      const item = document.createElement("span");
      item.className = styles.popupFacts;
      item.textContent = facts.join(" · ");
      meta.append(item);
    }
    body.append(meta);
  }
  const link = document.createElement("a");
  link.className = styles.popupLink;
  link.href = href;
  link.textContent = "View trail →";
  link.addEventListener("click", (event) => {
    // A plain click stays in the app; new-tab clicks keep the browser's behaviour.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpen(trail.id);
  });
  body.append(link);
  root.append(body);
  return root;
}

/** Several trails from one trailhead: a list to pick from. */
function groupContent(trails: TrailSearchItem[], titles: Map<string, string>, onPick: (id: string) => void): HTMLElement {
  const root = document.createElement("div");
  root.className = `${styles.popup} ${styles.popupGroup}`;
  const heading = document.createElement("p");
  heading.className = styles.popupGroupHeading;
  heading.textContent = `${trails.length} trails from here`;
  const list = document.createElement("ul");
  for (const trail of trails) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = styles.popupGroupItem;
    const name = document.createElement("span");
    name.textContent = titles.get(trail.id) ?? trail.name;
    button.append(name);
    if (trail.terrain in TERRAIN_LABELS) {
      const chip = document.createElement("span");
      chip.className = `${styles.terrainTag} ${styles[trail.terrain]}`;
      chip.textContent = TERRAIN_LABELS[trail.terrain];
      button.append(chip);
    }
    button.addEventListener("click", () => onPick(trail.id));
    item.append(button);
    list.append(item);
  }
  root.append(heading, list);
  return root;
}

export interface ExploreMapProps {
  trails: TrailSearchItem[];
  /** Trails shown after the season's own ones ("Show them"): greyed out. */
  offSeasonIds?: ReadonlySet<string>;
  /** Winter mode: popups show a trail's winter photo and activities when it has them. */
  winter?: boolean;
  /** For the popup's distance. */
  units?: UnitSystem;
  /**
   * Where to open when there's no map= in the URL: the hiker's home
   * province. "pending" while it's still loading (the first fit waits for
   * it); null or left out for none. Used once, and only if the map hasn't moved yet.
   */
  defaultArea?: Bounds | null | "pending";
  /** Near me: the hiker's position. The map moves there when it's new. */
  nearPoint?: { lat: number; lng: number } | null;
  titles: Map<string, string>;
  /** The card under the pointer or keyboard focus. */
  hoveredId: string | null;
  /** The trail picked on the map (its card is highlighted too). */
  selectedId: string | null;
  /**
   * Where to start, read when the map mounts (the URL's map=, so a shared
   * link or a trip to the list and back keeps its place); null fits the map
   * to the first results instead.
   */
  getInitialView: () => MapView | null;
  /**
   * Changes when the results are for a new search (not a new map area);
   * null while a search is loading. With `fitToResults` the map fits itself
   * to each new set; without, it only notes the key, so the set isn't fitted
   * later either.
   */
  fitKey: string | null;
  fitToResults: boolean;
  /** "Search as I move the map". */
  follow: boolean;
  /** False hides that toggle (a park page's map, which doesn't search). */
  showFollow?: boolean;
  onFollowChange: (follow: boolean) => void;
  onSelect: (id: string | null) => void;
  onOpen: (id: string) => void;
  onViewChange: (view: MapView) => void;
  /** The visible area: on load, then after each move settles. Null when there is no map. */
  onBoundsChange: (bounds: Bounds | null) => void;
}

function visibleBounds(map: MapLibreMap): Bounds {
  const b = map.getBounds();
  return { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() };
}

export default function ExploreMap(props: ExploreMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const groupRef = useRef<maplibregl.Popup | null>(null);
  // The latest props, for the map's own event handlers (bound once).
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });
  const fittedKey = useRef<string | null>(null);
  // Still on the view it opened on (no map= link, not moved by hand or by a fit).
  const atDefault = useRef(false);
  // Fits wait until then: a focus just moved the map, and its area's results are coming.
  const holdFitsUntil = useRef(0);
  const nearKey = useRef<string | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  // Read once, so the first fit knows whether a position was given.
  const initialViewRef = useRef<MapView | null>(null);
  const theme = useThemeSeason();
  // The theme the base style was last loaded for.
  const styledFor = useRef<SeasonMode>(theme);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const initial = latest.current.getInitialView();
    initialViewRef.current = initial;
    atDefault.current = !initial;
    // Straight from <html>: on the first render the hook still says summer (hydration).
    styledFor.current = document.documentElement.dataset.season === "winter" ? "winter" : "summer";
    if (maplibregl.getWorkerUrl() !== WORKER_URL) maplibregl.setWorkerUrl(WORKER_URL);
    // Kept to Canada: no further out than the whole country, and never
    // panned off it. Not maxBounds: fixed edge limits wide enough for all of
    // Canada on a square pane would reach Texas when zoomed in.
    let minZoom = canadaMinZoom(container.clientWidth, container.clientHeight);
    let map: MapLibreMap;
    try {
      map = new maplibregl.Map({
        container,
        style: STYLE_URLS[styledFor.current],
        ...(initial
          ? { center: [initial.lng, initial.lat], zoom: initial.zoom }
          : { bounds: CANADA, fitBoundsOptions: { padding: CANADA_PADDING } }),
        minZoom,
        renderWorldCopies: false,
        // Replaces MapLibre's own constrain, which is also what applies minZoom.
        transformConstrain: (lngLat, zoom) => {
          const view = constrainView(lngLat.lng, lngLat.lat, zoom, container.clientWidth, container.clientHeight, minZoom);
          return { center: new maplibregl.LngLat(view.lng, view.lat), zoom: view.zoom };
        },
        attributionControl: { compact: false },
        dragRotate: false,
        pitchWithRotate: false,
        cooperativeGestures: false,
      });
    } catch {
      // No WebGL: the list still works on its own, unfiltered by area.
      queueMicrotask(() => {
        setFailed(true);
        latest.current.onBoundsChange(null);
      });
      return;
    }
    mapRef.current = map;
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");

    map.on("load", () => {
      // The veil outside Canada, under our markers; its outline comes in on its own.
      map.addSource("outside-canada", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({
        id: "outside-canada",
        type: "fill",
        source: "outside-canada",
        paint: { "fill-color": MARKER_PAINT.summer.mask, "fill-opacity": MARKER_PAINT.summer.maskOpacity },
      });
      fetch(OUTSIDE_CANADA_URL)
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
        .then((mask: GeoJSON.Feature) => {
          map.getSource<GeoJSONSource>("outside-canada")?.setData(mask);
        })
        .catch(() => undefined); // Only the fade is lost.
      map.addSource("trails", {
        type: "geojson",
        data: toFeatures(bySeason(latest.current.trails, latest.current.offSeasonIds ?? NONE).main),
        cluster: true,
        clusterRadius: 44,
        clusterMaxZoom: CLUSTER_MAX_ZOOM,
      });
      map.addSource("off-season", {
        type: "geojson",
        data: toFeatures(bySeason(latest.current.trails, latest.current.offSeasonIds ?? NONE).off),
      });
      map.addLayer({
        id: "off-points",
        type: "circle",
        source: "off-season",
        paint: {
          "circle-color": OFF_SEASON_COLOR,
          "circle-opacity": 0.75,
          "circle-radius": 5,
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 1.5,
        },
      });
      // The hovered and picked trails, never clustered, drawn on top.
      map.addSource("focus", { type: "geojson", data: toFeatures([]) });
      map.addLayer({
        id: "clusters",
        type: "circle",
        source: "trails",
        filter: ["has", "point_count"],
        paint: {
          "circle-color": "#283618",
          "circle-opacity": 0.88,
          "circle-radius": ["step", ["get", "point_count"], 15, 10, 19, 30, 24],
          "circle-stroke-color": "#fefae0",
          "circle-stroke-width": 2,
        },
      });
      map.addLayer({
        id: "cluster-count",
        type: "symbol",
        source: "trails",
        filter: ["has", "point_count"],
        layout: { "text-field": ["get", "point_count_abbreviated"], "text-font": ["Noto Sans Bold"], "text-size": 13 },
        paint: { "text-color": "#fefae0" },
      });
      map.addLayer({
        id: "points",
        type: "circle",
        source: "trails",
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-color": TERRAIN_COLOR,
          "circle-radius": 7,
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2,
        },
      });
      map.addLayer({
        id: "focus",
        type: "circle",
        source: "focus",
        paint: {
          "circle-color": TERRAIN_COLOR,
          "circle-radius": 10,
          "circle-stroke-color": "#bc6c25",
          "circle-stroke-width": 3.5,
        },
      });

      const showGroup = (ids: string[], at: [number, number]) => {
        const group = latest.current.trails.filter((t) => ids.includes(t.id));
        groupRef.current?.remove();
        groupRef.current = new maplibregl.Popup({ offset: 16, maxWidth: "280px", className: styles.mapPopup })
          .setLngLat(at)
          .setDOMContent(
            groupContent(group, latest.current.titles, (id) => {
              groupRef.current?.remove();
              latest.current.onSelect(id);
            }),
          )
          .addTo(map);
      };

      map.on("click", "clusters", async (event) => {
        const feature = event.features?.[0];
        if (!feature) return;
        const center = (feature.geometry as GeoJSON.Point).coordinates as [number, number];
        const source = map.getSource<GeoJSONSource>("trails");
        const clusterId = feature.properties.cluster_id as number;
        const count = feature.properties.point_count as number;
        const leaves = (await source?.getClusterLeaves(clusterId, count, 0)) ?? [];
        const coords = leaves.map((leaf) => (leaf.geometry as GeoJSON.Point).coordinates);
        const span = Math.max(
          Math.max(...coords.map((c) => c[0])) - Math.min(...coords.map((c) => c[0])),
          Math.max(...coords.map((c) => c[1])) - Math.min(...coords.map((c) => c[1])),
        );
        if (coords.length && span < SAME_SPOT_DEGREES) {
          showGroup(leaves.map((leaf) => leaf.properties?.id as string), center);
          return;
        }
        const zoom = await source?.getClusterExpansionZoom(clusterId);
        if (zoom != null) map.easeTo({ center, zoom });
      });
      const pick = (event: maplibregl.MapLayerMouseEvent) => {
        // Trails sharing a trailhead stack under one dot: offer them all.
        const ids = [...new Set((event.features ?? []).map((f) => f.properties.id as string))];
        if (ids.length > 1) showGroup(ids, [event.lngLat.lng, event.lngLat.lat]);
        else if (ids[0]) latest.current.onSelect(ids[0]);
      };
      map.on("click", "points", pick);
      map.on("click", "off-points", pick);
      map.on("click", "focus", pick);
      for (const layer of ["clusters", "points", "off-points", "focus"]) {
        map.on("mouseenter", layer, () => (map.getCanvas().style.cursor = "pointer"));
        map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
      }
      paintMarkers(map, styledFor.current);
      setReady(true);
    });

    // The size and position are known already, before any tiles: the list
    // can search this area straight away.
    latest.current.onBoundsChange(visibleBounds(map));
    let areaTimer: number | undefined;
    map.on("movestart", (event) => {
      // Dragged, scrolled or pinched: the hiker has picked their own view.
      if ((event as { originalEvent?: Event }).originalEvent) atDefault.current = false;
    });
    map.on("moveend", () => {
      const center = map.getCenter();
      latest.current.onViewChange({ lat: center.lat, lng: center.lng, zoom: map.getZoom() });
      window.clearTimeout(areaTimer);
      areaTimer = window.setTimeout(() => latest.current.onBoundsChange(visibleBounds(map)), AREA_DEBOUNCE_MS);
    });
    map.on("error", (event) => {
      // A missing tile now and then is fine; a style that never loads is not.
      if (!map.isStyleLoaded() && !map.loaded()) console.warn("Map:", event.error?.message);
    });

    // The pane resizes with the layout (Map/List toggle, sidebar width).
    // A resize changes the visible area without a moveend.
    const observer = new ResizeObserver(() => {
      map.resize();
      minZoom = canadaMinZoom(container.clientWidth, container.clientHeight);
      map.setMinZoom(minZoom);
      window.clearTimeout(areaTimer);
      areaTimer = window.setTimeout(() => latest.current.onBoundsChange(visibleBounds(map)), AREA_DEBOUNCE_MS);
    });
    observer.observe(container);
    return () => {
      window.clearTimeout(areaTimer);
      observer.disconnect();
      popupRef.current?.remove();
      groupRef.current?.remove();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // The Summer/Winter theme changed: swap the base map, keeping our layers.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || styledFor.current === theme) return;
    styledFor.current = theme;
    map.setStyle(STYLE_URLS[theme], {
      transformStyle: (previous, next) => {
        if (!previous) return next;
        const sources = { ...next.sources };
        for (const id of OWN_SOURCES) if (previous.sources[id]) sources[id] = previous.sources[id];
        const own = previous.layers.filter((layer) => OWN_LAYERS.includes(layer.id));
        return { ...next, sources, layers: [...next.layers, ...own] };
      },
    });
    map.once("style.load", () => {
      if (styledFor.current === theme) paintMarkers(map, theme);
    });
  }, [theme, ready]);

  // New results: update the markers, and fit to them when it's a new search.
  const { trails, offSeasonIds, fitKey, fitToResults } = props;
  const defaultArea = props.defaultArea ?? null;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const { main, off } = bySeason(trails, offSeasonIds ?? NONE);
    map.getSource<GeoJSONSource>("trails")?.setData(toFeatures(main));
    map.getSource<GeoJSONSource>("off-season")?.setData(toFeatures(off));
    if (fitKey === null || fitKey === fittedKey.current) return;
    const first = fittedKey.current === null;
    // Waiting to hear whether there's a home province to open on.
    if (atDefault.current && defaultArea === "pending") return;
    fittedKey.current = fitKey;
    // A shared or reloaded link keeps its map position, and results from
    // the map's own area are on screen already, as are a focus's.
    if ((first && initialViewRef.current) || !fitToResults || Date.now() < holdFitsUntil.current) return;
    // Opening on the home province instead (its own effect moves there).
    if (atDefault.current && defaultArea) return;
    atDefault.current = false;
    const located = trails.filter((t) => t.latitude != null && t.longitude != null);
    if (!located.length) return;
    const bounds = new maplibregl.LngLatBounds();
    for (const trail of located) bounds.extend([trail.longitude!, trail.latitude!]);
    map.fitBounds(bounds, { padding: FIT_PADDING, maxZoom: CLUSTER_MAX_ZOOM, duration: first ? 0 : 600 });
  }, [trails, offSeasonIds, fitKey, fitToResults, defaultArea, ready]);

  // The home province, once known: where the map opens, unless it has moved already.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !defaultArea || defaultArea === "pending" || !atDefault.current) return;
    atDefault.current = false;
    holdFitsUntil.current = Date.now() + FOCUS_HOLD_MS;
    map.fitBounds(toLngLat(defaultArea), { padding: FIT_PADDING, maxZoom: AREA_MAX_ZOOM, duration: 0 });
  }, [defaultArea, ready]);

  // Near me: to the hiker's position when it's new. A reloaded link with
  // map= keeps its place for the position it was saved with.
  const { nearPoint } = props;
  const nearLat = nearPoint?.lat;
  const nearLng = nearPoint?.lng;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    if (nearLat == null || nearLng == null) {
      nearKey.current = null;
      return;
    }
    const key = `${nearLat.toFixed(3)},${nearLng.toFixed(3)}`;
    if (key === nearKey.current) return;
    const firstSeen = nearKey.current === null && fittedKey.current === null;
    nearKey.current = key;
    if (firstSeen && initialViewRef.current) return;
    atDefault.current = false;
    holdFitsUntil.current = Date.now() + FOCUS_HOLD_MS;
    map.easeTo({ center: [nearLng, nearLat], zoom: NEAR_ZOOM, duration: 600 });
  }, [nearLat, nearLng, ready]);

  // Hover and selection: the focus layer, and the selected trail's popup.
  const { hoveredId, selectedId } = props;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const ids = new Set([hoveredId, selectedId].filter(Boolean));
    map.getSource<GeoJSONSource>("focus")?.setData(toFeatures(trails.filter((t) => ids.has(t.id))));
  }, [hoveredId, selectedId, trails, ready]);

  useEffect(() => {
    const map = mapRef.current;
    // Cleared first, so the old popup's close doesn't read as "deselect".
    const previous = popupRef.current;
    popupRef.current = null;
    previous?.remove();
    groupRef.current?.remove();
    if (!map || !ready || !selectedId) return;
    const trail = latest.current.trails.find((t) => t.id === selectedId);
    if (!trail || trail.latitude == null || trail.longitude == null) return;
    const popup = new maplibregl.Popup({ offset: 14, maxWidth: "260px", focusAfterOpen: false, className: styles.mapPopup })
      .setLngLat([trail.longitude, trail.latitude])
      .setDOMContent(
        popupContent(
          trail,
          latest.current.titles.get(trail.id) ?? trail.name,
          (id) => latest.current.onOpen(id),
          { winter: Boolean(latest.current.winter), units: latest.current.units ?? "metric" },
        ),
      )
      .addTo(map);
    popup.on("close", () => {
      // Closed by its × or a click elsewhere on the map, not by a new pick.
      if (popupRef.current === popup) latest.current.onSelect(null);
    });
    popupRef.current = popup;
  }, [selectedId, ready]);

  if (failed) {
    return (
      <div className={styles.mapPlaceholder} role="status">
        <p>The map couldn&apos;t load in this browser. The list has every trail.</p>
      </div>
    );
  }

  return (
    <div className={styles.mapFrame}>
      <div ref={containerRef} className={styles.mapCanvas} role="region" aria-label="Map of the trails in the list" />
      {!ready && (
        <div className={`${styles.mapPlaceholder} ${styles.mapLoading}`} aria-hidden="true">
          <span>Loading map…</span>
        </div>
      )}
      {ready && props.showFollow !== false && (
        <label className={styles.followToggle}>
          <input
            type="checkbox"
            checked={props.follow}
            onChange={(event) => props.onFollowChange(event.target.checked)}
          />
          Search as I move the map
        </label>
      )}
      <ul className={styles.legend} aria-label="Marker colours">
        {(Object.keys(TERRAIN_LABELS) as Terrain[]).map((terrain) => (
          <li key={terrain}>
            <span className={styles.legendDot} style={{ background: TERRAIN_COLORS[terrain] }} aria-hidden="true" />
            {TERRAIN_LABELS[terrain]}
          </li>
        ))}
      </ul>
    </div>
  );
}
