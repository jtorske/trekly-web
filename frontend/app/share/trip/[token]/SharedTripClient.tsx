"use client";

import { useEffect, useState } from "react";
import ui from "@/components/ui.module.css";
import { clockLabel, dayLabel, zoneLabel, type SharedTrip } from "@/lib/guidePlans";
import { guidePlansApi } from "@/lib/guidePlansApi";
import styles from "../../../guide/plans/[id]/plan.module.css";

/**
 * A shared trip plan, for an emergency contact: no account needed. The link
 * stops working 3 days after the trip, or when its owner turns it off.
 */
export default function SharedTripClient({ token }: { token: string }) {
  const [trip, setTrip] = useState<SharedTrip | null>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    guidePlansApi
      .shared(token, controller.signal)
      .then(setTrip)
      .catch((caught: unknown) => {
        if ((caught as { name?: string }).name !== "AbortError") setGone(true);
      });
    return () => controller.abort();
  }, [token]);

  const rows: [string, string | null][] = trip
    ? [
        ["Start", clockLabel(trip.start_time)],
        ["Back by", clockLabel(trip.return_time)],
        ["Sunset", clockLabel(trip.sunset)],
      ]
    : [];

  return (
    <main className={styles.page}>
      <div className={styles.wrap}>
        {gone && (
          <p className={styles.card}>This trip plan link has expired or was turned off by the person who shared it.</p>
        )}
        {!gone && !trip && <div className={ui.skeleton} style={{ height: "12rem" }} aria-busy="true" aria-label="Loading" />}
        {trip && (
          <>
            <header className={styles.header}>
              <p className={styles.eyebrow}>Shared trip plan</p>
              <h1 className={styles.title}>{trip.trail}</h1>
              <p className={styles.sub}>
                {dayLabel(trip.date, true)} · {trip.region}
              </p>
            </header>
            {trip.party && (
              <section className={styles.card}>
                <h2 className={styles.sectionTitle}>Who&apos;s going</h2>
                <p>{trip.party}</p>
              </section>
            )}
            <section className={styles.card}>
              <h2 className={styles.sectionTitle}>Times</h2>
              <dl className={styles.times}>
                {rows.filter(([, v]) => v).map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
              <p className={ui.hint}>Local time at the trailhead ({zoneLabel(trip.time_zone, trip.date)}).</p>
            </section>
            {trip.trailhead && (
              <section className={styles.card}>
                <h2 className={styles.sectionTitle}>Trailhead</h2>
                <p>
                  {trip.trailhead[0].toFixed(5)}, {trip.trailhead[1].toFixed(5)}{" "}
                  <a className={styles.link} target="_blank" rel="noopener noreferrer"
                    href={`https://www.openstreetmap.org/?mlat=${trip.trailhead[0]}&mlon=${trip.trailhead[1]}#map=14/${trip.trailhead[0]}/${trip.trailhead[1]}`}>
                    Map
                  </a>
                </p>
              </section>
            )}
            <p className={styles.warn}>{trip.advice}</p>
          </>
        )}
      </div>
    </main>
  );
}
