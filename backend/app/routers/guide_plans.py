"""Trekly Guide plans: goal (fast-track training) plans and trip plans.

Signed in, owner-only:
- POST   /api/guide/plans/goal/preview        the plan for a goal and date (nothing stored)
- POST   /api/guide/plans/goal                start a goal plan (422 when the date is too soon)
- POST   /api/guide/plans/trip                start a trip plan
- GET    /api/guide/plans                     my plans
- GET    /api/guide/plans/{id}                one plan, worked out fresh
- PATCH  /api/guide/plans/{id}                trip details, or abandon
- DELETE /api/guide/plans/{id}
- PATCH  /api/guide/plans/{id}/steps/{step}   mark a step done or skipped (re-plans)
- GET    /api/guide/plans/{id}/steps/{step}/alternatives
- POST   /api/guide/plans/{id}/steps/{step}/swap
- POST   /api/guide/plans/{id}/share          a new "Share trip plan" link (the token is shown once)
- DELETE /api/guide/plans/{id}/share          revoke it
- POST   /api/guide/plans/{id}/share-offer    answered "Share it to Activity?" after finishing

Public (no account): GET /api/guide/shared-trips/{token}, only while the link
is live (not revoked, before the trip date + 3 days). It shows who's going,
the trail, the planned start and return; nothing else about the owner.
"""

from __future__ import annotations

import datetime as dt
from datetime import date, datetime, time
from typing import Literal
from uuid import UUID

import threading
import time as clock
from collections import deque

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.auth import CurrentUser, get_current_user
from app.database import get_db
from app.guide import plans as service
from app.guide.estimate import TrailFacts, format_hours
from app.guide.profile import get_hiker_profile
from app.guide.progression import GoalPlan
from app.guide.readiness import LABELS, readiness
from app.guide.trip import Link, build_trip_plan
from app.models.guide_plan import MAX_PARTY, GuidePlan, GuidePlanStep
from app.models.trail import Trail
from app.routers.availability import get_today
from app.routers.guide import facts_of, load_catalogue
from app.schemas.trail import TrailListItemOut
from app.trail_routes import route_for

router = APIRouter(prefix="/api/guide/plans", tags=["trekly guide plans"])
shared_router = APIRouter(prefix="/api/guide/shared-trips", tags=["trekly guide plans"])

MAX_ACTIVE_PLANS = 20


# ---- shapes ---------------------------------------------------------------

class TrailRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    trail: str = Field(min_length=2, max_length=80, description="Trail slug")


class GoalIn(TrailRef):
    target_date: date
    hikes_per_week: int = Field(default=1, ge=1, le=3)


class TripIn(TrailRef):
    date: dt.date
    start_time: time | None = None
    return_time: time | None = None
    party: str | None = Field(default=None, max_length=MAX_PARTY)

    @field_validator("party", mode="before")
    @classmethod
    def _party(cls, value):
        return value.strip() or None if isinstance(value, str) else value


class PlanPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["abandoned"] | None = None
    date: dt.date | None = None
    start_time: time | None = None
    return_time: time | None = None
    party: str | None = Field(default=None, max_length=MAX_PARTY)


class StepPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["done", "skipped"]


class SwapIn(TrailRef):
    pass


class ShareOfferIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    answer: Literal["shared", "dismissed"]


class StepOut(BaseModel):
    id: UUID | None
    week_index: int
    planned_date: date
    status: str
    kind: str
    target_km: float | None
    target_gain_m: int | None
    notes: str | None
    trail: TrailListItemOut


class ReadinessBrief(BaseModel):
    verdict: str
    label: str
    reasons: list[str]


class EasierGoalOut(BaseModel):
    trail: TrailListItemOut
    reason: str


class GoalPreviewOut(BaseModel):
    goal: TrailListItemOut
    target_date: date
    feasible: bool
    weeks_needed: int
    earliest_date: date
    notes: list[str]
    easier_goal: EasierGoalOut | None
    steps: list[StepOut]
    readiness_now: ReadinessBrief


class LinkOut(BaseModel):
    label: str
    url: str


class GearOut(BaseModel):
    key: str
    label: str
    have: bool


class ShareOut(BaseModel):
    state: Literal["none", "active", "revoked", "expired"]
    expires_at: datetime | None


