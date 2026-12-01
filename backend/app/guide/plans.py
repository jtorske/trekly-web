"""Stored Trekly Guide plans: create, re-plan, mark steps, swap, share.

The plan logic is in progression.py and trip.py; this module only stores
their output and keeps it current:

- create_goal_plan() stores a feasible goal plan's steps.
- replan() rebuilds the upcoming steps from their biggest day now. It runs
  after a step is marked done or skipped and after a logged hike matches a
  step (on_hike_logged, called from the Trail Journal). Done, skipped and
  swapped steps never change; nor does the goal date.
- Logging the goal trail completes the plan ("Fast-tracked").
- Trip plans store only the date, the planned start and return, and who's
  going; everything else is worked out when the plan is opened.
- "Share trip plan" creates a random token (only its SHA-256 is stored) that
  works without an account until the trip date + SHARE_DAYS_AFTER, or until
  the owner revokes it.
"""

from __future__ import annotations

import hashlib
import re
import secrets
from datetime import date, datetime, time, timedelta, timezone
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.guide.estimate import TrailFacts
from app.guide.profile import HikerProfile
from app.guide.progression import (
    GoalPlan, PlanStep, _season_fits, build_goal_plan, first_saturday, start_level, within_ramp,
)
from app.models.guide_plan import GuidePlan, GuidePlanStep

SHARE_DAYS_AFTER = 3
# A share token is 24 random bytes (192 bits) as URL-safe base64: 32 characters.
# Anything else is refused before the database is asked.
SHARE_TOKEN_BYTES = 24
SHARE_TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{32}$")
# A logged hike counts for a step planned this many days either side.
MATCH_DAYS = 10
ALTERNATIVES = 2


class PlanError(ValueError):
    """Something the request got wrong (shown to the user)."""


def _now() -> datetime:
    return datetime.now(timezone.utc)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


# ---- goal plans -----------------------------------------------------------

def _store_steps(db: Session, plan: GuidePlan, steps: list[PlanStep]) -> None:
    for step in steps:
        db.add(GuidePlanStep(
            plan_id=plan.id, week_index=min(60, max(0, step.week_index)), trail_id=step.trail.id,
            planned_date=step.planned_date, kind=step.kind, status="upcoming",
            target_km=step.target_km, target_gain_m=round(step.target_gain_m) if step.target_gain_m else None,
            notes=(step.notes or None) and step.notes[:300],
        ))


def create_goal_plan(db: Session, user_id: UUID, profile: HikerProfile, goal: TrailFacts, target_date: date,
                     hikes_per_week: int, catalogue: list[TrailFacts], today: date) -> tuple[GuidePlan, GoalPlan]:
    built = build_goal_plan(profile, goal, target_date, catalogue, today, hikes_per_week)
    if not built.feasible:
        raise PlanError(" ".join(built.notes) or "That date is too soon for a safe build-up.")
    plan = GuidePlan(user_id=user_id, type="goal", goal_trail_id=goal.id, target_date=target_date,
                     status="active", hikes_per_week=hikes_per_week)
    db.add(plan)
    db.flush()
    _store_steps(db, plan, built.steps)
    db.flush()
    return plan, built


def done_trails(plan: GuidePlan, facts: dict) -> list[TrailFacts]:
    return [facts[s.trail_id] for s in plan.steps if s.status == "done" and s.trail_id in facts]


