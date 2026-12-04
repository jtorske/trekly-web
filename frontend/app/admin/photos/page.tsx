"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Snowflake } from "lucide-react";
import TrailPhoto, { PhotoCredit } from "@/components/TrailPhoto";
import { creditPlace } from "@/lib/trailPhoto";
import ui from "@/components/ui.module.css";
import { ApiError } from "@/lib/api";
import { pageOf } from "@/lib/paging";
import { hasNewCandidates, hasNoCandidates, isWinterSlot, moveActive, reviewShortcut, takenLabel } from "@/lib/photoReview";
import { formatDistance } from "@/lib/units";
import { useUnits } from "@/lib/useUnits";
import { PHOTO_ACCEPT, PHOTO_HINT, PREPARING_PHOTO, photoProblemMessage } from "@/lib/photoPrep";
import { preparePhoto, TRAIL_PHOTO_EDGE } from "@/lib/preparePhoto";
import {
  CONFIDENCE_LABELS,
  CONFIDENCE_TONE,
  SOURCE_LABELS,
  reviewKey,
  trailPhotosAdminApi as api,
  type PhotoCandidate,
  type ReviewTrail,
} from "@/lib/trailPhotosAdminApi";
import AdminFrame from "../AdminFrame";
import admin from "../admin.module.css";
import styles from "./page.module.css";
import { trailHref } from "@/lib/site";

const TOPO = "topo";
// Only this many trails (about 50 preview images) render at once.
const PAGE_SIZE = 10;
const DECISION_LABELS = { approved: "Photo approved", rejected: "Topo fallback", uploaded: "Your photo" } as const;
type Filter = "todo" | "winter" | "none" | "all";

function message(error: unknown): string {
  return error instanceof Error ? error.message : "That didn't work. Try again.";
}

/** "Park: 12 km from the route" -> "Park photo" (the distance shows below); "Park: names X" -> "Park photo · names X". */
function matchLine(match: string): string {
  if (!match.startsWith("Park")) return match.replace(/: .*$/, "");
  const named = /^Park: (names .*)$/.exec(match);
  return named ? `Park photo · ${named[1]}` : "Park photo";
}

function CandidateOption({
  candidate,
  number,
  name,
  checked,
  onSelect,
}: {
  candidate: PhotoCandidate;
  number: number;
  name: string;
  checked: boolean;
  onSelect: () => void;
}) {
  const [units] = useUnits();
  const from = candidate.distance_from === "route" ? "from the route" : "from trailhead";
  return (
    <label className={`${styles.option} ${checked ? styles.optionChecked : ""}`}>
      <input type="radio" name={name} checked={checked} onChange={onSelect} className={ui.srOnly} />
      {/* Previews are hotlinked from the source (Pixabay's are copies in Storage: its links
          expire). Lazy and async: a page of ten trails holds up to fifty of them. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        className={styles.preview}
        src={candidate.preview_url}
        alt=""
        width={300}
        height={200}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
      />
      <span className={styles.labels}>
        {number <= 5 && (
          <kbd className={styles.key} aria-hidden="true">
            {number}
          </kbd>
        )}
        <span className={`${styles.confidence} ${styles[CONFIDENCE_TONE[candidate.confidence]]}`}>
          {CONFIDENCE_LABELS[candidate.confidence]}
        </span>
        <span className={`${styles.confidence} ${styles.source}`} title={candidate.origin ? `Found on ${candidate.origin}` : undefined}>
          {SOURCE_LABELS[candidate.source] ?? candidate.source}
        </span>
        {candidate.low_res && (
          <span className={`${styles.confidence} ${styles.lowRes}`} title="Below the 1600px minimum; the hero will be softer">
            Lower resolution
          </span>
        )}
      </span>
      {/* "Names Brazeau Lake" / "Park: names Mount Edith Cavell"; distances show below in the viewer's units. */}
      {candidate.match && !/^\d/.test(candidate.match) && <span className={styles.match}>{matchLine(candidate.match)}</span>}
      {candidate.caption && <span className={styles.match}>Captioned “{candidate.caption}”</span>}
      <span className={styles.optionTitle}>{candidate.title}</span>
      <span className={styles.optionMeta}>
        {candidate.photographer} · {candidate.license}
        {candidate.source === "openverse" && candidate.origin && ` · via ${candidate.origin}`}
      </span>
      <span className={styles.optionMeta}>
        {candidate.width}×{candidate.height}px
        {candidate.distance_m != null && ` · ${formatDistance(candidate.distance_m / 1000, units)} ${from}`}
        {candidate.winter_evidence !== undefined && ` · ${takenLabel(candidate.taken_on)}`}
        {" · "}
        <a href={candidate.source_url} target="_blank" rel="noopener noreferrer">
          Source
        </a>
      </span>
      {candidate.winter_evidence && <span className={styles.optionMeta}>Winter: {candidate.winter_evidence}</span>}
    </label>
  );
}