class TripOut(BaseModel):
    trailhead: list[float | None] | None
    trailhead_source: str
    profile: list[list[float]]
    time_zone: str
    sunrise: time | None
    sunset: time | None
    moving_label: str | None
    total_label: str | None
    suggested_start: time | None
    expected_finish: time | None
    latest_start: time | None
    turnaround_by: time | None
    turnaround_kind: str | None
    daylight_warning: str | None
    season: str
    conditions: list[str]
    links: list[LinkOut]
    gear: list[GearOut]
    permits: list[str]
    alert_watchable: bool
    notes: list[str]
    start_time: time | None
    return_time: time | None
    party: str | None
    share: ShareOut


class PlanOut(BaseModel):
    id: UUID
    type: Literal["goal", "trip"]
    status: str
    goal: TrailListItemOut
    target_date: date
    hikes_per_week: int
    created_at: datetime
    completed_at: datetime | None
    # Goal plans
    steps: list[StepOut] = []
    progress: float | None = None
    readiness: ReadinessBrief | None = None
    feasible: bool | None = None
    earliest_date: date | None = None
    notes: list[str] = []
    weeks: int | None = None
    # "Share it to Activity?" after finishing (asked once).
    offer_share_post: bool = False
    share_post_text: str | None = None
    # Trip plans
    trip: TripOut | None = None


class PlanSummaryOut(BaseModel):
    id: UUID
    type: str
    status: str
    goal: TrailListItemOut
    target_date: date
    next_step: StepOut | None


class SharedTripOut(BaseModel):
    trail: str
    region: str
    park: str | None
    trailhead: list[float] | None
    date: dt.date
    start_time: time | None
    return_time: time | None
    sunset: time | None
    time_zone: str
    party: str | None
    advice: str


class ShareCreatedOut(BaseModel):
    token: str
    expires_at: datetime


# ---- helpers --------------------------------------------------------------

class Context:
    """The catalogue and the hiker, loaded once per request."""

    def __init__(self, db: Session, user_id: UUID, today: date):
        self.db, self.user_id, self.today = db, user_id, today
        self.rows = load_catalogue(db)
        self.facts = {f.id: f for f in facts_of(self.rows, today)}
        self._profile = None

    @property
    def profile(self):
        if self._profile is None:
            self._profile = get_hiker_profile(self.db, self.user_id)
        return self._profile

    def reload_profile(self):
        self._profile = None
        return self.profile

    def trail(self, slug: str) -> TrailFacts:
        for trail in self.facts.values():
            if trail.slug == slug.lower():
                return trail
        raise HTTPException(status_code=404, detail="Trail not found")

    def card(self, trail_id: UUID) -> TrailListItemOut:
        row = self.rows.get(trail_id) or self.db.get(Trail, trail_id)
        return TrailListItemOut.model_validate(row)


def _plan(db: Session, user_id: UUID, plan_id: UUID) -> GuidePlan:
    plan = db.scalar(select(GuidePlan).where(GuidePlan.id == plan_id, GuidePlan.user_id == user_id)
                     .options(selectinload(GuidePlan.steps)))
    if plan is None:
        raise HTTPException(status_code=404, detail="Plan not found")
    return plan


def _step_out(ctx: Context, step) -> StepOut:
    return StepOut(
        id=getattr(step, "id", None), week_index=step.week_index, planned_date=step.planned_date,
        status=getattr(step, "status", "upcoming"), kind=step.kind,
        target_km=float(step.target_km) if step.target_km is not None else None,
        target_gain_m=int(step.target_gain_m) if step.target_gain_m is not None else None,
        notes=step.notes, trail=ctx.card(step.trail_id if hasattr(step, "trail_id") else step.trail.id),
    )


def _readiness(ctx: Context, trail: TrailFacts, on: date) -> ReadinessBrief:
    answer = readiness(ctx.profile, trail, on)
    return ReadinessBrief(verdict=answer.verdict, label=LABELS[answer.verdict],
                          reasons=[r.text for r in answer.reasons if r.level != "info"][:3])


