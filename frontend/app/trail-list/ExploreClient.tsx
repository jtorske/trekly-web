"use client";

import {
  startTransition,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import { useFavouriteParks } from "@/lib/useFavouriteParks";
import ui from "@/components/ui.module.css";
import GuideLauncher from "@/components/guide/GuideLauncher";
import { WHATS_NEW_DOCK_ID } from "@/lib/announcements";
import AtesInfo from "@/components/AtesInfo";
import { WINTER_ACTIVITY_ICONS } from "@/components/WinterBadge";
import { Snowflake, Sun } from "lucide-react";
import { useSeasonMode } from "@/lib/useSeasonMode";
import { offSeasonLabel, othersSummary, parseStoredMode, splitBySeason, withoutSeasonLink } from "@/lib/seasonMode";
import {
  PARK_TYPE_LABELS,
  PROVINCE_NAMES,
  SIMPLE_TERRAIN_LABEL,
  TRIP_LABELS,
  WINTER_ACTIVITY_LABELS,
  WITHIN_OPTIONS,
  activeFilterCount,
  clearFilters,
  exploreSearch,
  formatMapView,
  keepViewParams,
  parseExploreParams,
  parseExploreView,
  parseFollowMap,
  parseMapView,
  provinceOrder,
  quickParks,
  searchAreaFor,
  shouldPreselectFavourites,
  toggle,
  toggleTrip,
  withProvinces,
  withViewParam,
  exploreRequest,
  exploreRequestKey,
  withinLabel,
  withoutNear,
  type Bounds,
  type ExploreFilters,
  type ExploreView,
  type MapView,
} from "@/lib/exploreFilters";
import { trailHref } from "@/lib/site";
import { useSavedTrails } from "@/lib/useSavedTrails";
import { TERRAIN_LABELS, type Terrain } from "@/lib/terrain";
import { TRAIL_SORT_LABELS, sortTrails, trailTitles, type TrailSort } from "@/lib/trailOrder";
import { parkHref, provinceHref } from "@/lib/places";
import {
  searchExplore,
  type ParkTypeFilter,
  type TrailFacets,
  type TrailSearchItem,
  type SeasonMode,
  type TrailSearchRequest,
  type WinterActivity,
  type TripType,
} from "@/lib/trailsApi";
import type { UnitSystem } from "@/lib/units";
import { useUnits } from "@/lib/useUnits";
import { useProfile } from "@/lib/useProfile";
import { homeArea } from "@/lib/canadaMap";
import { SEARCH_TABS, searchTab, type SearchTab } from "@/lib/hikerSearch";
import { EXPLORE_SEARCH_ID, focusExploreSearch } from "@/lib/exploreSearchFocus";
import HikerResults from "./HikerResults";
import TrailCard, { TrailCardSkeleton } from "./TrailCard";
import styles from "./page.module.css";

// MapLibre is big and needs the browser: load it only when a map is on screen.
/**
 * Cards in the server HTML and the first (hydrating) render. The rest follow
 * in a low-priority update straight after, so a phone parses, hydrates and
 * paints ~24 cards before the first photo instead of every result.
 */
const FIRST_CARDS = 24;

const ExploreMap = dynamic(() => import("./ExploreMap"), {
  ssr: false,
  loading: () => (
    <div className={`${styles.mapPlaceholder} ${styles.mapLoading}`} aria-hidden="true">
      <span>Loading map…</span>
    </div>
  ),
});

const TERRAINS = Object.keys(TERRAIN_LABELS) as Terrain[];
const TRIPS = Object.keys(TRIP_LABELS) as TripType[];
const PARK_TYPES = Object.keys(PARK_TYPE_LABELS) as ParkTypeFilter[];
const MOBILE_QUERY = "(max-width: 640px)";
/** The list and the map side by side; narrower screens toggle between them. */
const SPLIT_QUERY = "(min-width: 1100px)";
const SKELETON_CARDS = 6;

function subscribeSplit(onChange: () => void) {
  const query = window.matchMedia(SPLIT_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
const isSplit = () => window.matchMedia(SPLIT_QUERY).matches;

function provinceName(code: string): string {
  return PROVINCE_NAMES[code] ?? code;
}

/**
 * A scroller that marks itself data-more while there's more below, for the
 * bottom fade (as on the profile). A callback ref: the list swaps elements
 * between loading, results and empty states.
 */
function useMoreBelow(nodeRef: { current: HTMLElement | null }) {
  return useCallback((node: HTMLElement | null) => {
    nodeRef.current = node;
    if (!node) return;
    const update = () => node.toggleAttribute("data-more", node.scrollTop + node.clientHeight < node.scrollHeight - 1);
    update();
    node.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(node);
    const content = node.firstElementChild;
    if (content) observer.observe(content);
    return () => {
      node.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [nodeRef]);
}

/** Lower-case, accents stripped: "gaspesie" finds "Gaspésie". */
function fold(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function FilterGroup<T extends string>({
  label,
  options,
  labels,
  value,
  onChange,
}: {
  label: string;
  options: T[];
  labels: Record<T, string>;
  value: T | undefined;
  onChange: (value: T | undefined) => void;
}) {
  return (
    <fieldset className={styles.filterGroup}>
      <legend className={styles.filterLegend}>{label}</legend>
      <div className={styles.filterChips}>
        <button type="button" className={styles.chip} aria-pressed={!value} onClick={() => onChange(undefined)}>
          All
        </button>
        {options.map((option) => (
          <button
            key={option}
            type="button"
            className={styles.chip}
            aria-pressed={value === option}
            onClick={() => onChange(option)}
          >
            {labels[option]}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/** Multi-select chips with counts. An option with no matches is greyed out
 * (and can't be picked) unless it's already selected. */
function CountChipGroup({
  label,
  options,
  selected,
  onToggle,
}: {
  label: string;
  options: { value: string; label: string; count: number | null }[];
  selected: string[];
  onToggle: (value: string) => void;
}) {
  return (
    <fieldset className={styles.filterGroup}>
      <legend className={styles.filterLegend}>{label}</legend>
      <div className={styles.filterChips}>
        {options.map((option) => {
          const on = selected.includes(option.value);
          return (
            <button
              key={option.value}
              type="button"
              className={styles.chip}
              aria-pressed={on}
              disabled={!on && option.count === 0}
              onClick={() => onToggle(option.value)}
            >
              {option.label}
              {option.count !== null && <span className={styles.chipCount}>{option.count}</span>}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

function ParkPicker({
  parks,
  selected,
  provinces,
  onToggle,
}: {
  parks: TrailFacets["parks"];
  selected: string[];
  provinces: string[];
  onToggle: (park: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const listId = useId();
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) searchRef.current?.focus();
  }, [open]);

  // Narrowed to the picked provinces; picked parks always stay visible.
  const inProvinces = parks.filter(
    (park) =>
      selected.includes(park.name) ||
      !provinces.length ||
      park.province_codes.some((code) => provinces.includes(code)),
  );
  const needle = fold(query.trim());
  const shown = needle ? inProvinces.filter((park) => fold(park.name).includes(needle)) : inProvinces;
  const summary =
    selected.length === 0 ? "Any park" : selected.length === 1 ? selected[0] : `${selected.length} parks`;

  return (
    <fieldset className={styles.filterGroup}>
      <legend className={styles.filterLegend}>Park</legend>
      <button
        type="button"
        className={styles.pickerButton}
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
      >
        <span className={styles.pickerSummary}>{summary}</span>
        <svg viewBox="0 0 20 20" aria-hidden="true" className={styles.pickerChevron}>
          <path d="M5 8l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </button>
      {open && (
        <div id={listId} className={styles.picker}>
          <input
            ref={searchRef}
            className={`${ui.input} ${styles.pickerSearch}`}
            type="search"
            placeholder={provinces.length ? `Search parks in ${provinces.map(provinceName).join(", ")}` : "Search parks"}
            aria-label="Search parks"
            autoComplete="off"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {shown.length === 0 ? (
            <p className={styles.pickerEmpty}>No parks match &ldquo;{query.trim()}&rdquo;.</p>
          ) : (
            <ul className={styles.pickerList}>
              {shown.map((park) => {
                const on = selected.includes(park.name);
                const disabled = !on && park.count === 0;
                return (
                  <li key={park.name}>
                    <label className={`${styles.pickerOption} ${disabled ? styles.pickerOptionOff : ""}`}>
                      <input type="checkbox" checked={on} disabled={disabled} onChange={() => onToggle(park.name)} />
                      <span className={styles.pickerName}>{park.name}</span>
                      <span className={styles.pickerMeta}>
                        {park.province_codes.join(", ")} · {park.count}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </fieldset>
  );
}

/** "stopped": turned off here, so a lingering near=1 mustn't re-ask. */
type GeoStatus = "idle" | "locating" | "on" | "denied" | "unavailable" | "stopped";

function NearMe({
  filters,
  status,
  units,
  onLocate,
  onStop,
  onWithin,
}: {
  filters: ExploreFilters;
  status: GeoStatus;
  units: UnitSystem;
  onLocate: () => void;
  onStop: () => void;
  onWithin: (value: number | undefined) => void;
}) {
  const unit = units === "imperial" ? "mi" : "km";
  const within = filters.within;
  return (
    <fieldset className={styles.filterGroup}>
      <legend className={styles.filterLegend}>Near me</legend>
      {filters.near && status === "on" ? (
        <>
          <div className={styles.filterChips}>
            <button type="button" className={styles.chip} aria-pressed={!within} onClick={() => onWithin(undefined)}>
              Any distance
            </button>
            {WITHIN_OPTIONS.map((value) => (
              <button
                key={value}
                type="button"
                className={styles.chip}
                aria-pressed={within?.value === value && within.unit === unit}
                onClick={() => onWithin(value)}
              >
                {value} {unit}
              </button>
            ))}
          </div>
          <button type="button" className={styles.textButton} onClick={onStop}>
            Stop using my location
          </button>
        </>
      ) : (
        <>
          <button type="button" className={styles.locateButton} onClick={onLocate} disabled={status === "locating"}>
            <svg viewBox="0 0 20 20" aria-hidden="true" className={styles.filterIcon}>
              <circle cx="10" cy="10" r="3" fill="currentColor" />
              <path
                d="M10 2.5v2.5M10 15v2.5M2.5 10H5M15 10h2.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
              <circle cx="10" cy="10" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
            </svg>
            {status === "locating" ? "Finding you…" : "Use my location"}
          </button>
          {status === "denied" && (
            <p className={styles.geoMessage} role="status">
              Location access is blocked. Allow it for Trekly in your browser to search near you.
            </p>
          )}
          {status === "unavailable" && (
            <p className={styles.geoMessage} role="status">
              We couldn&apos;t find your location. Try again in a moment.
            </p>
          )}
        </>
      )}
    </fieldset>
  );
}

/** The first page of results, fetched on the server for this URL. */
export interface ExploreInitial {
  /** exploreRequestKey() of the request it answers. */
  key: string;
  trails: TrailSearchItem[];
  total: number;
  /** Matches that don't suit the season (see TrailSearchResult). */
  others_total?: number;
  facets: TrailFacets;
}

function ExploreContent({ initial, season }: { initial: ExploreInitial | null; season: SeasonMode | null }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const filters = useMemo(() => parseExploreParams(new URLSearchParams(searchParams.toString())), [searchParams]);
  const { q, trip, terrain, sort } = filters;
  // Summer / Winter: their own choice, else the season (the server's answer
  // until the browser has its own, so the first search matches the HTML).
  const seasonState = useSeasonMode();
  const seasonMode: SeasonMode | null = seasonState.mode ?? season;
  const winterMode = seasonMode === "winter";
  // ?season=winter (e.g. a What's new "Try it" link) picks the toggle, the
  // same as tapping it, then leaves the URL.
  const seasonLink = useRef(searchParams.get("season"));
  const { season: currentSeason, setMode: setSeasonMode } = seasonState;
  useEffect(() => {
    if (seasonLink.current === null || currentSeason === null) return;
    const asked = parseStoredMode(seasonLink.current);
    seasonLink.current = null;
    if (asked) setSeasonMode(asked);
    const search = withoutSeasonLink(window.location.search);
    window.history.replaceState(null, "", `/trail-list${search}${window.location.hash}`);
  }, [currentSeason, setSeasonMode]);
  // "Show them": the trails that don't suit the mode, after the rest. For
  // this visit only, and back to hidden when the mode changes.
  const [othersShown, setOthersShown] = useState(false);
  const [othersMode, setOthersMode] = useState(seasonMode);
  if (othersMode !== seasonMode) {
    setOthersMode(seasonMode);
    setOthersShown(false);
  }
  // Winter filters stay in the URL in summer but don't apply, so they aren't counted.
  const activeFilters = activeFilterCount(
    winterMode ? filters : { ...filters, winterActivities: [], simpleTerrain: false },
  );
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();

  const [input, setInput] = useState(q);
  // Set while the box holds typing that hasn't reached the URL yet.
  const [typing, setTyping] = useState(false);
  const [seenQ, setSeenQ] = useState(q);
  if (q !== seenQ) {
    // The URL's search changed (a park link, Clear all, back button): show it.
    setSeenQ(q);
    if (!typing) setInput(q);
  }
  const savedTrails = useSavedTrails();
  const [units] = useUnits();
  const { status: authStatus } = useAuth();
  const { profile, loading: profileLoading } = useProfile();
  const resumedSave = useRef(false);
  const saveParam = searchParams.get("save");
  const returnTo = `/trail-list${searchParams.toString() ? `?${searchParams.toString()}` : ""}`;
  const [result, setResult] = useState<{
    key: string;
    trails: TrailSearchItem[] | null;
    total: number;
    /** Matches that don't suit the mode (listed only when the request asked for them). */
    othersTotal: number;
    facets: TrailFacets | null;
    /** Matches outside the map area, counted only when the area has none. */
    elsewhere: number | null;
  } | null>(initial ? { ...initial, othersTotal: initial.others_total ?? 0, elsewhere: null } : null);
  const servedKey = useRef(initial?.key ?? null);
  // Bumped by "Try again" so the same search is fetched afresh.
  const [attempt, setAttempt] = useState(0);

  // The searcher's position lives only here, in memory: never in the URL or
  // storage. Rounded to ~1 km before it's sent.
  const [geo, setGeo] = useState<{ status: GeoStatus; position?: { lat: number; lng: number } }>({ status: "idle" });

  // Every URL change here goes through history.replaceState, which Next keeps
  // useSearchParams in step with. Mixing it with router.replace doesn't work:
  // after the map writes its position, the router's next replace is undone
  // by its own stale copy of the URL.
  const updateUrl = useCallback((next: ExploreFilters) => {
    const search = keepViewParams(exploreSearch(next), new URLSearchParams(window.location.search));
    window.history.replaceState(null, "", search ? `/trail-list?${search}` : "/trail-list");
  }, []);

  const split = useSyncExternalStore(subscribeSplit, isSplit, () => false);
  // See FIRST_CARDS: the rest of the list once the page is up.
  const [allCards, setAllCards] = useState(false);
  useEffect(() => {
    startTransition(() => setAllCards(true));
  }, []);
  // Text in the box: Trails (this page's list and map) or Hikers tabs.
  const searching = input.trim() !== "";
  const tab: SearchTab = searchTab(searchParams.get("tab"), input);
  const showingHikers = searching && tab === "hikers";
  // The Hikers tab is a plain list: no map, on any screen.
  const view: ExploreView = showingHikers ? "list" : parseExploreView(searchParams);
  const mapVisible = (split || view === "map") && !showingHikers;
  // Read when the map mounts: afterwards the map owns its position and writes it back.
  const getInitialMapView = useCallback(() => parseMapView(new URLSearchParams(window.location.search)), []);
  const follow = parseFollowMap(searchParams);
  // The map's visible area, as it last reported it: undefined until it has
  // (its first report comes as soon as it's created), null for no map.
  const [mapBounds, setMapBounds] = useState<Bounds | null | undefined>(undefined);
  // Bumped by "Show all trails": the map fits to the results again.
  const [fitNonce, setFitNonce] = useState(0);
  const scrollerNode = useRef<HTMLElement | null>(null);
  const scrollerRef = useMoreBelow(scrollerNode);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const cardRefs = useRef(new Map<string, HTMLLIElement>());

  // View state goes straight into history: no navigation, no refetch.
  const setViewParam = useCallback((key: "map" | "view" | "follow" | "tab", value: string | null) => {
    const search = withViewParam(new URLSearchParams(window.location.search), key, value);
    window.history.replaceState(null, "", search ? `/trail-list?${search}` : "/trail-list");
  }, []);
  const onMapView = useCallback(
    (next: MapView) => setViewParam("map", formatMapView(next)),
    [setViewParam],
  );
  const showView = (next: ExploreView) => setViewParam("view", next === "map" ? "map" : null);

  // The phone menu's Explore row asked for the cursor in the box.
  useEffect(() => {
    focusExploreSearch();
  }, []);

  const onSearchInput = (value: string) => {
    // A cleared box drops the tab; a newly typed "@" goes to Hikers.
    const startsAt = (text: string) => text.trimStart().startsWith("@");
    if (!value.trim() || (startsAt(value) && !startsAt(input))) setViewParam("tab", null);
    setInput(value);
    setTyping(true);
  };
  const chooseTab = (next: SearchTab) => {
    setSelectedId(null);
    setViewParam("tab", next);
  };

  // Picked on the map: bring its card into view, once the list is showing.
  useEffect(() => {
    if (!selectedId || !(split || view === "list")) return;
    cardRefs.current.get(selectedId)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selectedId, split, view]);

  // Geolocation answers arrive later; they apply to the filters as they are then.
  const latest = useRef(filters);
  useEffect(() => {
    latest.current = filters;
  }, [filters]);

  // Asks the browser; state changes only in its callbacks.
  const requestPosition = useCallback(() => {
    if (!("geolocation" in navigator)) {
      queueMicrotask(() => setGeo({ status: "unavailable" }));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const round = (n: number) => Math.round(n * 100) / 100;
        setGeo({
          status: "on",
          position: { lat: round(position.coords.latitude), lng: round(position.coords.longitude) },
        });
        const current = latest.current;
        if (!current.near) updateUrl({ ...current, near: true, sort: "nearest" });
      },
      (error) => {
        setGeo({ status: error.code === error.PERMISSION_DENIED ? "denied" : "unavailable" });
        if (latest.current.near) updateUrl(withoutNear(latest.current));
      },
      { enableHighAccuracy: false, maximumAge: 10 * 60 * 1000, timeout: 15000 },
    );
  }, [updateUrl]);

  if (!filters.near && geo.status === "stopped") setGeo({ status: "idle" });

  const locate = () => {
    setGeo({ status: "locating" });
    requestPosition();
  };

  // A shared or reloaded link with near=1: ask again (no prompt if allowed).
  // "idle" counts as waiting, so there's no "locating" step to set here.
  useEffect(() => {
    if (filters.near && geo.status === "idle") requestPosition();
  }, [filters.near, geo.status, requestPosition]);

  const stopNear = () => {
    setGeo({ status: "stopped" });
    updateUrl(withoutNear(filters));
  };

  // Typing updates the URL (debounced); the URL is what drives the fetch, so
  // links from the landing page and shared URLs behave the same as typing.
  useEffect(() => {
    if (!typing) return;
    const trimmed = input.trim();
    const timer = window.setTimeout(() => {
      setTyping(false);
      if (trimmed !== latest.current.q) updateUrl({ ...latest.current, q: trimmed });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [input, typing, updateUrl]);

  // Waiting on the browser for a position: hold the search rather than
  // flash results that aren't near anything.
  const waitingForPosition = filters.near && (geo.status === "idle" || geo.status === "locating");
  // A map on screen with "Search as I move the map" on: its area first,
  // rather than flash every trail and then this area's.
  const waitingForMap = follow && mapVisible && mapBounds === undefined;
  const area = follow && mapBounds ? searchAreaFor(mapBounds) : undefined;
  const request: TrailSearchRequest = exploreRequest(filters, {
    near: filters.near ? geo.position : undefined,
    bounds: area,
    season: seasonMode,
    others: othersShown,
  });
  const requestJson = JSON.stringify(request);
  // The map fits to each new search, never to a new area of its own, nor
  // when "Show them" adds the rest (greyed out) to the same search.
  const searchKey = JSON.stringify({ ...request, bounds: undefined, others: othersShown ? undefined : request.others });
  const requestKey = exploreRequestKey(request, attempt);

  useEffect(() => {
    if (waitingForPosition || waitingForMap) return;
    // The server already rendered this search: skip fetching it once.
    if (requestKey === servedKey.current) {
      servedKey.current = null;
      return;
    }
    const controller = new AbortController();
    const sent = JSON.parse(requestJson) as TrailSearchRequest;
    (async () => {
      const found = await searchExplore(sent, controller.signal);
      // Nothing in this area: is there anything elsewhere to send them to?
      const elsewhere =
        found.total === 0 && sent.bounds
          ? (await searchExplore({ ...sent, bounds: undefined, limit: 1 }, controller.signal)).total
          : null;
      setResult({
        key: requestKey,
        trails: found.trails,
        total: found.total,
        othersTotal: found.others_total ?? 0,
        facets: found.facets,
        elsewhere,
      });
    })().catch((error: unknown) => {
      if ((error as { name?: string }).name !== "AbortError") {
        setResult((previous) => ({
          key: requestKey,
          trails: null,
          total: 0,
          othersTotal: 0,
          facets: previous?.facets ?? null,
          elsewhere: null,
        }));
      }
    });
    return () => controller.abort();
  }, [requestJson, requestKey, waitingForPosition, waitingForMap]);

  // Back from sign-in after a guest clicked Save on a card: finish that save.
  useEffect(() => {
    if (!saveParam || authStatus !== "signedIn" || savedTrails.loading || resumedSave.current) return;
    resumedSave.current = true;
    const done = () => updateUrl(latest.current);
    if (savedTrails.savedIds.has(saveParam)) done();
    else savedTrails.toggle(saveParam, true).catch(() => undefined).finally(done);
  }, [saveParam, authStatus, savedTrails, updateUrl]);

  // On phones the panel is a bottom sheet: keep the page behind it still.
  useEffect(() => {
    if (!filtersOpen || !window.matchMedia(MOBILE_QUERY).matches) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [filtersOpen]);

  const isLoading = result?.key !== requestKey;
  // A new set of results (a new area, a new search) starts at the top.
  const resultKey = result?.key;
  useEffect(() => {
    scrollerNode.current?.scrollTo({ top: 0 });
  }, [resultKey]);
  const fitKey = isLoading ? null : `${searchKey}|${attempt}|${fitNonce}`;
  const trails = result?.trails;
  const facets = result?.facets ?? null;
  const failed = !isLoading && trails === null;
  // The mode's own trails first, then (when asked for) the rest, each sorted.
  const bySeason = useMemo(() => (trails ? splitBySeason(trails, seasonMode) : null), [trails, seasonMode]);
  const suited = bySeason ? sortTrails(bySeason.suited, sort) : null;
  const offSeason = bySeason ? sortTrails(bySeason.others, sort) : [];
  const sorted = suited ? [...suited, ...offSeason] : null;
  // The map greys these out.
  const offSeasonIds = useMemo(() => new Set((bySeason?.others ?? []).map((t) => t.id)), [bySeason]);
  const titles = trailTitles(trails ?? []);
  // With no search or place of its own, the map opens on the hiker's home province.
  const placeless = !filters.q && !filters.provinces.length && !filters.parks.length && !filters.near;
  const homeBounds = useMemo(() => homeArea(profile?.home_province), [profile?.home_province]);
  const mapDefaultArea = !placeless
    ? null
    : authStatus === "loading" || (authStatus === "signedIn" && profileLoading)
      ? ("pending" as const)
      : homeBounds;
  const othersTotal = result?.othersTotal ?? 0;
  const othersListed = Boolean(request.others) && offSeason.length > 0;
  // The count is the mode's own trails; the rest are counted in their link.
  const total = (result?.total ?? 0) - (request.others ? othersTotal : 0);
  // "N more trails aren't recommended in winter. Show them" while they're hidden.
  const othersHidden = seasonMode !== null && !request.others && othersTotal > 0;
  const showOthersLabel = seasonMode === "winter" ? "Show them" : "Show winter-only trails";

  const renderCard = (trail: TrailSearchItem, index: number, off: boolean) => (
    <TrailCard
      key={trail.id}
      ref={(node) => {
        if (node) cardRefs.current.set(trail.id, node);
        else cardRefs.current.delete(trail.id);
      }}
      trail={trail}
      title={titles.get(trail.id) ?? trail.name}
      saved={savedTrails.savedIds.has(trail.id)}
      pending={savedTrails.pending.has(trail.id)}
      onToggleSave={savedTrails.toggle}
      returnTo={returnTo}
      units={units}
      selected={selectedId === trail.id}
      onHover={setHoveredId}
      priority={index === 0}
      winter={winterMode}
      offSeasonLabel={off && seasonMode ? offSeasonLabel(seasonMode) : undefined}
    />
  );

  const parkProvinces = useMemo(
    () => new Map((facets?.parks ?? []).map((park) => [park.name, park.province_codes])),
    [facets],
  );
  const provinceOptions = (facets?.provinces ?? [])
    .map((p) => p.code)
    .concat(filters.provinces)
    .filter((code, index, all) => all.indexOf(code) === index)
    .sort(provinceOrder)
    .map((code) => ({
      value: code,
      label: provinceName(code),
      count: facets?.provinces.find((p) => p.code === code)?.count ?? 0,
    }));
  const parkTypeOptions = PARK_TYPES.map((type) => ({
    value: type,
    label: PARK_TYPE_LABELS[type],
    count: facets ? (facets.park_types.find((t) => t.type === type)?.count ?? 0) : null,
  }));
  const sorts = (Object.keys(TRAIL_SORT_LABELS) as TrailSort[]).filter(
    (option) => option !== "nearest" || (filters.near && geo.status === "on"),
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTyping(false);
    updateUrl({ ...filters, q: input.trim() });
  };

  const setFilter = (next: ExploreFilters) => {
    // A new search can drop the picked trail, so its popup goes too.
    setSelectedId(null);
    updateUrl({ ...next, q: input.trim() });
  };
  // Favourite regions (from /welcome or Settings) lead the quick chips, and
  // start picked when Explore opens bare. Once per visit to the page.
  const favourites = useFavouriteParks();
  const preselected = useRef(false);
  useEffect(() => {
    if (preselected.current || favourites === null) return;
    preselected.current = true;
    if (shouldPreselectFavourites(window.location.search, favourites.length)) {
      updateUrl({ ...filters, parks: favourites.map((f) => f.park) });
    }
  }, [favourites, filters, updateUrl]);

  const clearAll = () => {
    setGeo((current) => (filters.near ? { status: "stopped" } : current));
    setFilter(clearFilters(filters));
  };

  const removable: { key: string; label: string; next: ExploreFilters; onRemove?: () => void }[] = [
    ...(trip ? [{ key: "trip", label: TRIP_LABELS[trip], next: { ...filters, trip: undefined } }] : []),
    ...(terrain ? [{ key: "terrain", label: TERRAIN_LABELS[terrain], next: { ...filters, terrain: undefined } }] : []),
    ...filters.provinces.map((code) => ({
      key: `province:${code}`,
      label: provinceName(code),
      next: withProvinces(filters, filters.provinces.filter((p) => p !== code), parkProvinces),
    })),
    ...filters.parkTypes.map((type) => ({
      key: `type:${type}`,
      label: type === "other" ? "Other (not a national or provincial park)" : PARK_TYPE_LABELS[type],
      next: { ...filters, parkTypes: filters.parkTypes.filter((t) => t !== type) },
    })),
    ...filters.parks.map((park) => ({
      key: `park:${park}`,
      label: park,
      next: { ...filters, parks: filters.parks.filter((p) => p !== park) },
    })),
    ...(winterMode
      ? filters.winterActivities.map((activity) => ({
          key: `winter:${activity}`,
          label: WINTER_ACTIVITY_LABELS[activity],
          next: { ...filters, winterActivities: filters.winterActivities.filter((a) => a !== activity) },
        }))
      : []),
    ...(winterMode && filters.simpleTerrain
      ? [{ key: "ates", label: SIMPLE_TERRAIN_LABEL, next: { ...filters, simpleTerrain: false } }]
      : []),
    ...(filters.near
      ? [{
          key: "near",
          label: filters.within ? `${withinLabel(filters.within)} of you` : "Near you",
          next: withoutNear(filters),
          onRemove: () => setGeo({ status: "stopped" }),
        }]
      : []),
  ];

  const setFollow = (on: boolean) => setViewParam("follow", on ? null : "0");
  // Every match, wherever it is: the map lets go of its area and fits to them.
  const showAllTrails = () => {
    setSelectedId(null);
    setViewParam("map", null);
    setMapBounds(null);
    setFitNonce((n) => n + 1);
  };
  const toggleNear = () => (filters.near ? stopNear() : locate());
  const showMapLabel = view === "map" ? "Show list" : "Show map";

  return (
    <main className={styles.page} data-view={view} data-tab={showingHikers ? "hikers" : undefined}>
      <h1 className={ui.srOnly}>Explore trails</h1>

      <div className={styles.layout}>
        <div className={styles.listPane}>
          <div className={styles.controls}>
            <form className={styles.searchBar} onSubmit={handleSubmit} role="search">
              <input
                id={EXPLORE_SEARCH_ID}
                className={styles.searchInput}
                type="search"
                placeholder="Search trails, parks, regions or @hikers"
                aria-label="Search trails, parks, regions or @hikers"
                autoComplete="off"
                enterKeyHint="search"
                value={input}
                onChange={(event) => onSearchInput(event.target.value)}
              />
              <button
                type="button"
                hidden={showingHikers}
                className={styles.filterButton}
                aria-expanded={filtersOpen}
                aria-controls={filtersId}
                onClick={() => setFiltersOpen((open) => !open)}
              >
                <svg viewBox="0 0 20 20" aria-hidden="true" className={styles.filterIcon}>
                  <path d="M3 5h14M6 10h8M9 15h2" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
                <span className={styles.filterLabel}>Filters</span>
                {activeFilters > 0 && (
                  <span className={styles.filterCount}>
                    {activeFilters}
                    <span className={ui.srOnly}> active</span>
                  </span>
                )}
              </button>
              <button className={styles.searchButton} type="submit">
                Search
              </button>
            </form>
            {searching && (
              <div className={styles.searchTabs} role="tablist" aria-label="Search for">
                {SEARCH_TABS.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    role="tab"
                    id={`explore-tab-${item.key}`}
                    aria-selected={tab === item.key}
                    aria-controls="explore-results"
                    className={styles.searchTab}
                    onClick={() => chooseTab(item.key)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}

            {!showingHikers && (
              <>
                <div className={styles.seasonToggle} role="group" aria-label="Season">
                  {(["summer", "winter"] as SeasonMode[]).map((value) => {
                    const Icon = value === "winter" ? Snowflake : Sun;
                    return (
                      <button
                        key={value}
                        type="button"
                        className={styles.seasonOption}
                        aria-pressed={seasonMode === value}
                        disabled={seasonMode === null}
                        onClick={() => {
                          if (seasonMode === value) return;
                          setSelectedId(null);
                          seasonState.setMode(value);
                        }}
                      >
                        <Icon size={16} aria-hidden="true" />
                        {value === "winter" ? "Winter" : "Summer"}
                      </button>
                    );
                  })}
                </div>
                {winterMode && (
                  <div className={styles.quickChips} role="group" aria-label="Winter filters">
                    {(Object.keys(WINTER_ACTIVITY_LABELS) as WinterActivity[]).map((activity) => {
                      const Icon = WINTER_ACTIVITY_ICONS[activity];
                      return (
                        <button
                          key={activity}
                          type="button"
                          className={styles.chip}
                          aria-pressed={filters.winterActivities.includes(activity)}
                          onClick={() =>
                            setFilter({ ...filters, winterActivities: toggle(filters.winterActivities, activity) })
                          }
                        >
                          <Icon size={16} aria-hidden="true" className={styles.chipIcon} />
                          {WINTER_ACTIVITY_LABELS[activity]}
                        </button>
                      );
                    })}
                    <span className={styles.chipWithInfo}>
                      <button
                        type="button"
                        className={styles.chip}
                        aria-pressed={filters.simpleTerrain}
                        onClick={() => setFilter({ ...filters, simpleTerrain: !filters.simpleTerrain })}
                      >
                        {SIMPLE_TERRAIN_LABEL}
                      </button>
                      <AtesInfo />
                    </span>
                  </div>
                )}
                {/* Shortcuts into the same filters as the panel. */}
                <div className={styles.quickChips} role="group" aria-label="Quick filters">
                  {(["day", "overnight"] as TripType[]).map((value) => (
                    <button
                      key={value}
                      type="button"
                      className={styles.chip}
                      aria-pressed={trip === value}
                      onClick={() => setFilter(toggleTrip(filters, value))}
                    >
                      {TRIP_LABELS[value]}
                    </button>
                  ))}
                  {quickParks(favourites ?? []).map(({ park, label }) => (
                    <button
                      key={park}
                      type="button"
                      className={styles.chip}
                      aria-pressed={filters.parks.includes(park)}
                      onClick={() => setFilter({ ...filters, parks: toggle(filters.parks, park) })}
                    >
                      {label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={styles.chip}
                    aria-pressed={filters.near}
                    onClick={toggleNear}
                    disabled={geo.status === "locating"}
                  >
                    <svg viewBox="0 0 20 20" aria-hidden="true" className={styles.chipIcon}>
                      <circle cx="10" cy="10" r="2.6" fill="currentColor" />
                      <circle cx="10" cy="10" r="6" fill="none" stroke="currentColor" strokeWidth="1.7" />
                    </svg>
                    {geo.status === "locating" ? "Finding you…" : "Near me"}
                  </button>
                </div>
                {(geo.status === "denied" || geo.status === "unavailable") && !filtersOpen && (
                  <p className={styles.geoMessage} role="status">
                    {geo.status === "denied"
                      ? "Location access is blocked. Allow it for Trekly in your browser to search near you."
                      : "We couldn't find your location. Try again in a moment."}
                  </p>
                )}
                {!searching && <GuideLauncher className={styles.guideLauncher} />}
                {/* The What's new card sits here, in the flow, rather than over the list. */}
                <div id={WHATS_NEW_DOCK_ID} className={styles.whatsNewDock} />

                {filtersOpen && (
                  <>
                    <div className={styles.sheetBackdrop} aria-hidden="true" onClick={() => setFiltersOpen(false)} />
                    <div
                      id={filtersId}
                      className={styles.filterPanel}
                      role="region"
                      aria-label="Filters"
                      onKeyDown={(event) => {
                        if (event.key === "Escape") setFiltersOpen(false);
                      }}
                    >
                      <div className={styles.sheetHandle} aria-hidden="true" />
                      <div className={styles.filterBody}>
                        <FilterGroup
                          label="Trip type"
                          options={TRIPS}
                          labels={TRIP_LABELS}
                          value={trip}
                          onChange={(value) => setFilter({ ...filters, trip: value })}
                        />
                        <FilterGroup
                          label="Difficulty"
                          options={TERRAINS}
                          labels={TERRAIN_LABELS}
                          value={terrain}
                          onChange={(value) => setFilter({ ...filters, terrain: value })}
                        />
                        <CountChipGroup
                          label="Province"
                          options={provinceOptions}
                          selected={filters.provinces}
                          onToggle={(code) =>
                            setFilter(withProvinces(filters, toggle(filters.provinces, code), parkProvinces))
                          }
                        />
                        <CountChipGroup
                          label="Park type"
                          options={parkTypeOptions}
                          selected={filters.parkTypes}
                          onToggle={(type) =>
                            setFilter({ ...filters, parkTypes: toggle(filters.parkTypes, type as ParkTypeFilter) })
                          }
                        />
                        <ParkPicker
                          parks={facets?.parks ?? []}
                          selected={filters.parks}
                          provinces={filters.provinces}
                          onToggle={(park) => setFilter({ ...filters, parks: toggle(filters.parks, park) })}
                        />
                        <NearMe
                          filters={filters}
                          status={geo.status}
                          units={units}
                          onLocate={locate}
                          onStop={stopNear}
                          onWithin={(value) =>
                            setFilter({
                              ...filters,
                              within: value ? { value, unit: units === "imperial" ? "mi" : "km" } : undefined,
                            })
                          }
                        />
                      </div>
                      <div className={styles.filterFooter}>
                        {activeFilters > 0 && (
                          <button type="button" className={ui.ghost} onClick={clearAll}>
                            Clear all
                          </button>
                        )}
                        <button
                          type="button"
                          className={`${ui.secondary} ${styles.doneButton}`}
                          onClick={() => setFiltersOpen(false)}
                        >
                          Done
                        </button>
                        <button type="button" className={`${ui.primary} ${styles.showButton}`} onClick={() => setFiltersOpen(false)}>
                          {isLoading && !result ? "Show trails" : `Show ${total} ${total === 1 ? "trail" : "trails"}`}
                        </button>
                      </div>
                    </div>
                  </>
                )}

                {removable.length > 0 && (
                  <div className={styles.activeRow}>
                    <ul className={styles.activeFilters} aria-label="Active filters">
                      {removable.map((chip) => (
                        <li key={chip.key}>
                          <button
                            type="button"
                            className={styles.activeChip}
                            onClick={() => {
                              chip.onRemove?.();
                              setFilter(chip.next);
                            }}
                            aria-label={`Remove filter: ${chip.label}`}
                          >
                            {chip.label} <span aria-hidden="true">×</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                    <button type="button" className={styles.clearAll} onClick={clearAll}>
                      Clear all
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          <section
            id="explore-results"
            className={styles.results}
            aria-live="polite"
            aria-busy={showingHikers ? undefined : isLoading}
            {...(searching ? { role: "tabpanel", "aria-labelledby": `explore-tab-${tab}` } : {})}
          >
            {showingHikers ? (
              <div className={styles.scroller}>
                <HikerResults q={q} />
              </div>
            ) : failed ? (
              <div className={styles.status} role="alert">
                <p>We couldn&apos;t load trails. Check your connection and try again.</p>
                <button type="button" className={`${ui.secondary} ${styles.retry}`} onClick={() => setAttempt((n) => n + 1)}>
                  Try again
                </button>
              </div>
            ) : !sorted ? (
              <>
                <div className={styles.resultsHead}>
                  <p className={styles.count}>
                    {waitingForPosition ? "Finding trails near you…" : "Loading trails…"}
                  </p>
                </div>
                <div className={styles.scroller}>
                  <ul className={styles.list}>
                    {Array.from({ length: SKELETON_CARDS }, (_, index) => (
                      <TrailCardSkeleton key={index} />
                    ))}
                  </ul>
                </div>
              </>
            ) : sorted.length === 0 && othersHidden ? (
              // Nothing for this mode, but there are other trails: offer them, never a bare "no results".
              <div className={`${styles.status} ${isLoading ? styles.stale : ""}`}>
                <p>
                  No {winterMode ? "winter " : ""}trails match
                  {q ? <> &ldquo;{q}&rdquo;</> : null}
                  {activeFilters > 0 ? <> with these filters</> : null}
                  {request.bounds ? <> in this area</> : null}.{" "}
                  {seasonMode && othersSummary(othersTotal, seasonMode)}
                </p>
                <button type="button" className={`${ui.secondary} ${styles.retry}`} onClick={() => setOthersShown(true)}>
                  {showOthersLabel}
                </button>
              </div>
            ) : sorted.length === 0 && request.bounds && result?.elsewhere ? (
              <div className={`${styles.status} ${isLoading ? styles.stale : ""}`}>
                <p>No trails here. Zoom out or move the map.</p>
                <button type="button" className={`${ui.secondary} ${styles.retry}`} onClick={showAllTrails}>
                  Show all trails
                </button>
              </div>
            ) : sorted.length === 0 ? (
              <div className={`${styles.status} ${isLoading ? styles.stale : ""}`}>
                <p>
                  No trails match
                  {q ? <> &ldquo;{q}&rdquo;</> : null}
                  {activeFilters > 0 ? <> with these filters</> : null}. Try a broader search or remove a filter.
                </p>
                {activeFilters > 0 && (
                  <button type="button" className={`${ui.secondary} ${styles.retry}`} onClick={clearAll}>
                    Clear filters
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className={styles.resultsHead}>
                  {/* The API caps the catalogue at RESULT_LIMIT, so this count is exact. */}
                  <div className={styles.countBlock}>
                  <p className={styles.count}>
                    {total === 0 && othersListed ? (
                      // A winter search with only non-winter matches: they follow, labelled.
                      <>No winter trails match{q ? <> &ldquo;{q}&rdquo;</> : null}{request.bounds ? " in this area" : null}</>
                    ) : (
                    <>
                    {total}{" "}
                    {winterMode ? "winter " : ""}
                    {trip === "overnight" ? "backpacking " : trip === "day" ? "day-hike " : ""}
                    {total === 1 ? "trail" : "trails"}
                    {q ? <> matching &ldquo;{q}&rdquo;</> : null}
                    {request.bounds ? " in this area" : null}
                    {/* The map (and its zoom) is hidden here: a way out of the area. */}
                    {request.bounds && !mapVisible ? (
                      <>
                        {" · "}
                        <button type="button" className={styles.countAction} onClick={showAllTrails}>
                          Show all trails
                        </button>
                      </>
                    ) : null}
                    </>
                    )}
                  </p>
                  {/* The park's own page (its best hikes by difficulty), or the index of parks. */}
                  <p className={styles.othersNote}>
                    {filters.parks.length === 1 ? (
                      <Link href={parkHref(filters.parks[0])} className={styles.countAction}>
                        Best hikes in {filters.parks[0]}
                      </Link>
                    ) : filters.provinces.length === 1 && filters.parks.length === 0 ? (
                      <Link href={provinceHref(filters.provinces[0])} className={styles.countAction}>
                        Best hikes in {provinceName(filters.provinces[0])}
                      </Link>
                    ) : (
                      <Link href="/parks" className={styles.countAction}>
                        Browse by park and province
                      </Link>
                    )}
                  </p>
                  {/* Winter: the rest are a tap away from the top too. */}
                  {othersHidden && winterMode && (
                    <p className={styles.othersNote}>
                      {othersSummary(othersTotal, "winter")}{" "}
                      <button type="button" className={styles.countAction} onClick={() => setOthersShown(true)}>
                        Show them
                      </button>
                    </p>
                  )}
                  </div>
                  <label className={styles.sort}>
                    <span className={styles.sortLabel}>Sort</span>
                    <select
                      className={ui.input}
                      value={sort}
                      onChange={(event) => setFilter({ ...filters, sort: event.target.value as TrailSort })}
                    >
                      {sorts.map((option) => (
                        <option key={option} value={option}>
                          {TRAIL_SORT_LABELS[option]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {/* Split view: the only scroller, ending level with the map. */}
                <div ref={scrollerRef} className={styles.scroller}>
                  <ul className={`${styles.list} ${isLoading ? styles.stale : ""}`}>
                    {(allCards ? suited! : suited!.slice(0, FIRST_CARDS)).map((trail, index) => renderCard(trail, index, false))}
                  </ul>
                  {othersListed && allCards && (
                    <>
                      <h2 className={styles.othersHeading}>
                        {winterMode ? "Not recommended in winter" : "Winter-only trails"}
                        <span className={styles.othersCount}>{offSeason.length}</span>
                      </h2>
                      <ul className={`${styles.list} ${isLoading ? styles.stale : ""}`}>
                        {offSeason.map((trail, index) => renderCard(trail, suited!.length + index, true))}
                      </ul>
                    </>
                  )}
                  {othersHidden && (
                    <p className={styles.othersMore}>
                      {winterMode ? <>{othersSummary(othersTotal, "winter")} </> : null}
                      <button type="button" className={styles.countAction} onClick={() => setOthersShown(true)}>
                        {winterMode ? "Show them" : `Show ${othersSummary(othersTotal, "summer")}`}
                      </button>
                    </p>
                  )}
                </div>
              </>
            )}
          </section>
        </div>

        {mapVisible && (
          <div className={styles.mapPane}>
            <ExploreMap
              trails={sorted ?? []}
              offSeasonIds={offSeasonIds}
              winter={winterMode}
              units={units}
              defaultArea={mapDefaultArea}
              nearPoint={filters.near && geo.status === "on" ? geo.position : null}
              titles={titles}
              hoveredId={hoveredId}
              selectedId={selectedId}
              getInitialView={getInitialMapView}
              fitKey={fitKey}
              fitToResults={!request.bounds}
              follow={follow}
              onFollowChange={setFollow}
              onSelect={setSelectedId}
              onOpen={(id) => {
                const trail = trails?.find((t) => t.id === id);
                router.push(trailHref(trail ?? { id }));
              }}
              onViewChange={onMapView}
              onBoundsChange={setMapBounds}
            />
          </div>
        )}
      </div>

      {/* Below the split layout: one at a time. */}
      <button
        type="button"
        hidden={showingHikers}
        className={styles.viewToggle}
        onClick={() => showView(view === "map" ? "list" : "map")}
      >
        {view === "map" ? (
          <svg viewBox="0 0 20 20" aria-hidden="true" className={styles.filterIcon}>
            <path d="M4 5h12M4 10h12M4 15h12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        ) : (
          <svg viewBox="0 0 20 20" aria-hidden="true" className={styles.filterIcon}>
            <path
              d="M2.5 5l5-2 5 2 5-2v12l-5 2-5-2-5 2zM7.5 3v12M12.5 5v12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
          </svg>
        )}
        {showMapLabel}
      </button>
    </main>
  );
}

export default function ExploreClient({
  initial,
  season = null,
}: {
  initial: ExploreInitial | null;
  /** The season's default mode, from the server render. */
  season?: SeasonMode | null;
}) {
  return (
    <Suspense fallback={<main className={styles.page} />}>
      <ExploreContent initial={initial} season={season} />
    </Suspense>
  );
}