def replan(db: Session, plan: GuidePlan, profile: HikerProfile, facts: dict, today: date) -> GoalPlan | None:
    """Rebuild the upcoming steps from today. Returns the new plan (with its
    feasibility), or None for a finished plan."""
    if plan.type != "goal" or plan.status != "active":
        return None
    goal = facts.get(plan.goal_trail_id)
    if goal is None:
        return None
    built = build_goal_plan(profile, goal, plan.target_date, list(facts.values()), today, plan.hikes_per_week,
                            done=done_trails(plan, facts))
    for step in list(plan.steps):
        if step.status == "upcoming":
            plan.steps.remove(step)
            db.delete(step)
    db.flush()
    keep_weeks = max((s.week_index for s in plan.steps), default=0)
    first = first_saturday(today)
    upcoming = [s for s in built.steps if s.planned_date >= first or s.kind == "goal"]
    for step in upcoming:
        db.add(GuidePlanStep(
            plan_id=plan.id, week_index=min(60, keep_weeks + step.week_index), trail_id=step.trail.id,
            planned_date=step.planned_date, kind=step.kind, status="upcoming", target_km=step.target_km,
            target_gain_m=round(step.target_gain_m) if step.target_gain_m else None,
            notes=(step.notes or None) and step.notes[:300],
        ))
    db.flush()
    db.refresh(plan)
    return built


def set_step_status(db: Session, plan: GuidePlan, step: GuidePlanStep, status: str, profile_loader, facts: dict,
                    today: date) -> None:
    """Mark a step done or skipped (only upcoming ones), then re-plan."""
    if step.status != "upcoming":
        raise PlanError("Only upcoming steps can be marked.")
    if status not in ("done", "skipped"):
        raise PlanError("Mark a step done or skipped.")
    step.status = status
    if step.kind == "goal" and status == "done":
        complete(plan)
        db.flush()
        return
    db.flush()
    replan(db, plan, profile_loader(), facts, today)


def complete(plan: GuidePlan) -> None:
    plan.status = "completed"
    plan.completed_at = _now()
    for step in plan.steps:
        if step.status == "upcoming" and step.kind != "goal":
            step.status = "skipped"
        if step.kind == "goal":
            step.status = "done"


def on_hike_logged(db: Session, user_id: UUID, trail_id: UUID, hiked_on: date | None, profile_loader,
                   facts_loader, today: date) -> list[GuidePlan]:
    """A hike just went in the Trail Journal: mark the matching step done in
    their active goal plans and re-plan. Returns the plans that changed."""
    plans = db.scalars(
        select(GuidePlan).where(GuidePlan.user_id == user_id, GuidePlan.type == "goal",
                                GuidePlan.status == "active").options(selectinload(GuidePlan.steps))
    ).all()
    changed = []
    on = hiked_on or today
    for plan in plans:
        match = next((s for s in sorted(plan.steps, key=lambda s: s.planned_date)
                      if s.status == "upcoming" and s.trail_id == trail_id
                      and abs((s.planned_date - on).days) <= MATCH_DAYS), None)
        if match is None:
            continue
        match.status = "done"
        if match.kind == "goal":
            complete(plan)
        else:
            db.flush()
            replan(db, plan, profile_loader(), facts_loader(), today)
        changed.append(plan)
    db.flush()
    return changed


def alternatives(plan: GuidePlan, step: GuidePlanStep, profile: HikerProfile, facts: dict) -> list[TrailFacts]:
    """ALTERNATIVES trails that could stand in for this step: as big or a
    little smaller, within the ramp of everything before it, fit for its date."""
    if step.status != "upcoming" or step.kind == "goal":
        return []
    before = [facts[s.trail_id] for s in plan.steps
              if s.trail_id in facts and s.planned_date < step.planned_date and s.status in ("done", "upcoming")]
    level = start_level(profile, before)
    current = facts.get(step.trail_id)
    if current is None:
        return []
    used = {s.trail_id for s in plan.steps if s.status != "swapped"}
    goal = facts.get(plan.goal_trail_id)
    candidates = []
    for trail in facts.values():
        if trail.id in used or trail.id == plan.goal_trail_id or trail.distance_km is None:
            continue
        if trail.nights != current.nights or not within_ramp(trail, level):
            continue
        if not _season_fits(profile, trail, step.planned_date):
            continue
        gap = abs((trail.per_day_km or 0) - (current.per_day_km or 0)) / max(current.per_day_km or 1, 1)
        if trail.per_day_gain is not None and current.per_day_gain:
            gap += abs(trail.per_day_gain - current.per_day_gain) / current.per_day_gain
        if goal is not None and trail.province_code != goal.province_code and \
                trail.province_code != profile.home_province:
            gap += 1.0
        candidates.append((gap, trail.popularity_rank or 999, trail.name, trail))
    return [c[3] for c in sorted(candidates)[:ALTERNATIVES]]