def _share_text(plan: GuidePlan, goal_name: str) -> str:
    weeks = max(1, -(-((plan.completed_at.date() if plan.completed_at else plan.target_date)
                       - plan.created_at.date()).days // 7))
    return f"Trained {weeks} week{'s' if weeks != 1 else ''} for {goal_name} with Trekly Guide. Done!"


def _trip_out(ctx: Context, plan: GuidePlan) -> TripOut:
    from app.backcountry.watchable import trail_alerts
    from app.models.trail_campground import TrailCampground
    from app.models.trail_seasonal_condition import TrailSeasonalCondition
    from app.routers.trails import booking_links

    row = ctx.rows.get(plan.goal_trail_id) or ctx.db.get(Trail, plan.goal_trail_id)
    trail = TrailFacts.from_trail(row, ctx.today)
    season = {12: "winter", 1: "winter", 2: "winter", 3: "spring", 4: "spring", 5: "spring", 6: "summer",
              7: "summer", 8: "summer", 9: "fall", 10: "fall", 11: "fall"}[plan.target_date.month]
    condition = ctx.db.query(TrailSeasonalCondition).filter_by(trail_id=row.id, season=season).first()
    links = ctx.db.query(TrailCampground).filter_by(trail_id=row.id).all()
    try:
        bookings = [Link(b.label, b.url) for b in booking_links(links)]
    except Exception:  # noqa: BLE001 - booking links are a nicety; the plan works without them
        bookings = []
    watchable = trail_alerts(ctx.db, [row.id]).get(row.id)
    built = build_trip_plan(
        ctx.profile, trail, plan.target_date, route_entry=route_for(row.name, row.province_code),
        extras={key: getattr(row, key, None) for key in (
            "route_type", "park_type", "winter_access_note", "winter_notes", "winter_report_url",
            "avalanche_source_url", "winter_source_url", "dog_policy_source_url")},
        season_condition={"avg_low_c": float(condition.avg_low_c), "avg_high_c": float(condition.avg_high_c),
                          "precip": condition.precip_likelihood, "high_wind": condition.high_wind}
        if condition else None,
        booking_links=bookings, alert_watchable=bool(watchable and watchable.has_watchable_campgrounds),
    )
    return TripOut(
        trailhead=list(built.trailhead) if built.trailhead else None, trailhead_source=built.trailhead_source,
        profile=[[km, m] for km, m in built.profile], time_zone=built.time_zone,
        sunrise=built.sunrise, sunset=built.sunset,
        moving_label=format_hours(built.moving_hours) if built.moving_hours else None,
        total_label=format_hours(built.total_hours) if built.total_hours else None,
        suggested_start=built.suggested_start, expected_finish=built.expected_finish,
        latest_start=built.latest_start, turnaround_by=built.turnaround_by, turnaround_kind=built.turnaround_kind,
        daylight_warning=built.daylight_warning, season=built.season, conditions=built.conditions,
        links=[LinkOut(label=link.label, url=link.url) for link in built.links],
        gear=[GearOut(key=g.key, label=g.label, have=g.have) for g in built.gear], permits=built.permits,
        alert_watchable=built.alert_watchable, notes=built.notes,
        start_time=plan.start_time, return_time=plan.return_time, party=plan.party,
        share=ShareOut(state=service.share_state(plan), expires_at=plan.share_expires_at),
    )


def plan_out(ctx: Context, plan: GuidePlan, built: GoalPlan | None = None) -> PlanOut:
    out = PlanOut(id=plan.id, type=plan.type, status=plan.status, goal=ctx.card(plan.goal_trail_id),
                  target_date=plan.target_date, hikes_per_week=plan.hikes_per_week, created_at=plan.created_at,
                  completed_at=plan.completed_at)
    if plan.type == "trip":
        out.trip = _trip_out(ctx, plan)
        return out
    goal = ctx.facts.get(plan.goal_trail_id)
    out.steps = [_step_out(ctx, s) for s in sorted(plan.steps, key=lambda s: (s.planned_date, s.created_at))]
    out.progress = service.progress(plan, ctx.profile, ctx.facts)
    out.weeks = max((s.week_index for s in plan.steps), default=0)
    if goal is not None:
        out.readiness = _readiness(ctx, goal, plan.target_date)
    if built is not None:
        out.feasible, out.earliest_date, out.notes = built.feasible, built.earliest_date, built.notes
    if plan.status == "completed" and plan.share_offer_answered_at is None:
        out.offer_share_post = True
        out.share_post_text = _share_text(plan, goal.name if goal else "my goal")
    return out


# ---- goal plans -----------------------------------------------------------

@router.post("/goal/preview", response_model=GoalPreviewOut)
def preview_goal(body: GoalIn, user: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db),
                 today: date = Depends(get_today)):
    ctx = Context(db, user.id, today)
    goal = ctx.trail(body.trail)
    if body.target_date <= today:
        raise HTTPException(status_code=422, detail="Pick a goal date after today.")
    from app.guide.progression import build_goal_plan

    built = build_goal_plan(ctx.profile, goal, body.target_date, list(ctx.facts.values()), today, body.hikes_per_week)
    return GoalPreviewOut(
        goal=ctx.card(goal.id), target_date=body.target_date, feasible=built.feasible, weeks_needed=built.weeks_needed,
        earliest_date=built.earliest_date, notes=built.notes,
        easier_goal=EasierGoalOut(trail=ctx.card(built.easier_goal.trail.id), reason=built.easier_goal.reason)
        if built.easier_goal else None,
        steps=[_step_out(ctx, s) for s in built.steps], readiness_now=_readiness(ctx, goal, body.target_date),
    )


def _active_count(db: Session, user_id: UUID) -> int:
    return len(db.scalars(select(GuidePlan.id).where(GuidePlan.user_id == user_id,
                                                     GuidePlan.status == "active")).all())


@router.post("/goal", response_model=PlanOut, status_code=status.HTTP_201_CREATED)
def start_goal(body: GoalIn, user: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db),
               today: date = Depends(get_today)):
    if _active_count(db, user.id) >= MAX_ACTIVE_PLANS:
        raise HTTPException(status_code=429, detail="You have a lot of active plans. Finish or remove one first.")
    if body.target_date <= today:
        raise HTTPException(status_code=422, detail="Pick a goal date after today.")
    ctx = Context(db, user.id, today)
    try:
        plan, built = service.create_goal_plan(db, user.id, ctx.profile, ctx.trail(body.trail), body.target_date,
                                               body.hikes_per_week, list(ctx.facts.values()), today)
    except service.PlanError as error:
        raise HTTPException(status_code=422, detail=str(error)) from None
    db.commit()
    db.refresh(plan)
    return plan_out(ctx, plan, built)


