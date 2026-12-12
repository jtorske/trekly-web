"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/components/AuthProvider";
import Dialog from "@/components/Dialog";
import HikeLogDialog from "@/components/HikeLogDialog";
import PastHikesDialog from "@/components/history/PastHikesDialog";
import TrailBadge from "@/components/TrailBadge";
import ui from "@/components/ui.module.css";
import type { HikeLog } from "@/lib/hikeLogsApi";
import { buildJournal, sectionIndex } from "@/lib/journal";
import { favouriteParks } from "@/lib/onboarding";
import { getPreferences } from "@/lib/preferencesApi";
import { useHikeLogs } from "@/lib/useHikeLogs";
import { useMilestones } from "@/lib/useMilestones";
import { useTrailCatalogue } from "@/lib/useTrailCatalogue";
import { useProfile } from "@/lib/useProfile";
import { useUnits } from "@/lib/useUnits";
import { journalPageParam } from "@/lib/bookNav";
import { setQueryParam, useQueryParam } from "@/lib/useQueryParam";
import Book from "./Book";
import { useHikePhoto } from "@/lib/useHikePhoto";
import VerifiedCheck, { VERIFIED_LABEL } from "@/components/VerifiedCheck";
import { undatedLabel } from "@/lib/hikeDate";
import { entryDate, GuestCover, renderJournalPage, type PageContext } from "./JournalPages";
import styles from "./journal.module.css";
import { trailHref } from "@/lib/site";

const stampKey = (userId: string) => `trekly:journal-stamped:${userId}`;

function readStamped(userId: string): Set<string> {
  try {
    const ids = JSON.parse(window.localStorage.getItem(stampKey(userId)) ?? "[]");
    return new Set(Array.isArray(ids) ? ids : []);
  } catch {
    // Storage blocked or corrupt: stamps replay, which is harmless.
    return new Set();
  }
}

/**
 * Trails whose stamp animation has already played for this user, on this
 * device (a per-viewer nicety, so plain localStorage). Null until known.
 */
function useStamped(userId: string | null) {
  // userId is null during server render and hydration (auth restores on the
  // client), so reading storage here never causes a mismatch.
  const stored = useMemo(() => (userId ? readStamped(userId) : null), [userId]);
  const [marked, setMarked] = useState<{ userId: string; ids: Set<string> } | null>(null);
  const stamped = marked && marked.userId === userId ? marked.ids : stored;
  // Several stamps finish in the same frame; each must add to the latest set.
  const latest = useRef(stamped);
  useEffect(() => {
    latest.current = stamped;
  }, [stamped]);

  const mark = useCallback(
    (trailId: string) => {
      const current = latest.current;
      if (!userId || !current || current.has(trailId)) return;
      const ids = new Set(current).add(trailId);
      latest.current = ids;
      try {
        window.localStorage.setItem(stampKey(userId), JSON.stringify([...ids]));
      } catch {
        // See readStamped.
      }
      setMarked({ userId, ids });
    },
    [userId],
  );
  return { stamped, mark };
}

function EntryDialog({
  log,
  colour,
  joinedAt,
  onEdit,
  onClose,
}: {
  log: HikeLog;
  colour: string;
  joinedAt: string | null;
  onEdit: () => void;
  onClose: () => void;
}) {
  const photo = useHikePhoto(log.photo_path);
  return (
    <Dialog
      title={log.trail.name}
      subtitle={log.hiked_on ? `Hiked ${entryDate(log, joinedAt, "long")}` : undatedLabel(joinedAt)}
      onClose={onClose}
      footer={
        <>
          <Link href={trailHref(log.trail)} className={ui.ghost}>
            View trail
          </Link>
          <button type="button" className={ui.primary} onClick={onEdit} data-autofocus>
            Edit entry
          </button>
        </>
      }
    >
      <div className={styles.entry}>
        <figure className={styles.polaroid}>
          <div className={styles.polaroidPhoto}>
            {log.photo_path ? (
              // eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL
              photo ? <img src={photo} alt={`Your photo from ${log.trail.name}`} /> : <span className={styles.photoLoading} />
            ) : (
              <TrailBadge name={log.trail.name} terrain={log.trail.terrain} colour={colour} hiked className={styles.polaroidBadge} />
            )}
          </div>
          <figcaption className={styles.handwriting}>{log.note ?? entryDate(log, joinedAt, "long")}</figcaption>
        </figure>
        {log.verified && (
          <p className={styles.verifiedLine}>
            <VerifiedCheck /> {VERIFIED_LABEL}
            {log.nights ? ` · ${log.nights} ${log.nights === 1 ? "night" : "nights"}` : ""}
          </p>
        )}
        {log.trail.retired_at && <p className={ui.hint}>This trail has left the Trekly catalogue. Your badge stays in your journal.</p>}
      </div>
    </Dialog>
  );
}

