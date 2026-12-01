"use client";

import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import Dialog from "@/components/Dialog";
import ui from "@/components/ui.module.css";
import { nextQuery } from "@/lib/authLogic";
import { isoDate } from "@/lib/guide";
import { dayLabel, plural, type GoalPreview } from "@/lib/guidePlans";
import { guidePlansApi } from "@/lib/guidePlansApi";
import { trailHref } from "@/lib/site";
import { formProblem } from "@/lib/toast";
import styles from "./PlanActions.module.css";

function addDays(days: number): string {
  const day = new Date();
  day.setDate(day.getDate() + days);
  return isoDate(day);
}

function TrainDialog({ slug, name, onClose }: { slug: string; name: string; onClose: () => void }) {
  const router = useRouter();
  const dateId = useId();
  const [date, setDate] = useState(addDays(70));
  const [perWeek, setPerWeek] = useState(1);
  const [preview, setPreview] = useState<{ key: string; data?: GoalPreview; error?: string } | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = `${date}|${perWeek}`;

  useEffect(() => {
    if (!date) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      guidePlansApi
        .previewGoal(slug, date, perWeek)
        .then((data) => !cancelled && setPreview({ key, data }))
        .catch((caught: unknown) => !cancelled && setPreview({ key, error: formProblem(caught) ?? "Couldn't plan that." }));
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [slug, date, perWeek, key]);

  const current = preview?.key === key ? preview : null;
  const data = current?.data;
  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      const plan = await guidePlansApi.startGoal(slug, date, perWeek);
      router.push(`/guide/plans/${plan.id}`);
    } catch (caught) {
      setError(formProblem(caught) ?? "Couldn't start the plan.");
      setStarting(false);
    }
  };

  return (
    <Dialog
      title={`Train for ${name}`}
      subtitle="A week-by-week ramp from your biggest day to this one, on real Trekly trails."
      onClose={onClose}
      busy={starting}
      sheet
      footer={
        <>
          <button type="button" className={ui.secondary} onClick={onClose} disabled={starting}>
            Cancel
          </button>
          <button type="button" className={ui.primary} onClick={() => void start()} disabled={!data?.feasible || starting}>
            {starting ? "Starting…" : "Start this plan"}
          </button>
        </>
      }
    >
      <div className={styles.form}>
        <label className={ui.field} htmlFor={dateId}>
          <span className={ui.label}>Goal date</span>
          <input id={dateId} type="date" className={ui.input} min={addDays(1)} value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <div className={ui.field}>
          <span className={ui.label}>Hikes a week</span>
          <div className={ui.segmented} role="group" aria-label="Hikes a week">
            {[1, 2, 3].map((n) => (
              <button key={n} type="button" aria-pressed={perWeek === n} onClick={() => setPerWeek(n)}>
                {n}
              </button>
            ))}
          </div>
        </div>
        <div aria-live="polite" className={styles.preview}>
          {!current && <div className={ui.skeleton} style={{ height: "5rem" }} aria-busy="true" aria-label="Planning" />}
          {current?.error && <p className={ui.error}>{current.error}</p>}
          {data && data.feasible && (
            <>
              <p className={styles.headline}>
                {plural(data.steps.length - 1, "training hike")} over {plural(new Set(data.steps.map((s) => s.week_index)).size - 1 || 1, "week")}, then{" "}
                {name} on {dayLabel(data.target_date)}.
              </p>
              <ol className={styles.stepList}>
                {data.steps.slice(0, 4).map((step) => (
                  <li key={`${step.planned_date}-${step.trail.id}`}>
                    <span>{dayLabel(step.planned_date)}</span> {step.trail.name}
                  </li>
                ))}
                {data.steps.length > 4 && <li className={styles.more}>…and {data.steps.length - 4} more</li>}
              </ol>
            </>
          )}
          {data && !data.feasible && (
            <div className={styles.tooSoon}>
              {data.notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
              <div className={styles.options}>
                <button type="button" className={ui.secondary} onClick={() => setDate(data.earliest_date)}>
                  Use {dayLabel(data.earliest_date)}
                </button>
                {data.easier_goal && (
                  <Link href={trailHref(data.easier_goal.trail)} className={ui.ghost}>
                    Or train for {data.easier_goal.trail.name} by then
                  </Link>
                )}
              </div>
            </div>
          )}
          {error && (
            <p className={ui.error} role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
    </Dialog>
  );
}

function TripDialog({ slug, name, onClose }: { slug: string; name: string; onClose: () => void }) {
  const router = useRouter();
  const dateId = useId();
  const startId = useId();
  const partyId = useId();
  const [date, setDate] = useState(addDays(7));
  const [startTime, setStartTime] = useState("");
  const [party, setParty] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const plan = await guidePlansApi.startTrip({
        trail: slug,
        date,
        start_time: startTime || null,
        party: party.trim() || null,
      });
      router.push(`/guide/plans/${plan.id}`);
    } catch (caught) {
      setError(formProblem(caught) ?? "Couldn't make the trip plan.");
      setSaving(false);
    }
  };

  return (
    <Dialog
      title={`Plan a trip to ${name}`}
      subtitle="Start and turnaround times for your pace, conditions, a gear check and a link to share."
      onClose={onClose}
      busy={saving}
      sheet
      footer={
        <>
          <button type="button" className={ui.secondary} onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="button" className={ui.primary} onClick={() => void save()} disabled={!date || saving}>
            {saving ? "Planning…" : "Make the plan"}
          </button>
        </>
      }
    >
      <div className={styles.form}>
        <label className={ui.field} htmlFor={dateId}>
          <span className={ui.label}>Date</span>
          <input id={dateId} type="date" className={ui.input} min={addDays(0)} value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className={ui.field} htmlFor={startId}>
          <span className={ui.label}>
            Start time <span className={styles.optional}>(optional: we&apos;ll suggest one)</span>
          </span>
          <input id={startId} type="time" className={ui.input} value={startTime} onChange={(e) => setStartTime(e.target.value)} />
        </label>
        <label className={ui.field} htmlFor={partyId}>
          <span className={ui.label}>
            Who&apos;s going <span className={styles.optional}>(optional)</span>
          </span>
          <input
            id={partyId}
            className={ui.input}
            maxLength={200}
            placeholder="e.g. Sam and Alex"
            value={party}
            onChange={(e) => setParty(e.target.value)}
          />
          <span className={ui.hint}>Only shown on a trip link you choose to share.</span>
        </label>
        {error && (
          <p className={ui.error} role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/**
 * Trail page entry points for Trekly Guide plans: "Train for this" and
 * "Plan this trip". Signed-out visitors are sent to sign in and back.
 */
export default function PlanActions({ trail }: { trail: { slug: string; id: string; name: string; retired_at: string | null } }) {
  const { status } = useAuth();
  const router = useRouter();
  const [open, setOpen] = useState<"train" | "trip" | null>(null);
  if (trail.retired_at !== null) return null;

  const openDialog = (which: "train" | "trip") => {
    if (status !== "signedIn") {
      router.push(`/login${nextQuery(trailHref(trail))}`);
      return;
    }
    setOpen(which);
  };

  return (
    <div className={styles.actions}>
      <button type="button" className={ui.secondary} onClick={() => openDialog("train")} aria-haspopup="dialog">
        Train for this
      </button>
      <button type="button" className={ui.secondary} onClick={() => openDialog("trip")} aria-haspopup="dialog">
        Plan this trip
      </button>
      {open === "train" && <TrainDialog slug={trail.slug} name={trail.name} onClose={() => setOpen(null)} />}
      {open === "trip" && <TripDialog slug={trail.slug} name={trail.name} onClose={() => setOpen(null)} />}
    </div>
  );
}