# ---- trip plans -----------------------------------------------------------

@router.post("/trip", response_model=PlanOut, status_code=status.HTTP_201_CREATED)
def start_trip(body: TripIn, user: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db),
               today: date = Depends(get_today)):
    if _active_count(db, user.id) >= MAX_ACTIVE_PLANS:
        raise HTTPException(status_code=429, detail="You have a lot of active plans. Finish or remove one first.")
    if body.date < today or (body.date - today).days > 366:
        raise HTTPException(status_code=422, detail="Pick a trip date from today to a year from now.")
    ctx = Context(db, user.id, today)
    plan = service.create_trip_plan(db, user.id, ctx.trail(body.trail), body.date, body.start_time,
                                    body.return_time, body.party)
    db.commit()
    db.refresh(plan)
    return plan_out(ctx, plan)


# ---- any plan -------------------------------------------------------------

@router.get("", response_model=list[PlanSummaryOut])
def my_plans(user: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db),
             today: date = Depends(get_today)):
    ctx = Context(db, user.id, today)
    plans = db.scalars(select(GuidePlan).where(GuidePlan.user_id == user.id, GuidePlan.status != "abandoned")
                       .options(selectinload(GuidePlan.steps)).order_by(GuidePlan.target_date)).all()
    out = []
    for plan in plans:
        upcoming = sorted((s for s in plan.steps if s.status == "upcoming"), key=lambda s: s.planned_date)
        out.append(PlanSummaryOut(id=plan.id, type=plan.type, status=plan.status, goal=ctx.card(plan.goal_trail_id),
                                  target_date=plan.target_date,
                                  next_step=_step_out(ctx, upcoming[0]) if upcoming else None))
    return out


@router.get("/{plan_id}", response_model=PlanOut)
def get_plan(plan_id: UUID, user: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db),
             today: date = Depends(get_today)):
    ctx = Context(db, user.id, today)
    return plan_out(ctx, _plan(db, user.id, plan_id))


