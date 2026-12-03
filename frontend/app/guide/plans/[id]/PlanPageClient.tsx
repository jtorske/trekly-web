"use client";

import { Suspense, useCallback, useEffect, useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import RequireAuth from "@/components/RequireAuth";
import ui from "@/components/ui.module.css";
import WeatherSection, { useTrailForecast } from "@/app/trails/WeatherSection";
import {
  FORECAST_DAYS,
  KIND_LABELS,
  STATUS_LABELS,
  clockLabel,
  dayLabel,
  forecastCovers,
  nextStep,
  profilePath,
  shareUrl,
  weeks,
  zoneLabel,
  type GuidePlan,
  type PlanStep,
} from "@/lib/guidePlans";
import { isoDate } from "@/lib/guide";
import { guidePlansApi } from "@/lib/guidePlansApi";
import { putHikeLog } from "@/lib/hikeLogsApi";
import { shareOrigin, trailHref } from "@/lib/site";
import type { TrailListItem } from "@/lib/trailsApi";
import { formProblem, toast } from "@/lib/toast";
import { formatDistance, formatElevation, formatTrailDistance, formatTrailElevation } from "@/lib/units";
import { useUnits } from "@/lib/useUnits";
import styles from "./plan.module.css";

// ---------------------------------------------------------------- goal plans

function StepRow({ plan, step, onChange }: { plan: GuidePlan; step: PlanStep; onChange: (plan: GuidePlan) => void }) {
  const [units] = useUnits();
  const [busy, setBusy] = useState(false);
  const [options, setOptions] = useState<TrailListItem[] | null>(null);
  const active = plan.status === "active" && step.status === "upcoming" && step.id;
  const meta = [
    formatTrailDistance(step.trail.distance_km, step.trail.route_type, units),
    step.trail.elevation_gain_m != null ? `${formatTrailElevation(step.trail.elevation_gain_m, units)} gain` : null,
  ].filter(Boolean);

  const act = async (work: () => Promise<GuidePlan>, what: string) => {
    setBusy(true);
    try {
      onChange(await work());
      setOptions(null);
    } catch (caught) {
      toast.failure(what, caught);
    } finally {
      setBusy(false);
    }
  };

  const loadOptions = async () => {
    if (!step.id) return;
    setBusy(true);
    try {
      setOptions(await guidePlansApi.alternatives(plan.id, step.id));
    } catch (caught) {
      toast.failure("load alternatives", caught);
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className={`${styles.step} ${styles[`status_${step.status}`]} ${step.kind === "goal" ? styles.goalStep : ""}`}>
      <div className={styles.stepHead}>
        <span className={styles.date}>{dayLabel(step.planned_date)}</span>
        <span className={styles.kind}>{KIND_LABELS[step.kind]}</span>
        <span className={`${styles.chip} ${styles[`chip_${step.status}`]}`}>{STATUS_LABELS[step.status]}</span>
      </div>
      <Link href={trailHref(step.trail)} className={styles.trailName}>
        {step.trail.name}
      </Link>
      <p className={styles.meta}>
        {step.trail.region}
        {meta.length > 0 && ` · ${meta.join(" · ")}`}
      </p>
      {step.notes && <p className={styles.note}>{step.notes}</p>}
      {active && (
        <div className={styles.stepActions}>
          <button type="button" className={ui.secondary} disabled={busy}
            onClick={() => void act(() => guidePlansApi.markStep(plan.id, step.id!, "done"), "mark the hike done")}>
            Done
          </button>
          {step.kind !== "goal" && (
            <>
              <button type="button" className={ui.ghost} disabled={busy}
                onClick={() => void act(() => guidePlansApi.markStep(plan.id, step.id!, "skipped"), "skip the hike")}>
                Skip
              </button>
              <button type="button" className={ui.ghost} disabled={busy} aria-expanded={options !== null}
                onClick={() => (options ? setOptions(null) : void loadOptions())}>
                Swap
              </button>
            </>
          )}
        </div>
      )}
      {options && (
        <div className={styles.swap}>
          {options.length === 0 ? (
            <p className={ui.hint}>No other trail fits this week right now.</p>
          ) : (
            <>
              <p className={ui.hint}>Swap for one of these (same size, fit for the date):</p>
              {options.map((option) => (
                <button key={option.id} type="button" className={ui.secondary} disabled={busy}
                  onClick={() => void act(() => guidePlansApi.swap(plan.id, step.id!, option.slug), "swap the hike")}>
                  {option.name}
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </li>
  );
}

function ShareOffer({ plan, onDone }: { plan: GuidePlan; onDone: () => void }) {
  const [text, setText] = useState(plan.share_post_text ?? "");
  const [busy, setBusy] = useState(false);
  const goal = plan.steps.find((s) => s.kind === "goal");
  const share = async () => {
    if (!goal) return;
    setBusy(true);
    try {
      // The goal hike's own post, with this note: nothing is posted without this tap.
      await putHikeLog(goal.trail.id, { hiked_on: goal.planned_date <= todayIso() ? goal.planned_date : todayIso(),
                                         note: text.trim() || null, photo_path: null, share: true });
      await guidePlansApi.answerShareOffer(plan.id, "shared");
      toast.success("Shared to Activity");
      onDone();
    } catch (caught) {
      toast.failure("share it", caught);
    } finally {
      setBusy(false);
    }
  };
  const dismiss = async () => {
    await guidePlansApi.answerShareOffer(plan.id, "dismissed").catch(() => undefined);
    onDone();
  };
  return (
    <section className={styles.offer} aria-labelledby="offer-title">
      <h2 id="offer-title" className={styles.sectionTitle}>
        You did it!
      </h2>
      <p>Share it with your followers? You can edit the words first. Nothing is posted unless you choose to.</p>
      <label className={ui.field}>
        <span className={ui.srOnly}>Post text</span>
        <textarea className={ui.input} rows={2} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className={styles.row}>
        <button type="button" className={ui.primary} onClick={() => void share()} disabled={busy}>
          Share to Activity
        </button>
        <button type="button" className={ui.ghost} onClick={() => void dismiss()} disabled={busy}>
          Not now
        </button>
      </div>
    </section>
  );
}

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function GoalPlanView({ plan, onChange }: { plan: GuidePlan; onChange: (plan: GuidePlan) => void }) {
  const percent = Math.round((plan.progress ?? 0) * 100);
  const next = nextStep(plan.steps);
  return (
    <>
      <header className={styles.header}>
        <p className={styles.eyebrow}>Fast-track plan</p>
        <h1 className={styles.title}>Training for {plan.goal.name}</h1>
        <p className={styles.sub}>
          Goal day {dayLabel(plan.target_date, true)} · {plan.hikes_per_week} hike{plan.hikes_per_week > 1 ? "s" : ""} a week
          {plan.status !== "active" && ` · ${plan.status === "completed" ? "Completed" : "Stopped"}`}
        </p>
      </header>

      {plan.offer_share_post && <ShareOffer plan={plan} onDone={() => onChange({ ...plan, offer_share_post: false })} />}

      <section className={styles.card} aria-label="Progress">
        <div className={styles.progressHead}>
          <span>Progress toward {plan.goal.name}</span>
          <strong>{percent}%</strong>
        </div>
        <div className={styles.bar} role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}
          aria-label={`${percent}% of the way to the goal's distance and climb`}>
          <span style={{ width: `${percent}%` }} />
        </div>
        {plan.readiness && (
          <div className={styles.readiness}>
            <span className={`${styles.verdict} ${styles[plan.readiness.verdict]}`}>{plan.readiness.label}</span>
            <span>for {plan.goal.name} on goal day, from what you&apos;ve done so far.</span>
            {plan.readiness.reasons.length > 0 && (
              <ul className={styles.reasons}>
                {plan.readiness.reasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {next && plan.status === "active" && (
          <p className={styles.next}>
            Next: <strong>{next.trail.name}</strong> on {dayLabel(next.planned_date)}. Log it in your Trail Journal and
            the plan updates itself.
          </p>
        )}
        {plan.notes.map((note) => (
          <p key={note} className={styles.warn}>
            {note}
          </p>
        ))}
      </section>

      <ol className={styles.timeline} aria-label="Plan by week">
        {weeks(plan.steps).map(({ week, steps }) => (
          <li key={week} className={styles.week}>
            <h2 className={styles.weekTitle}>{steps.some((s) => s.kind === "goal") ? "Goal day" : `Week ${week}`}</h2>
            <ul className={styles.steps}>
              {steps.map((step) => (
                <StepRow key={step.id ?? `${step.planned_date}-${step.trail.id}`} plan={plan} step={step} onChange={onChange} />
              ))}
            </ul>
          </li>
        ))}
      </ol>
    </>
  );
}

// ---------------------------------------------------------------- trip plans

function Profile({ profile }: { profile: [number, number][] }) {
  const [units] = useUnits();
  const path = profilePath(profile, 300, 60);
  if (!path) return null;
  const low = Math.min(...profile.map(([, m]) => m));
  const high = Math.max(...profile.map(([, m]) => m));
  return (
    <figure className={styles.profile}>
      <svg viewBox="0 0 300 60" preserveAspectRatio="none" role="img"
        aria-label={`Elevation profile from ${formatElevation(low, units)} to ${formatElevation(high, units)}`}>
        <path d={`${path} L300 60 L0 60 Z`} className={styles.profileFill} />
        <path d={path} className={styles.profileLine} />
      </svg>
      <figcaption className={ui.hint}>
        {formatElevation(low, units)} to {formatElevation(high, units)} over{" "}
        {formatDistance(profile[profile.length - 1][0], units)} (one way, from the mapped route)
      </figcaption>
    </figure>
  );
}

function ShareCard({ plan, onChange }: { plan: GuidePlan; onChange: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const linkId = useId();
  const state = plan.trip?.share.state ?? "none";
  const create = async () => {
    setBusy(true);
    try {
      const { token } = await guidePlansApi.share(plan.id);
      setUrl(shareUrl(shareOrigin(window.location.origin), token));
      onChange();
    } catch (caught) {
      toast.failure("make a share link", caught);
    } finally {
      setBusy(false);
    }
  };
  const revoke = async () => {
    setBusy(true);
    try {
      await guidePlansApi.revokeShare(plan.id);
      setUrl(null);
      toast.success("Link turned off");
      onChange();
    } catch (caught) {
      toast.failure("turn the link off", caught);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={`${styles.card} ${styles.noPrint}`} aria-labelledby="share-title">
      <h2 id="share-title" className={styles.sectionTitle}>
        Share trip plan
      </h2>
      <p className={ui.hint}>
        A private link for someone who should know where you are: who&apos;s going, the trail, the trailhead and your
        start and return times. No account needed. It stops working 3 days after the trip, or when you turn it off.
      </p>
      {url && (
        <div className={styles.row}>
          <label htmlFor={linkId} className={ui.srOnly}>
            Share link
          </label>
          <input id={linkId} className={ui.input} readOnly value={url} onFocus={(e) => e.target.select()} />
          <button type="button" className={ui.secondary}
            onClick={() => navigator.clipboard?.writeText(url).then(() => toast.success("Link copied"), () => undefined)}>
            Copy
          </button>
        </div>
      )}
      {state === "active" && !url && <p>A link is live until {plan.trip?.share.expires_at?.slice(0, 10)}. For a copy, make a new one (the old one stops working).</p>}
      <div className={styles.row}>
        <button type="button" className={ui.primary} onClick={() => void create()} disabled={busy || plan.status !== "active"}>
          {state === "active" ? "Make a new link" : "Create link"}
        </button>
        {state === "active" && (
          <button type="button" className={ui.ghost} onClick={() => void revoke()} disabled={busy}>
            Turn off link
          </button>
        )}
      </div>
    </section>
  );
}

function TripDetailsForm({ plan, onSaved }: { plan: GuidePlan; onSaved: (plan: GuidePlan) => void }) {
  const trip = plan.trip!;
  const [start, setStart] = useState(trip.start_time?.slice(0, 5) ?? "");
  const [back, setBack] = useState(trip.return_time?.slice(0, 5) ?? "");
  const [party, setParty] = useState(trip.party ?? "");
  const [busy, setBusy] = useState(false);
  const dirty = start !== (trip.start_time?.slice(0, 5) ?? "") || back !== (trip.return_time?.slice(0, 5) ?? "") ||
    party !== (trip.party ?? "");
  const save = async () => {
    setBusy(true);
    try {
      onSaved(await guidePlansApi.update(plan.id, { start_time: start || null, return_time: back || null, party: party.trim() || null }));
      toast.success("Trip plan saved");
    } catch (caught) {
      toast.failure("save the trip plan", caught);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={styles.card} aria-labelledby="details-title">
      <h2 id="details-title" className={styles.sectionTitle}>
        Your plan
      </h2>
      <div className={styles.fields}>
        <label className={ui.field}>
          <span className={ui.label}>Start</span>
          <input type="time" className={ui.input} value={start} onChange={(e) => setStart(e.target.value)} />
        </label>
        <label className={ui.field}>
          <span className={ui.label}>Back by</span>
          <input type="time" className={ui.input} value={back} onChange={(e) => setBack(e.target.value)} />
        </label>
        <label className={`${ui.field} ${styles.wide}`}>
          <span className={ui.label}>Who&apos;s going</span>
          <input className={ui.input} maxLength={200} value={party} onChange={(e) => setParty(e.target.value)} />
        </label>
      </div>
      {dirty && (
        <button type="button" className={`${ui.primary} ${styles.noPrint}`} onClick={() => void save()} disabled={busy}>
          Save
        </button>
      )}
    </section>
  );
}

function TripPlanView({ plan, onChange, reload }: { plan: GuidePlan; onChange: (plan: GuidePlan) => void; reload: () => void }) {
  const [units] = useUnits();
  const trip = plan.trip!;
  const goal = plan.goal;
  const forecast = useTrailForecast({
    id: goal.id,
    latitude: goal.latitude ?? null,
    longitude: goal.longitude ?? null,
    max_elevation_m: null,
    trailhead: trip.trailhead ? { latitude: trip.trailhead[0], longitude: trip.trailhead[1], elevation_m: trip.trailhead[2] } : null,
  } as Parameters<typeof useTrailForecast>[0]);
  const missing = trip.gear.filter((g) => !g.have);
  const times: [string, string | null][] = [
    ["Suggested start", clockLabel(trip.suggested_start)],
    ["Expected finish", clockLabel(trip.expected_finish)],
    ["Latest start", clockLabel(trip.latest_start)],
    [trip.turnaround_kind === "turnaround" ? "Turn around by" : "Halfway by", clockLabel(trip.turnaround_by)],
    ["Sunrise", clockLabel(trip.sunrise)],
    ["Sunset", clockLabel(trip.sunset)],
  ];
  return (
    <>
      <header className={styles.header}>
        <p className={styles.eyebrow}>Trip plan</p>
        <h1 className={styles.title}>{goal.name}</h1>
        <p className={styles.sub}>
          {dayLabel(plan.target_date, true)} · {goal.region}
        </p>
        <button type="button" className={`${ui.secondary} ${styles.noPrint}`} onClick={() => window.print()}>
          Print
        </button>
      </header>

      <section className={styles.card} aria-labelledby="times-title">
        <h2 id="times-title" className={styles.sectionTitle}>
          Times for you
        </h2>
        {trip.total_label && (
          <p>
            About {trip.moving_label} moving at your pace, {trip.total_label} with breaks. Times are local ({zoneLabel(trip.time_zone, plan.target_date)}).
          </p>
        )}
        <dl className={styles.times}>
          {times.filter(([, v]) => v).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        {trip.daylight_warning && <p className={styles.warn}>{trip.daylight_warning}</p>}
        {trip.notes.map((n) => (
          <p key={n} className={ui.hint}>
            {n}
          </p>
        ))}
      </section>

      <TripDetailsForm plan={plan} onSaved={onChange} />

      <section className={styles.card} aria-labelledby="where-title">
        <h2 id="where-title" className={styles.sectionTitle}>
          Trailhead
        </h2>
        {trip.trailhead ? (
          <p>
            {trip.trailhead[0].toFixed(5)}, {trip.trailhead[1].toFixed(5)}
            {trip.trailhead[2] != null && ` · ${formatTrailElevation(trip.trailhead[2], units)}`}{" "}
            <a className={styles.link} target="_blank" rel="noopener noreferrer"
              href={`https://www.openstreetmap.org/?mlat=${trip.trailhead[0]}&mlon=${trip.trailhead[1]}#map=14/${trip.trailhead[0]}/${trip.trailhead[1]}`}>
              Map
            </a>
            {trip.trailhead_source === "trail" && <span className={ui.hint}> (the trail&apos;s listed location: no mapped route yet)</span>}
          </p>
        ) : (
          <p className={ui.hint}>Trekly doesn&apos;t have this trailhead&apos;s location yet.</p>
        )}
        <Profile profile={trip.profile} />
      </section>

      {forecastCovers(plan.target_date, isoDate(new Date())) ? (
        <WeatherSection state={forecast} units={units} latitude={goal.latitude ?? null} longitude={goal.longitude ?? null}
          provinceCode={goal.province_code} countryCode={goal.country_code} className={styles.card} />
      ) : (
        <section className={styles.card} aria-labelledby="weather-title">
          <h2 id="weather-title" className={styles.sectionTitle}>Weather</h2>
          <p className={ui.hint}>
            The trailhead forecast shows here from {FORECAST_DAYS - 1} days before the trip. Check it again then, with
            the official forecasts.
          </p>
        </section>
      )}

      {(trip.conditions.length > 0 || trip.links.length > 0) && (
        <section className={styles.card} aria-labelledby="cond-title">
          <h2 id="cond-title" className={styles.sectionTitle}>
            Conditions and official links
          </h2>
          <ul className={styles.list}>
            {trip.conditions.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <ul className={styles.links}>
            {trip.links.map((l) => (
              <li key={l.url}>
                <a className={styles.link} href={l.url} target="_blank" rel="noopener noreferrer">
                  {l.label}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={styles.card} aria-labelledby="gear-title">
        <h2 id="gear-title" className={styles.sectionTitle}>
          Gear check
        </h2>
        <ul className={styles.gear}>
          {trip.gear.map((g) => (
            <li key={g.key} className={g.have ? styles.have : styles.missing}>
              <span aria-hidden="true">{g.have ? "✓" : "○"}</span> {g.label}
              <span className={ui.srOnly}>{g.have ? " (in your gear)" : " (not in your gear)"}</span>
            </li>
          ))}
        </ul>
        {missing.length > 0 && (
          <p className={`${ui.hint} ${styles.noPrint}`}>
            {missing.length} item{missing.length === 1 ? "" : "s"} not in your gear yet. <Link href="/gear" className={styles.link}>Add gear</Link>
            {" "}if you already own them, or borrow before you go.
          </p>
        )}
      </section>

      {trip.permits.length > 0 && (
        <section className={styles.card} aria-labelledby="permits-title">
          <h2 id="permits-title" className={styles.sectionTitle}>
            Permits and reservations
          </h2>
          <ul className={styles.list}>
            {trip.permits.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          {trip.alert_watchable && (
            <Link href={`${trailHref(goal)}#campgrounds`} className={`${ui.secondary} ${styles.noPrint}`}>
              Set an alert
            </Link>
          )}
        </section>
      )}

      <ShareCard plan={plan} onChange={reload} />
    </>
  );
}

// ---------------------------------------------------------------- page

function PlanBody({ id }: { id: string }) {
  const router = useRouter();
  const [plan, setPlan] = useState<GuidePlan | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    (signal?: AbortSignal) =>
      guidePlansApi
        .get(id, signal)
        .then(setPlan)
        .catch((caught: unknown) => {
          if ((caught as { name?: string }).name !== "AbortError") setError(formProblem(caught) ?? "Couldn't load this plan.");
        }),
    [id],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const remove = async () => {
    try {
      await guidePlansApi.remove(id);
      toast.success("Plan removed");
      router.push("/guide/plans");
    } catch (caught) {
      toast.failure("remove the plan", caught);
    }
  };

  if (error) return <p className={ui.error} role="alert">{error === "Plan not found" ? "This plan doesn't exist or isn't yours." : error}</p>;
  if (!plan) return <div className={ui.skeleton} style={{ height: "16rem" }} aria-busy="true" aria-label="Loading plan" />;
  return (
    <>
      {plan.type === "goal" ? (
        <GoalPlanView plan={plan} onChange={setPlan} />
      ) : (
        <TripPlanView plan={plan} onChange={setPlan} reload={() => void load()} />
      )}
      <div className={`${styles.footer} ${styles.noPrint}`}>
        <Link href="/guide/plans" className={styles.link}>
          All your plans
        </Link>
        <button type="button" className={ui.ghost} onClick={() => void remove()}>
          Remove plan
        </button>
      </div>
    </>
  );
}

export default function PlanPageClient({ id }: { id: string }) {
  const skeleton = <div className={ui.skeleton} style={{ height: "16rem" }} aria-busy="true" aria-label="Loading" />;
  return (
    <main className={styles.page}>
      <div className={styles.wrap}>
        <Link href="/guide/plans" className={`${styles.back} ${styles.noPrint}`}>
          ← Your plans
        </Link>
        <Suspense fallback={skeleton}>
          <RequireAuth fallback={skeleton}>
            <PlanBody id={id} />
          </RequireAuth>
        </Suspense>
      </div>
    </main>
  );
}