def swap(db: Session, plan: GuidePlan, step: GuidePlanStep, trail: TrailFacts, profile: HikerProfile,
         facts: dict) -> GuidePlanStep:
    if trail.id not in {t.id for t in alternatives(plan, step, profile, facts)}:
        raise PlanError("Pick one of the suggested alternatives.")
    step.status = "swapped"
    new = GuidePlanStep(plan_id=plan.id, week_index=step.week_index, trail_id=trail.id,
                        planned_date=step.planned_date, kind=step.kind, status="upcoming",
                        target_km=step.target_km, target_gain_m=step.target_gain_m,
                        notes=f"Swapped in for {facts[step.trail_id].name}."[:300] if step.trail_id in facts else None)
    plan.steps.append(new)
    db.flush()
    return new


def progress(plan: GuidePlan, profile: HikerProfile, facts: dict) -> float:
    """0-1 toward the goal's per-day distance and gain, from where the plan started."""
    goal = facts.get(plan.goal_trail_id)
    if goal is None:
        return 0.0
    if plan.status == "completed":
        return 1.0
    level = start_level(profile, done_trails(plan, facts))
    shares = [min(1.0, now / goal_value)
              for now, goal_value in ((level.km, goal.per_day_km), (level.gain, goal.per_day_gain)) if goal_value]
    return round(sum(shares) / len(shares), 2) if shares else 0.0


# ---- trip plans -----------------------------------------------------------

def create_trip_plan(db: Session, user_id: UUID, trail: TrailFacts, on_date: date, start_time: time | None,
                     return_time: time | None, party: str | None) -> GuidePlan:
    plan = GuidePlan(user_id=user_id, type="trip", goal_trail_id=trail.id, target_date=on_date, status="active",
                     start_time=start_time, return_time=return_time, party=party)
    db.add(plan)
    db.flush()
    return plan


def share_expiry(plan: GuidePlan) -> datetime:
    end = plan.target_date + timedelta(days=SHARE_DAYS_AFTER + 1)
    return datetime(end.year, end.month, end.day, tzinfo=timezone.utc)


def create_share(plan: GuidePlan) -> str:
    """A new link (replacing any earlier one). Returns the token, shown once."""
    if plan.type != "trip":
        raise PlanError("Only trip plans can be shared.")
    token = secrets.token_urlsafe(SHARE_TOKEN_BYTES)
    plan.share_token_hash = token_hash(token)
    plan.share_expires_at = share_expiry(plan)
    plan.share_revoked_at = None
    return token


def revoke_share(plan: GuidePlan) -> None:
    if plan.share_token_hash:
        plan.share_revoked_at = _now()


def shared_plan(db: Session, token: str, now: datetime | None = None) -> GuidePlan | None:
    """The trip plan behind a share token, if the link is still live."""
    if not isinstance(token, str) or not SHARE_TOKEN_RE.fullmatch(token):
        return None
    plan = db.scalar(select(GuidePlan).where(GuidePlan.share_token_hash == token_hash(token)))
    now = now or _now()
    if plan is None or plan.type != "trip" or plan.share_revoked_at is not None:
        return None
    expires = plan.share_expires_at
    if expires is not None and expires.tzinfo is None:
        expires = expires.replace(tzinfo=timezone.utc)
    if expires is None or now >= expires:
        return None
    return plan


def share_state(plan: GuidePlan, now: datetime | None = None) -> str:
    """none | active | revoked | expired"""
    if not plan.share_token_hash:
        return "none"
    if plan.share_revoked_at is not None:
        return "revoked"
    expires = plan.share_expires_at
    if expires is not None and expires.tzinfo is None:
        expires = expires.replace(tzinfo=timezone.utc)
    return "expired" if expires is None or (now or _now()) >= expires else "active"