function Journal() {
  const { status, user } = useAuth();
  const { profile } = useProfile();
  const hikeLogs = useHikeLogs();
  const pageParam = useQueryParam("page");
  const sectionParam = useQueryParam("section");
  const signedIn = status === "signedIn";
  const guest = status !== "signedIn" && status !== "loading";
  const { catalogue, failed } = useTrailCatalogue(signedIn);
  const [open, setOpen] = useState<{ log: HikeLog; colour: string; editing: boolean } | null>(null);
  const [addingPast, setAddingPast] = useState(false);
  // Their "on your radar" parks from /welcome, for the past-hikes order; loaded when the picker opens.
  const [favourites, setFavourites] = useState<string[]>([]);
  useEffect(() => {
    if (!addingPast) return;
    const controller = new AbortController();
    getPreferences(controller.signal)
      .then((prefs) => setFavourites(favouriteParks(prefs.favourite_regions).map((region) => region.park)))
      .catch(() => undefined);
    return () => controller.abort();
  }, [addingPast]);
  const pickerPrefs = useMemo(
    () => ({ homeProvince: profile?.home_province ?? null, favouriteRegions: favourites }),
    [profile?.home_province, favourites],
  );
  const { stamped, mark } = useStamped(user?.id ?? null);

  // Links from before the page turns say ?section=…; keep them working, as ?page=….
  useEffect(() => {
    if (!sectionParam) return;
    if (!pageParam) setQueryParam("page", sectionParam, { replace: true });
    setQueryParam("section", null, { replace: true });
  }, [sectionParam, pageParam]);

  const [units] = useUnits();
  const { milestones } = useMilestones();
  const journal = useMemo(
    () => (catalogue && milestones ? buildJournal(catalogue, hikeLogs.logs, milestones) : null),
    [catalogue, hikeLogs.logs, milestones],
  );
  const ready = journal && signedIn && !hikeLogs.loading && stamped;
  const at = journal ? sectionIndex(journal, journalPageParam(pageParam, sectionParam)) : 0;

  // Every turn is a history entry, so Back and Forward turn the pages and a spread can be shared.
  const openSection = useCallback((slug: string | null) => setQueryParam("page", slug), []);
  const sections = journal?.sections;
  const turnTo = useCallback((index: number) => sections && openSection(sections[index]?.slug ?? null), [sections, openSection]);
  const sectionName = useCallback((index: number) => sections?.[index]?.title ?? "", [sections]);

  const owner = profile?.display_name ?? user?.email?.split("@")[0] ?? null;
  const ctx: PageContext | null = journal
    ? {
        journal,
        logs: new Map(hikeLogs.logs.map((log) => [log.trail.id, log])),
        owner,
        stamped: stamped ?? new Set(),
        onStamped: mark,
        onOpenEntry: (log, colour) => setOpen({ log, colour, editing: false }),
        onOpen: openSection,
        units,
        joinedAt: user?.created_at ?? null,
      }
    : null;

  let body;
  if (guest) {
    body = (
      <section className={styles.bookArea} aria-label="Trail Journal">
        <div className={styles.coverStage}>
          <GuestCover />
        </div>
      </section>
    );
  } else if (failed) {
    body = <p className={styles.status}>We couldn&apos;t load the trail catalogue. Check your connection and try again.</p>;
  } else if (!ready || !ctx) {
    body = (
      <div className={styles.bookArea}>
        <div className={`${ui.skeleton} ${styles.bookSkeleton}`} aria-busy="true" aria-label="Loading your journal" />
      </div>
    );
  } else {
    body = (
      <Book
        count={ctx.journal.sections.length}
        at={at}
        onNavigate={turnTo}
        render={(index, view, active) => renderJournalPage(ctx, index, view, active)}
        name={sectionName}
        label={`${owner ?? "Your"} Trail Journal`}
        actions={
          <button type="button" className={ui.secondary} onClick={() => setAddingPast(true)}>
            Add past hikes
          </button>
        }
      />
    );
  }

  return (
    <main className={styles.page}>
      <h1 className={styles.srOnly}>Trail Journal</h1>
      {hikeLogs.error && signedIn && (
        <p className={`${ui.error} ${styles.notice}`} role="alert">
          {hikeLogs.error}
        </p>
      )}
      {body}

      {open && !open.editing && (
        <EntryDialog log={open.log} colour={open.colour} joinedAt={user?.created_at ?? null} onClose={() => setOpen(null)} onEdit={() => setOpen({ ...open, editing: true })} />
      )}
      {addingPast && catalogue && (
        <PastHikesDialog
          catalogue={catalogue}
          logged={new Set(hikeLogs.logs.map((log) => log.trail.id))}
          joinedAt={user?.created_at ?? null}
          preferences={pickerPrefs}
          onAdd={hikeLogs.addPast}
          onClose={() => setAddingPast(false)}
        />
      )}
      {open?.editing && (
        <HikeLogDialog
          trailName={open.log.trail.name}
          entry={hikeLogs.byTrail.get(open.log.trail.id) ?? open.log}
          onSave={(input) => hikeLogs.save(open.log.trail.id, input)}
          onRemove={() => hikeLogs.remove(open.log.trail.id)}
          onClose={() => setOpen(null)}
        />
      )}
    </main>
  );
}

export default function JournalPage() {
  return <Journal />;
}
