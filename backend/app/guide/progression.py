"""Fast-track goal plans: build_goal_plan(profile, goal, target_date, ...).

Deterministic. The plan ramps from the biggest day they've done (per-day
distance and gain, as in profile.py) to the goal trail:

- Each build week aims RAMP (12.5%) above the biggest day so far and never
  picks a trail more than MAX_RAMP (15%) above it, in distance or gain. The
  biggest day so far includes every step already planned, so the ramp holds
  on the real trails picked, not just the targets.
- Every RECOVERY_EVERY-th week is a lighter recovery week (RECOVERY_SHARE of
  the last target).
- The goal comes once the biggest day is within MAX_RAMP of it.
- Multi-day goals add a back-to-back weekend and, unless they've done one, an
  overnight (with a pack-weight note) in the last weeks.
- Each step is a REAL catalogue trail that suits its date (season, official
  winter routes, avalanche rules as in recommend.py), isn't Not yet for
  season or avalanche reasons, stays near home or the goal, isn't used more
  than MAX_REPEATS times, and avoids the same park two weeks running. When
  nothing fits, the step repeats the nearest fit with a note.

If the target date leaves too few weeks, the plan says so (feasible False)
with the earliest realistic date and, when there is one, a closer, easier
goal they could reach by the date instead.

replan() rebuilds the upcoming steps after a logged or skipped hike, starting
from their new biggest day; done and skipped steps stay as they were.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field, replace
from datetime import date, timedelta
from typing import Iterable

from app.guide.estimate import TrailFacts, this_weekend
from app.guide.profile import HikerProfile
from app.guide.recommend import AVOID_KEEPS, GuideRequest, _season_ok
from app.guide.rules import blocker

RAMP = 0.125
MAX_RAMP = 0.15
RECOVERY_EVERY = 4
RECOVERY_SHARE = 0.8
MAX_REPEATS = 2
MAX_WEEKS = 30
MAINTAIN_WEEKS = 2
# A pick this far under its target still counts as progress.
MIN_PICK_SHARE = 0.8
HIGH_POINT_STEP = 500  # m: when the goal tops out this much higher, ramp the high point too
PACK_NOTE = ("Carry your full overnight pack. A base weight under about 9 kg, plus food and water, "
             "keeps longer days manageable.")

# How far from the goal's trailhead a training hike may be (straight line).
NEAR_KM = 250
FAR_KM = 500


def km_apart(a: TrailFacts, b: TrailFacts) -> float | None:
    if None in (a.latitude, a.longitude, b.latitude, b.longitude):
        return None
    lat1, lon1, lat2, lon2 = map(math.radians, (a.latitude, a.longitude, b.latitude, b.longitude))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(h))

KINDS = ("build", "recovery", "easy", "back_to_back", "overnight", "goal")


@dataclass(frozen=True)
class PlanStep:
    week_index: int
    planned_date: date
    trail: TrailFacts
    kind: str
    target_km: float | None = None
    target_gain_m: float | None = None
    notes: str | None = None


@dataclass(frozen=True)
class EasierGoal:
    trail: TrailFacts
    reason: str


@dataclass
class GoalPlan:
    goal: TrailFacts
    target_date: date
    steps: list[PlanStep]
    feasible: bool
    weeks_needed: int
    earliest_date: date
    start_km: float
    start_gain_m: float
    notes: list[str] = field(default_factory=list)
    easier_goal: EasierGoal | None = None


# ---- measures -------------------------------------------------------------

def _km(trail: TrailFacts) -> float:
    return trail.per_day_km or 0.0


def _gain(trail: TrailFacts) -> float | None:
    return trail.per_day_gain


@dataclass
class _Level:
    """The biggest per-day distance and gain so far."""

    km: float
    gain: float
    high: float | None

    def after(self, trail: TrailFacts) -> "_Level":
        gain = _gain(trail)
        high = trail.max_elevation_m
        return _Level(max(self.km, _km(trail)), max(self.gain, gain) if gain is not None else self.gain,
                      max(self.high or 0, high) if high else self.high)

    def reached(self, goal: TrailFacts) -> bool:
        """Close enough that the goal itself is within MAX_RAMP."""
        km_ok = _km(goal) <= self.km * (1 + MAX_RAMP) + 1e-9
        gain = _gain(goal)
        return km_ok and (gain is None or gain <= self.gain * (1 + MAX_RAMP) + 1e-9)


def within_ramp(trail: TrailFacts, level: _Level) -> bool:
    gain = _gain(trail)
    return _km(trail) <= level.km * (1 + MAX_RAMP) + 1e-9 and (
        gain is None or gain <= level.gain * (1 + MAX_RAMP) + 1e-9)


def start_level(profile: HikerProfile, done: Iterable[TrailFacts] = ()) -> _Level:
    exp = profile.experience
    level = _Level(exp.max_distance_km, exp.max_gain_m, exp.max_high_point_m)
    for trail in done:
        level = level.after(trail)
    return level


# ---- picking trails -------------------------------------------------------

def _season_fits(profile: HikerProfile, trail: TrailFacts, day: date) -> bool:
    request = GuideRequest(on_date=day)
    if not _season_ok(request, trail):
        return False
    if request.avalanche_filter_applies(trail) and trail.avalanche_exposure not in AVOID_KEEPS:
        return False
    return blocker(profile, trail, day) not in ("season", "avalanche", "closed")


def _pick(
    profile: HikerProfile,
    catalogue: list[TrailFacts],
    goal: TrailFacts,
    day: date,
    level: _Level,
    target_km: float,
    target_gain: float | None,
    target_high: float | None,
    used: dict,
    previous: TrailFacts | None,
    nights: tuple[int, int] = (0, 0),
    recovery: bool = False,
) -> TrailFacts | None:
    """The best trail for one step: within NEAR_KM of the goal (or in their home
    province) first, then within FAR_KM, then anywhere. A build step goes
    further afield only to step up, and never across the country for it."""
    def within(trail: TrailFacts, limit: float) -> bool:
        apart = km_apart(trail, goal)
        return apart is not None and apart <= limit

    pools = [[t for t in catalogue if within(t, NEAR_KM) or t.province_code == profile.home_province],
             [t for t in catalogue if within(t, FAR_KM) or t.province_code in {profile.home_province,
                                                                              goal.province_code}],
             catalogue]
    fallback = None
    for index, pool in enumerate(pools):
        if index == 2 and fallback is not None:
            break  # never across the country just to step up: hold the level nearby instead
        pick = _pick_from(profile, pool, goal, day, level, target_km, target_gain, target_high, used, previous,
                          nights, recovery)
        if pick is None:
            continue
        if recovery or nights != (0, 0) or _steps_up(pick, level):
            return pick
        fallback = fallback or pick
    return fallback


def _steps_up(trail: TrailFacts, level: "_Level") -> bool:
    gain = _gain(trail)
    return _km(trail) > level.km * 1.02 or (gain is not None and gain > level.gain * 1.02)


def _pick_from(profile, catalogue, goal, day, level, target_km, target_gain, target_high, used, previous,
               nights, recovery) -> TrailFacts | None:
    best, best_score = None, None
    for trail in catalogue:
        if trail.id == goal.id or trail.distance_km is None or trail.elevation_gain_m is None:
            continue  # a training step needs real numbers to ramp on
        if not nights[0] <= trail.nights <= nights[1]:
            continue
        if used.get(trail.id, 0) >= MAX_REPEATS or not within_ramp(trail, level):
            continue
        if recovery and (_km(trail) > level.km or (_gain(trail) or 0) > level.gain):
            continue  # a recovery week never steps up
        if not _season_fits(profile, trail, day):
            continue
        km_gap = abs(_km(trail) / target_km - 1) if target_km else 0
        gain = _gain(trail)
        gain_gap = abs(gain / target_gain - 1) if gain is not None and target_gain else 0.3
        score = km_gap + gain_gap
        if target_high and trail.max_elevation_m:
            score += 0.5 * abs(trail.max_elevation_m - target_high) / max(target_high, 1)
        if previous is not None and trail.park_name and trail.park_name == previous.park_name:
            score += 0.3
        score += 0.4 * used.get(trail.id, 0)
        # Stepping up (a bigger day in distance or climb) is the point of a build week.
        if not recovery and (_km(trail) > level.km * 1.02 or (gain is not None and gain > level.gain * 1.02)):
            score -= 1.0
        if trail.id in profile.hiked_trail_ids:
            score += 0.1  # familiar is fine, new is a little better
        if best_score is None or score < best_score:
            best, best_score = trail, score
    return best


def saturdays(first: date, count: int) -> list[date]:
    return [first + timedelta(weeks=i) for i in range(count)]


def first_saturday(today: date) -> date:
    """The first Saturday after today (a plan never starts the same day)."""
    sat = this_weekend(today)
    return sat if sat > today else sat + timedelta(weeks=1)


# ---- building -------------------------------------------------------------

def _build(
    profile: HikerProfile,
    goal: TrailFacts,
    catalogue: list[TrailFacts],
    start: date,
    level: _Level,
    hikes_per_week: int,
    week_offset: int = 0,
    max_weeks: int = MAX_WEEKS,
    until: date | None = None,
) -> tuple[list[PlanStep], _Level, bool]:
    """Weekly steps from `start` until the goal is within reach. Returns the
    steps, the level reached, and whether the goal came within reach."""
    steps: list[PlanStep] = []
    used: dict = {}
    previous: TrailFacts | None = None
    goal_km, goal_gain = _km(goal), _gain(goal)
    start_high = level.high or 0
    goal_high = goal.max_elevation_m if goal.max_elevation_m and goal.max_elevation_m - start_high > HIGH_POINT_STEP \
        else None
    week = 0
    while not level.reached(goal) and week < max_weeks:
        day = start + timedelta(weeks=week)
        index = week_offset + week + 1
        recovery = index % RECOVERY_EVERY == 0
        target_km = min(goal_km, level.km * (1 + RAMP))
        target_gain = min(goal_gain, level.gain * (1 + RAMP)) if goal_gain is not None else None
        if recovery:
            target_km *= RECOVERY_SHARE
            target_gain = target_gain * RECOVERY_SHARE if target_gain is not None else None
        target_high = None
        if goal_high:
            share = min(1.0, (week + 1) / max(1, week + 3))
            target_high = start_high + (goal_high - start_high) * share
        trail = _pick(profile, catalogue, goal, day, level, target_km, target_gain, target_high, used, previous,
                      recovery=recovery)
        note = None
        if trail is None:
            trail = previous
            note = "No other trail fits this step, so it repeats last week's." if previous else None
        if trail is None:
            break
        used[trail.id] = used.get(trail.id, 0) + 1
        if note is None and not recovery and (level.after(trail).km, level.after(trail).gain) == (level.km, level.gain):
            note = "Few trails suit this week's season, so this one holds your level."
        steps.append(PlanStep(index, day, trail, "recovery" if recovery else "build",
                              round(target_km, 1), round(target_gain) if target_gain else None, note))
        for extra in range(1, hikes_per_week):
            # Midweek after the weekend hike: Tuesday, then Thursday.
            easy_day = day + timedelta(days=1 + 2 * extra)
            if until is not None and easy_day >= until:
                continue
            easy = _pick(profile, catalogue, goal, easy_day, level,
                         target_km * RECOVERY_SHARE, target_gain * RECOVERY_SHARE if target_gain else None,
                         None, used, trail)
            if easy is not None:
                used[easy.id] = used.get(easy.id, 0) + 1
                steps.append(PlanStep(index, easy_day, easy, "easy",
                                      round(target_km * RECOVERY_SHARE, 1), None, "An easier midweek hike."))
        level = level.after(trail)
        previous = trail
        week += 1
    return steps, level, level.reached(goal)


def _multi_day_steps(profile, goal, catalogue, level, weeks: list[date], used: dict) -> list[PlanStep]:
    """Back-to-back weekend, then an overnight, in the last two weeks before a multi-day goal."""
    out: list[PlanStep] = []
    if len(weeks) < 1:
        return out
    if profile.experience.overnight_count == 0 and len(weeks) >= 1:
        day = weeks[-1]
        trip = _pick(profile, catalogue, goal, day, level, _km(goal), _gain(goal), None, used, None,
                     nights=(1, max(1, goal.nights - 1) if goal.nights > 1 else 1))
        if trip is not None:
            out.append(PlanStep(-1, day, trip, "overnight", None, None, PACK_NOTE))
    if len(weeks) >= 2:
        day = weeks[-2] if out else weeks[-1]
        for offset in (0, 1):
            pick = _pick(profile, catalogue, goal, day + timedelta(days=offset), level, _km(goal) * RECOVERY_SHARE,
                         (_gain(goal) or 0) * RECOVERY_SHARE or None, None, used, None)
            if pick is not None:
                used[pick.id] = used.get(pick.id, 0) + 1
                out.append(PlanStep(-1, day + timedelta(days=offset), pick, "back_to_back", None, None,
                                    "Back-to-back days: the second day on tired legs is the point."))
    return sorted(out, key=lambda s: s.planned_date)


def _easier_goal(profile, goal, catalogue, reach: _Level, target_date: date) -> EasierGoal | None:
    """The biggest trail near the goal within one safe step of where the plan gets to by the date."""
    candidates = [
        t for t in catalogue
        if t.id != goal.id and t.distance_km is not None and t.nights <= goal.nights
        and within_ramp(t, reach) and _season_fits(profile, t, target_date)
        and t.id not in profile.hiked_trail_ids
    ]
    if not candidates:
        return None
    same_area = ([t for t in candidates if (km_apart(t, goal) or 1e9) <= NEAR_KM]
                 or [t for t in candidates if (km_apart(t, goal) or 1e9) <= FAR_KM] or candidates)
    best = max(same_area, key=lambda t: (_km(t) + (_gain(t) or 0) / 100, -(t.popularity_rank or 999)))
    return EasierGoal(best, f"Within reach by {target_date:%B} {target_date.day}, and good training for the big one.")


def _assign(steps: list[PlanStep], first: date) -> list[PlanStep]:
    """Renumber weeks from 1 after the multi-day steps are slotted in."""
    out = []
    for step in steps:
        week = (step.planned_date - first).days // 7 + 1
        out.append(replace(step, week_index=max(1, week)))
    return out


def build_goal_plan(
    profile: HikerProfile,
    goal: TrailFacts,
    target_date: date,
    catalogue: Iterable[TrailFacts],
    today: date,
    hikes_per_week: int = 1,
    done: Iterable[TrailFacts] = (),
) -> GoalPlan:
    catalogue = list(catalogue)
    done = list(done)
    hikes_per_week = max(1, min(3, hikes_per_week))
    first = first_saturday(today)
    level = start_level(profile, done)
    exp = profile.experience
    if goal.distance_km is None:
        # A ski network or area with no single length: nothing to ramp towards.
        return GoalPlan(goal=goal, target_date=target_date, steps=[], feasible=False, weeks_needed=0,
                        earliest_date=target_date, start_km=exp.max_distance_km, start_gain_m=exp.max_gain_m,
                        notes=[NO_DISTANCE_NOTE], easier_goal=None)
    multi_day = goal.nights >= 1
    extra_weeks = 2 if multi_day else 0

    available = max(0, -(-(target_date - first).days // 7))  # Saturdays from `first` before the goal
    last_sat = first + timedelta(weeks=available - 1) if available else first

    # Size the ramp with the dates it would really have: the weeks just before
    # the goal (seasons matter). Grow the window until the goal comes in reach.
    steps, level_after, feasible, build_weeks = [], level, False, 0
    if level.reached(goal):
        feasible = target_date > today and available >= extra_weeks
        # Already in reach: up to MAINTAIN_WEEKS hikes near their usual size keep them sharp.
        used: dict = {}
        weeks = min(MAINTAIN_WEEKS, max(0, available - extra_weeks))
        for i in range(weeks):
            day = last_sat - timedelta(weeks=extra_weeks + weeks - 1 - i)
            if day < first:
                continue
            pick = _pick(profile, catalogue, goal, day, level, level.km * RECOVERY_SHARE,
                         level.gain * RECOVERY_SHARE, None, used, steps[-1].trail if steps else None, recovery=True)
            if pick is not None:
                used[pick.id] = 1
                steps.append(PlanStep(i + 1, day, pick, "build", round(level.km * RECOVERY_SHARE, 1), None,
                                      "Keeps you in shape for the goal."))
    else:
        for weeks in range(1, MAX_WEEKS + 1):
            start = last_sat - timedelta(weeks=weeks - 1 + extra_weeks)
            if start < first:
                break
            trial, trial_level, reached = _build(profile, goal, catalogue, start, level, hikes_per_week,
                                                 max_weeks=weeks, until=target_date)
            if reached:
                steps, level_after, feasible, build_weeks = trial, trial_level, True, weeks
                break
    if not feasible:
        # How long it would take from the first Saturday, for the earliest date.
        probe, probe_level, reachable = _build(profile, goal, catalogue, first, level, 1)
        build_weeks = len({s.week_index for s in probe})
        # Best effort within the weeks there are: the ramp stays safe, it just doesn't get there.
        window = max(0, available - extra_weeks)
        start = max(first, last_sat - timedelta(weeks=max(window, 1) - 1 + extra_weeks))
        steps, level_after, _ = _build(profile, goal, catalogue, start, level, hikes_per_week,
                                       max_weeks=window, until=target_date)
    else:
        reachable = True
        start = min((s.planned_date for s in steps), default=last_sat - timedelta(weeks=extra_weeks - 1)
                    if extra_weeks else target_date)
    needed = build_weeks + extra_weeks
    earliest = first + timedelta(weeks=needed)
    notes: list[str] = []
    if multi_day:
        used: dict = {}
        for s in steps:
            used[s.trail.id] = used.get(s.trail.id, 0) + 1
        slots = [d for d in saturdays(last_sat - timedelta(weeks=extra_weeks - 1), extra_weeks)
                 if first <= d < target_date]
        steps += _multi_day_steps(profile, goal, catalogue, level_after, slots, used)
    blocked = goal_day_problem(profile, goal, target_date)
    if blocked:
        feasible = False
    # The goal day goes on the plan only when it's safe and open (a plan already
    # under way keeps its goal day, with the notes saying why it's at risk).
    if (feasible and not blocked) or done:
        steps.append(PlanStep(0, target_date, goal, "goal", round(_km(goal), 1), _gain(goal),
                              PACK_NOTE if multi_day else None))
    plan_start = min((s.planned_date for s in steps), default=target_date)
    steps = _assign(sorted(steps, key=lambda s: (s.planned_date, s.kind != "easy")), plan_start)

    easier = None
    if blocked:
        notes.append(blocked)
        reopen = next_open_day(profile, goal, target_date)
        if reopen:
            notes.append(f"The next open date for it is {reopen:%B} {reopen.day}, {reopen.year}.")
        easier = _easier_goal(profile, goal, catalogue, level_after, target_date)
    elif not feasible:
        if not reachable:
            notes.append("Trekly doesn't have enough trails between where you are and this goal to build a safe ramp.")
        else:
            notes.append(f"That's too soon for a safe ramp: it needs about {needed} weeks of build-up. "
                         f"The earliest realistic date is {earliest:%B} {earliest.day}.")
        easier = _easier_goal(profile, goal, catalogue, level_after, target_date)
    elif build_weeks == 0:
        notes.append("You've already done days this big, so this plan keeps you sharp until the goal.")
    if goal.elevation_gain_m is None:
        notes.append(UNMEASURED_GOAL_NOTE)
    return GoalPlan(goal=goal, target_date=target_date, steps=steps, feasible=feasible, weeks_needed=needed,
                    earliest_date=earliest, start_km=exp.max_distance_km, start_gain_m=exp.max_gain_m,
                    notes=notes, easier_goal=easier)


NO_DISTANCE_NOTE = ("Trekly doesn't have one distance for this trail (it's a network of routes), so it can't build a "
                    "safe ramp to it. Pick a single route as your goal instead.")
UNMEASURED_GOAL_NOTE = "Its climb isn't measured yet, so this plan builds up on distance only."


def goal_day_problem(profile: HikerProfile, goal: TrailFacts, day: date) -> str | None:
    """Why the goal itself can't happen that day (closed, off season, serious avalanche terrain), or None."""
    from app.guide.rules import closed, day_label

    shut = closed(goal, day)
    if shut:
        return f"{goal.name} is closed on {day_label(day)}: {shut.reason}"
    why = blocker(profile, goal, day)
    if why == "season":
        return f"{goal.name} isn't an official winter route, so {day_label(day)} is out of season for it."
    if why == "avalanche":
        return (f"{goal.name} crosses serious avalanche terrain at that time of year, so Trekly won't plan it for "
                f"{day_label(day)}.")
    return None


def next_open_day(profile: HikerProfile, goal: TrailFacts, after: date, weeks: int = 52) -> date | None:
    for week in range(1, weeks + 1):
        day = after + timedelta(weeks=week)
        if goal_day_problem(profile, goal, day) is None:
            return day
    return None


def replan(
    profile: HikerProfile,
    goal: TrailFacts,
    target_date: date,
    catalogue: Iterable[TrailFacts],
    today: date,
    done: Iterable[TrailFacts],
    hikes_per_week: int = 1,
) -> GoalPlan:
    """The upcoming steps again, from their biggest day now (done steps included)."""
    return build_goal_plan(profile, goal, target_date, catalogue, today, hikes_per_week, done=done)


def ramp_ok(steps: list[PlanStep], profile: HikerProfile) -> bool:
    """The rule the evals check: no step more than MAX_RAMP above the biggest day before it."""
    level = start_level(profile)
    for step in sorted(steps, key=lambda s: s.planned_date):
        if not within_ramp(step.trail, level):
            return False
        level = level.after(step.trail)
    return True


def weeks_between(a: date, b: date) -> int:
    return max(0, math.ceil((b - a).days / 7))
