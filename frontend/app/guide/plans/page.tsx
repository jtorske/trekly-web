"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import RequireAuth from "@/components/RequireAuth";
import ui from "@/components/ui.module.css";
import { dayLabel, type PlanSummary } from "@/lib/guidePlans";
import { guidePlansApi } from "@/lib/guidePlansApi";
import { formProblem } from "@/lib/toast";
import styles from "./[id]/plan.module.css";

function PlanList() {
  const [plans, setPlans] = useState<PlanSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    guidePlansApi
      .list(controller.signal)
      .then(setPlans)
      .catch((caught: unknown) => {
        if ((caught as { name?: string }).name !== "AbortError") setError(formProblem(caught) ?? "Couldn't load your plans.");
      });
    return () => controller.abort();
  }, []);
  if (error) return <p className={ui.error} role="alert">{error}</p>;
  if (!plans) return <div className={ui.skeleton} style={{ height: "8rem" }} aria-busy="true" aria-label="Loading" />;
  if (plans.length === 0) {
    return (
      <p className={styles.empty}>
        No plans yet. On any trail page, tap <strong>Train for this</strong> or <strong>Plan this trip</strong>.{" "}
        <Link href="/trail-list" className={styles.link}>
          Explore trails
        </Link>
      </p>
    );
  }
  return (
    <ul className={styles.planList}>
      {plans.map((plan) => (
        <li key={plan.id} className={`${styles.card} ${styles.planItem}`}>
          <span className={styles.eyebrow}>
            {plan.type === "goal" ? "Fast-track plan" : "Trip plan"}
            {plan.status === "completed" ? " · Completed" : ""}
          </span>
          <Link href={`/guide/plans/${plan.id}`} className={styles.trailName}>
            {plan.type === "goal" ? `Training for ${plan.goal.name}` : plan.goal.name}
          </Link>
          <span className={styles.meta}>
            {plan.type === "goal" ? "Goal day" : "Trip"} {dayLabel(plan.target_date, true)}
            {plan.next_step && ` · Next: ${plan.next_step.trail.name}, ${dayLabel(plan.next_step.planned_date)}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

export default function GuidePlansPage() {
  const skeleton = <div className={ui.skeleton} style={{ height: "8rem" }} aria-busy="true" aria-label="Loading" />;
  return (
    <main className={styles.page}>
      <div className={styles.wrap}>
        <header className={styles.header}>
          <p className={styles.eyebrow}>Trekly Guide</p>
          <h1 className={styles.title}>Your plans</h1>
          <p className={styles.sub}>Training plans and trip plans. Private to you.</p>
        </header>
        <Suspense fallback={skeleton}>
          <RequireAuth fallback={skeleton}>
            <PlanList />
          </RequireAuth>
        </Suspense>
      </div>
    </main>
  );
}