@router.patch("/{plan_id}", response_model=PlanOut)
def update_plan(plan_id: UUID, body: PlanPatch, user: CurrentUser = Depends(get_current_user),
                db: Session = Depends(get_db), today: date = Depends(get_today)):
    plan = _plan(db, user.id, plan_id)
    fields = body.model_fields_set
    if "status" in fields and body.status == "abandoned":
        plan.status = "abandoned"
        service.revoke_share(plan)
    if fields & {"date", "start_time", "return_time", "party"}:
        if plan.type != "trip":
            raise HTTPException(status_code=422, detail="Only trip plans have those details.")
        if "date" in fields and body.date is not None:
            if body.date < today:
                raise HTTPException(status_code=422, detail="Pick a trip date from today on.")
            plan.target_date = body.date
            if plan.share_token_hash:
                plan.share_expires_at = service.share_expiry(plan)
        if "start_time" in fields:
            plan.start_time = body.start_time
        if "return_time" in fields:
            plan.return_time = body.return_time
        if "party" in fields:
            plan.party = (body.party or "").strip() or None
    db.commit()
    return plan_out(Context(db, user.id, today), _plan(db, user.id, plan_id))


@router.delete("/{plan_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_plan(plan_id: UUID, user: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    plan = _plan(db, user.id, plan_id)
    db.delete(plan)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---- steps ----------------------------------------------------------------

def _step(plan: GuidePlan, step_id: UUID) -> GuidePlanStep:
    step = next((s for s in plan.steps if s.id == step_id), None)
    if step is None:
        raise HTTPException(status_code=404, detail="Step not found")
    return step


@router.patch("/{plan_id}/steps/{step_id}", response_model=PlanOut)
def mark_step(plan_id: UUID, step_id: UUID, body: StepPatch, user: CurrentUser = Depends(get_current_user),
              db: Session = Depends(get_db), today: date = Depends(get_today)):
    plan = _plan(db, user.id, plan_id)
    if plan.type != "goal" or plan.status != "active":
        raise HTTPException(status_code=409, detail="This plan isn't active.")
    ctx = Context(db, user.id, today)
    try:
        service.set_step_status(db, plan, _step(plan, step_id), body.status, ctx.reload_profile, ctx.facts, today)
    except service.PlanError as error:
        raise HTTPException(status_code=422, detail=str(error)) from None
    db.commit()
    return plan_out(Context(db, user.id, today), _plan(db, user.id, plan_id))


@router.get("/{plan_id}/steps/{step_id}/alternatives", response_model=list[TrailListItemOut])
def step_alternatives(plan_id: UUID, step_id: UUID, user: CurrentUser = Depends(get_current_user),
                      db: Session = Depends(get_db), today: date = Depends(get_today)):
    plan = _plan(db, user.id, plan_id)
    ctx = Context(db, user.id, today)
    return [ctx.card(t.id) for t in service.alternatives(plan, _step(plan, step_id), ctx.profile, ctx.facts)]


@router.post("/{plan_id}/steps/{step_id}/swap", response_model=PlanOut)
def swap_step(plan_id: UUID, step_id: UUID, body: SwapIn, user: CurrentUser = Depends(get_current_user),
              db: Session = Depends(get_db), today: date = Depends(get_today)):
    plan = _plan(db, user.id, plan_id)
    if plan.status != "active":
        raise HTTPException(status_code=409, detail="This plan isn't active.")
    ctx = Context(db, user.id, today)
    try:
        service.swap(db, plan, _step(plan, step_id), ctx.trail(body.trail), ctx.profile, ctx.facts)
    except service.PlanError as error:
        raise HTTPException(status_code=422, detail=str(error)) from None
    db.commit()
    return plan_out(Context(db, user.id, today), _plan(db, user.id, plan_id))


# ---- sharing --------------------------------------------------------------

@router.post("/{plan_id}/share", response_model=ShareCreatedOut, status_code=status.HTTP_201_CREATED)
def share_trip(plan_id: UUID, user: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    plan = _plan(db, user.id, plan_id)
    if plan.status != "active":
        raise HTTPException(status_code=409, detail="This plan isn't active.")
    try:
        token = service.create_share(plan)
    except service.PlanError as error:
        raise HTTPException(status_code=422, detail=str(error)) from None
    db.commit()
    return ShareCreatedOut(token=token, expires_at=plan.share_expires_at)


@router.delete("/{plan_id}/share", status_code=status.HTTP_204_NO_CONTENT)
def revoke_trip_share(plan_id: UUID, user: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    service.revoke_share(_plan(db, user.id, plan_id))
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{plan_id}/share-offer", status_code=status.HTTP_204_NO_CONTENT)
def answer_share_offer(plan_id: UUID, body: ShareOfferIn, user: CurrentUser = Depends(get_current_user),
                       db: Session = Depends(get_db)):
    plan = _plan(db, user.id, plan_id)
    if plan.status != "completed":
        raise HTTPException(status_code=409, detail="Finish the plan first.")
    plan.share_offer_answered_at = service._now()
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# Guessing links: tokens are 192 random bits, so guessing can't work, but a
# client that keeps missing is still slowed down. Only misses count, so
# someone opening a real link is never limited by it.
SHARE_MISS_LIMIT = 20
SHARE_MISS_WINDOW_S = 600
SHARED_HEADERS = {
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "Referrer-Policy": "no-referrer",
}
SHARE_GONE = "This trip plan link has expired or was turned off."


class MissLimiter:
    """Per-client count of recent misses (in memory, per API process)."""

    def __init__(self, limit: int, window_s: float, clock_fn=clock.monotonic):
        self.limit, self.window_s, self.clock = limit, window_s, clock_fn
        self._misses: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def _recent(self, key: str) -> deque[float]:
        now = self.clock()
        misses = self._misses.setdefault(key, deque())
        while misses and now - misses[0] > self.window_s:
            misses.popleft()
        return misses

    def blocked(self, key: str) -> bool:
        with self._lock:
            return len(self._recent(key)) >= self.limit

    def miss(self, key: str) -> None:
        with self._lock:
            self._recent(key).append(self.clock())
            if len(self._misses) > 10_000:  # forget idle clients
                for stale in [k for k, v in self._misses.items() if not v]:
                    del self._misses[stale]

    def reset(self) -> None:
        with self._lock:
            self._misses.clear()


share_misses = MissLimiter(SHARE_MISS_LIMIT, SHARE_MISS_WINDOW_S)


def _client_key(request: Request) -> str:
    # The proxy in front of the API appends the address it saw last.
    forwarded = request.headers.get("x-forwarded-for", "")
    last = forwarded.split(",")[-1].strip() if forwarded else ""
    return last or (request.client.host if request.client else "unknown")


@shared_router.get("/{token}", response_model=SharedTripOut)
def shared_trip(token: str, request: Request, response: Response, db: Session = Depends(get_db),
                today: date = Depends(get_today)):
    response.headers.update(SHARED_HEADERS)
    key = _client_key(request)
    if share_misses.blocked(key):
        raise HTTPException(status_code=429, detail="Too many tries. Check the link and try again later.",
                            headers={**SHARED_HEADERS, "Retry-After": str(SHARE_MISS_WINDOW_S)})
    plan = service.shared_plan(db, token)
    if plan is None:
        # One answer for unknown, malformed, revoked and expired links: nothing to tell them apart.
        share_misses.miss(key)
        raise HTTPException(status_code=404, detail=SHARE_GONE, headers=SHARED_HEADERS)
    row = db.get(Trail, plan.goal_trail_id)
    # The same start and return the owner sees (their pace sets the default
    # times); the pace itself, their history and the turnaround cutoffs aren't shared.
    built = build_trip_plan(get_hiker_profile(db, plan.user_id), TrailFacts.from_trail(row, today),
                            plan.target_date, route_entry=route_for(row.name, row.province_code),
                            extras={"route_type": row.route_type})
    start = plan.start_time or built.suggested_start
    back = plan.return_time or built.expected_finish
    advice = ("If they're not back and haven't been in touch by a couple of hours after the return time, "
              "call 911 and give the trail, the trailhead location and this plan.")
    return SharedTripOut(
        trail=row.name, region=row.region, park=row.park_name,
        trailhead=list(built.trailhead[:2]) if built.trailhead else None, date=plan.target_date,
        start_time=start, return_time=back, sunset=built.sunset,
        time_zone=built.time_zone, party=plan.party, advice=advice,
    )