/** What the page's keyboard shortcuts call on the active trail. */
interface TrailReviewHandle {
  pick: (index: number) => void;
  noPhoto: () => void;
  /** Resolves true once the decision is saved. */
  save: () => Promise<boolean>;
}

const TrailReview = forwardRef<
  TrailReviewHandle,
  { item: ReviewTrail; active: boolean; onActivate: () => void; onChange: (next: ReviewTrail) => void }
>(function TrailReview({ item, active, onActivate, onChange }, ref) {
  const { trail, season } = item;
  const winter = season === "winter";
  const current = item.current_photo;
  const key = reviewKey(item);
  // The slot's photo changed: the main slot is also the trail's own photo.
  const withPhoto = (photo: ReviewTrail["current_photo"]): Partial<ReviewTrail> =>
    winter ? { current_photo: photo } : { current_photo: photo, trail: { ...trail, photo } };
  const [choice, setChoice] = useState<string>(
    item.review?.decision === "approved" && item.review.candidate_id ? item.review.candidate_id : item.default_choice ?? TOPO,
  );
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<Partial<ReviewTrail>>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      onChange({ ...item, ...(await work()) });
      return true;
    } catch (problem) {
      setError(message(problem));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const reviewed = (decision: "approved" | "rejected" | "uploaded", candidateId: string | null) => ({
    decision,
    candidate_id: candidateId,
    reviewed_at: new Date().toISOString(),
  });

  const save = () =>
    run(async () => {
      if (choice === TOPO) {
        await api.reject(trail.id, season);
        const keepsOwn = item.review?.decision === "uploaded";
        return { ...withPhoto(keepsOwn ? current : null), review: reviewed("rejected", null) };
      }
      const photo = await api.approve(trail.id, choice, season);
      return { ...withPhoto(photo), review: reviewed("approved", choice) };
    });

  useImperativeHandle(ref, () => ({
    pick: (index) => {
      const candidate = item.candidates[index];
      if (candidate) setChoice(candidate.id);
    },
    noPhoto: () => setChoice(TOPO),
    save: () => (busy || preparing ? Promise.resolve(false) : save()),
  }));

  const upload = async (picked: File | undefined) => {
    if (!picked) return;
    setError(null);
    setPreparing(true);
    let file: File;
    try {
      // Upright and at most 3200px, so a 12 MB phone photo uploads quickly;
      // the API still checks it and makes the 1600px hero itself.
      file = await preparePhoto(picked, { maxEdge: TRAIL_PHOTO_EDGE, quality: 0.92 });
    } catch (caught) {
      setError(photoProblemMessage(caught));
      return;
    } finally {
      setPreparing(false);
    }
    void run(async () => {
      const photo = await api.upload(trail.id, file, season);
      return { ...withPhoto(photo), review: reviewed("uploaded", null) };
    });
  };

  const remove = () =>
    run(async () => {
      await api.removePhoto(trail.id, season);
      return { ...withPhoto(null), review: null };
    });

  return (
    <section
      id={`review-${key}`}
      className={`${styles.trail} ${winter ? styles.trailWinter : ""} ${active ? styles.trailActive : ""}`}
      aria-busy={busy || preparing}
      aria-current={active ? "true" : undefined}
      onPointerDown={onActivate}
      onFocus={onActivate}
    >
      <div className={styles.current}>
        {/* The winter slot falls back to the main photo in winter mode, so that's what shows without one. */}
        <TrailPhoto photo={current ?? (winter ? trail.photo : null)} routeMap={trail.route_map} name={trail.name} variant="thumb" />
        <PhotoCredit photo={current ?? (winter ? trail.photo : null)} place={creditPlace(trail)} />
        {winter && !current && <p className={styles.currentNote}>No winter photo yet: winter mode shows the main photo.</p>}
      </div>
      <div className={styles.body}>
        <h2 className={styles.trailName}>
          <Link href={trailHref(trail)}>{trail.name}</Link>
          {winter ? (
            <span className={`${styles.slot} ${styles.slotWinter}`}>
              <Snowflake size={14} aria-hidden="true" /> Winter photo
            </span>
          ) : (
            (trail.winter_activities?.length ?? 0) > 0 && <span className={styles.slot}>Main photo</span>
          )}
        </h2>
        {winter && (
          <p className={styles.slotNote}>
            Shown in winter mode only. The main photo stays for summer; it&rsquo;s also what winter mode shows if
            you pick &ldquo;No photo&rdquo; here.
          </p>
        )}
        <p className={styles.trailMeta}>
          #{trail.popularity_rank} · {trail.region}
          {item.review && <span className={ui.badge}>{DECISION_LABELS[item.review.decision]}</span>}
          {hasNewCandidates(item) && item.review && <span className={ui.badge}>New candidates</span>}
        </p>

        <fieldset className={styles.options} disabled={busy}>
          <legend className={ui.srOnly}>{winter ? "Winter photo" : "Photo"} for {trail.name}</legend>
          {item.candidates.map((candidate, index) => (
            <CandidateOption
              key={candidate.id}
              candidate={candidate}
              number={index + 1}
              name={`photo-${key}`}
              checked={choice === candidate.id}
              onSelect={() => setChoice(candidate.id)}
            />
          ))}
          <label className={`${styles.option} ${styles.topoOption} ${choice === TOPO ? styles.optionChecked : ""}`}>
            <input type="radio" name={`photo-${key}`} checked={choice === TOPO} onChange={() => setChoice(TOPO)} className={ui.srOnly} />
            <span className={styles.optionTitle}>
              <kbd className={styles.key} aria-hidden="true">
                N
              </kbd>{" "}
              No photo
            </span>
            <span className={styles.optionMeta}>
              {winter
                ? "Reject these; winter mode keeps the main photo."
                : trail.route_map
                  ? "Reject these and show the route map."
                  : "Reject these and show the topo background."}
            </span>
          </label>
        </fieldset>
        {item.candidates.length === 0 && (
          <p className={ui.hint}>
            {winter
              ? "The winter search found no usable snow photo of this trail's area."
              : "The search found no usable candidates for this trail."}
          </p>
        )}

        <div className={styles.actions}>
          <button type="button" className={ui.primary} onClick={() => void save()} disabled={busy}>
            {busy
              ? "Saving…"
              : choice === TOPO
                ? winter
                  ? "No winter photo"
                  : trail.route_map
                    ? "Use route map"
                    : "Use topo"
                : winter
                  ? "Approve winter photo"
                  : "Approve photo"}
          </button>
          <label className={ui.secondary} title={PHOTO_HINT}>
            {preparing ? PREPARING_PHOTO : "Upload my own"}
            <input
              type="file"
              accept={PHOTO_ACCEPT}
              className={ui.srOnly}
              disabled={busy || preparing}
              onChange={(event) => {
                void upload(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
          </label>
          {current && (
            <button type="button" className={ui.ghost} onClick={() => void remove()} disabled={busy}>
              {winter ? "Remove winter photo" : "Remove photo"}
            </button>
          )}
        </div>
        {error && (
          <p className={ui.error} role="alert">
            {error}
          </p>
        )}
      </div>
    </section>
  );
});

/** Keys typed into these are text, not shortcuts. Radios are fine: 1–5 replace their arrow keys. */
function typingIn(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && target.type !== "radio";
}

function PhotoReview() {
  const [state, setState] = useState<
    { status: "loading" } | { status: "forbidden" } | { status: "error"; error: string } | { status: "ready"; trails: ReviewTrail[] }
  >({ status: "loading" });
  const [units] = useUnits();
  const [filter, setFilter] = useState<Filter>("todo");
  const [page, setPage] = useState(0);
  const [active, setActive] = useState(0);
  const handles = useRef(new Map<string, TrailReviewHandle>());
  // Bumped by the arrow keys only, so loading the page doesn't scroll.
  const [moved, setMoved] = useState(0);

  // The state starts as "loading"; Retry resets it before calling this.
  const load = useCallback(() => {
    api
      .isAdmin()
      .then(() => api.list())
      .then((trails) => setState({ status: "ready", trails }))
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 403) setState({ status: "forbidden" });
        else setState({ status: "error", error: message(error) });
      });
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const trails = useMemo(() => (state.status === "ready" ? state.trails : []), [state]);
  const counts = useMemo(
    () => ({
      todo: trails.filter(hasNewCandidates).length,
      winter: trails.filter(isWinterSlot).length,
      none: trails.filter(hasNoCandidates).length,
      all: trails.length,
    }),
    [trails],
  );
  const filtered = useMemo(
    () =>
      filter === "todo"
        ? trails.filter(hasNewCandidates)
        : filter === "winter"
          ? trails.filter(isWinterSlot)
          : filter === "none"
            ? trails.filter(hasNoCandidates)
            : trails,
    [trails, filter],
  );
  const shown = pageOf(filtered, page, PAGE_SIZE);
  // A reviewed trail leaves "To review", so the same index is then the next one.
  const activeIndex = Math.min(active, Math.max(shown.items.length - 1, 0));
  const activeItem = shown.items[activeIndex];

  const showFilter = (next: Filter) => {
    setFilter(next);
    setPage(0);
    setActive(0);
  };
  const goTo = (next: number, index = 0) => {
    setPage(next);
    setActive(index);
    if (index === 0) window.scrollTo({ top: 0 });
  };
  const move = useCallback(
    (by: 1 | -1) => {
      const next = moveActive({ page: shown.page, index: activeIndex }, by, filtered.length, PAGE_SIZE);
      setPage(next.page);
      setActive(next.index);
      setMoved((n) => n + 1);
    },
    [shown.page, activeIndex, filtered.length],
  );

  const activeId = activeItem ? `${activeItem.trail.id}:${activeItem.season}` : undefined;
  useEffect(() => {
    // scroll-margin-top in the CSS keeps it clear of the admin header.
    if (moved && activeId) document.getElementById(`review-${activeId}`)?.scrollIntoView({ block: "start" });
  }, [moved, activeId]);

  useEffect(() => {
    if (state.status !== "ready") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || typingIn(event.target)) return;
      const shortcut = reviewShortcut(event.key);
      if (!shortcut) return;
      // Enter on a button or link keeps doing what it says.
      if (shortcut.kind === "save" && event.target instanceof Element && event.target.closest("button, a")) return;
      const handle = activeItem && handles.current.get(reviewKey(activeItem));
      if (shortcut.kind === "move") {
        event.preventDefault();
        move(shortcut.by);
        return;
      }
      if (!handle) return;
      event.preventDefault();
      if (shortcut.kind === "pick") handle.pick(shortcut.index);
      else if (shortcut.kind === "none") handle.noPhoto();
      else
        void handle.save().then((saved) => {
          // In "To review" the saved trail drops out and the next one takes its place.
          if (saved && filter !== "todo") move(1);
        });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.status, activeItem, move, filter]);

  const pager = shown.pages > 1 && (
    <nav className={styles.pager} aria-label="Pages">
      <button type="button" className={ui.ghost} onClick={() => goTo(shown.page - 1)} disabled={shown.page === 0}>
        Previous
      </button>
      <span>
        Page {shown.page + 1} of {shown.pages}
      </span>
      <button type="button" className={ui.ghost} onClick={() => goTo(shown.page + 1)} disabled={shown.page === shown.pages - 1}>
        Next
      </button>
    </nav>
  );
  const update = (next: ReviewTrail) =>
    setState((current) =>
      current.status === "ready"
        ? {
            ...current,
            trails: current.trails.map((t) => {
              if (reviewKey(t) === reviewKey(next)) return next;
              // The main slot's photo is also the trail's own: keep the winter entry in step.
              return t.trail.id === next.trail.id && next.season === "summer" ? { ...t, trail: next.trail } : t;
            }),
          }
        : current,
    );

  return (
    <>
        {state.status === "loading" && <p className={ui.hint}>Loading…</p>}
        {state.status === "forbidden" && <p className={ui.notice}>This page is only for photo admins.</p>}
        {state.status === "error" && (
          <p className={ui.error} role="alert">
            {state.error}{" "}
            <button type="button" className={ui.ghost} onClick={() => {
                setState({ status: "loading" });
                load();
              }}
            >
              Retry
            </button>
          </p>
        )}
        {state.status === "ready" && (
          <>
            <p className={admin.muted}>
              Pick the best photo for each trail, or reject them all to show its route map (or the topo
              background, for trails without a stored route).{" "}
              <strong>Trail</strong> shows the trail or a landmark on it (named, or taken within {formatDistance(1, units)} of the
              route); <strong>Nearby</strong> is within {formatDistance(3, units)};{" "}
              <strong>Park</strong>{" "}represents the park, and its credit on the trail page will say so. Trails whose best
              candidate is a park photo start on &ldquo;No photo&rdquo;.
            </p>
            <p className={admin.muted}>
              <Snowflake size={14} aria-hidden="true" /> <strong>Winter photo</strong> entries fill a separate slot for
              trails listed for winter use: winter mode shows that photo, and falls back to the main photo without one.
              Summer is unchanged.
            </p>
            <p className={styles.shortcuts}>
              Keys: <kbd className={styles.key}>1</kbd>–<kbd className={styles.key}>5</kbd> pick ·{" "}
              <kbd className={styles.key}>N</kbd> no photo · <kbd className={styles.key}>Enter</kbd> approve ·{" "}
              <kbd className={styles.key}>←</kbd> <kbd className={styles.key}>→</kbd> previous / next trail
            </p>
            <div className={ui.segmented} role="group" aria-label="Show">
              <button type="button" aria-pressed={filter === "todo"} onClick={() => showFilter("todo")}>
                To review ({counts.todo})
              </button>
              <button type="button" aria-pressed={filter === "winter"} onClick={() => showFilter("winter")}>
                Winter photos ({counts.winter})
              </button>
              <button type="button" aria-pressed={filter === "none"} onClick={() => showFilter("none")}>
                No candidates ({counts.none})
              </button>
              <button type="button" aria-pressed={filter === "all"} onClick={() => showFilter("all")}>
                All ({counts.all})
              </button>
            </div>
            {filtered.length === 0 && (
              <p className={ui.hint}>{filter === "todo" ? "Nothing left to review." : "No trails here."}</p>
            )}
            {pager}
            {shown.items.map((item, index) => (
              <TrailReview
                key={reviewKey(item)}
                ref={(handle) => {
                  if (handle) handles.current.set(reviewKey(item), handle);
                  else handles.current.delete(reviewKey(item));
                }}
                item={item}
                active={index === activeIndex}
                onActivate={() => setActive(index)}
                onChange={update}
              />
            ))}
            {pager}
          </>
        )}
    </>
  );
}

export default function PhotoReviewPage() {
  return (
    <AdminFrame title="Trail photos">
      <PhotoReview />
    </AdminFrame>
  );
}
