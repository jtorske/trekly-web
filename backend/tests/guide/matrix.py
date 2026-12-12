"""Trekly Guide audit matrix: every planner path through the real engine.

Each combination is one planner run (date x user x place x length x
difficulty x dog x activity x avalanche answer) against the committed
catalogue, plus readiness, trip plans and goal plans per trail. check_*
functions return failure codes; the oracle data here (road closures) is
kept apart from the engine on purpose, so the audit can catch the engine
missing it.

Used by scripts/guide_audit.py (the report) and, after the fixes, by the
CI job. Deterministic: fixed "today", no network, no AI.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, replace
from datetime import date, timedelta
from itertools import product

from app.guide.estimate import AVALANCHE_CANADA_URL, TrailFacts, is_shoulder, is_winter, this_weekend
from app.guide.place import CITIES, Point, km_to, province_name
from app.guide.profile import HikeRecord, HikerProfile, StatedPreferences, build_profile
from app.guide.readiness import readiness
from app.guide.recommend import UNMEASURED_CLIMB, GuideRequest, recommend
from app.guide.rules import CEILING

TODAY = date(2026, 12, 12)  # a Saturday: "this weekend" is today

DATES = {
    "today": TODAY,
    "winter": date(2027, 1, 16),
    "beyond_forecast": date(2026, 12, 30),
    "apr": date(2027, 4, 17),
    "summer": date(2027, 7, 17),
    "six_months": date(2027, 6, 19),
    "oct": date(2027, 10, 16),
    "nov": date(2027, 11, 13),
}
PAST_DATE = date(2026, 12, 1)

CITY = {name: Point(lat, lon) for name, lat, lon in CITIES}
SEATTLE = Point(47.6, -122.3)
LOCATIONS = {
    # name: (point, home province)
    "Calgary": (CITY["Calgary"], "AB"),
    "Vancouver": (CITY["Vancouver"], "BC"),
    "Toronto": (CITY["Toronto"], "ON"),
    "Halifax": (CITY["Halifax"], "NS"),
    "St. John's": (CITY["St. John's"], "NL"),
    "Whitehorse": (CITY["Whitehorse"], "YT"),
    "outside Canada": (SEATTLE, "outside"),
}

# ---- oracle: seasonal road and area closures --------------------------------
# (trail name, closed(day) -> reason or None). Official sources, checked 2026-12-12:
# Alberta Parks annual road closures; Parks Canada Banff/Yoho/Jasper road and closure pages.


def _between(day: date, start: tuple[int, int], end: tuple[int, int]) -> bool:
    """Inclusive month/day window that may wrap the new year."""
    md = (day.month, day.day)
    return start <= md <= end if start <= end else (md >= start or md <= end)


CLOSURES = {
    "Ptarmigan Cirque": lambda d: "Highwood Pass (Hwy 40) closed Dec 1-Jun 14"
    if _between(d, (12, 1), (6, 14)) else None,
    **{name: (lambda d: "Moraine Lake Road: shuttle only Jun 1-Oct 12, closed to vehicles otherwise"
              if not _between(d, (6, 1), (10, 12)) else None)
       for name in ("Sentinel Pass via Larch Valley", "Consolation Lakes", "Eiffel Lake")},
    "Iceline Trail": lambda d: "Yoho Valley Road closed mid-Oct to mid-Jun"
    if _between(d, (10, 15), (6, 14)) else None,
    "Path of the Glacier and Cavell Meadows": lambda d: "Cavell Road closed for the 2026 season; caribou closure Nov 1-May 15"
    if d.year <= 2026 or _between(d, (11, 1), (5, 15)) else None,
    "Tonquin Valley": lambda d: "Tonquin caribou closure Nov 1-May 15 (Astoria and Portal Creek)"
    if _between(d, (11, 1), (5, 15)) else None,
    "Maligne Canyon": lambda d: "Closed for the 2026 season (wildfire recovery)" if d.year <= 2026 else None,
}


def closure(trail: TrailFacts, day: date) -> str | None:
    check = CLOSURES.get(trail.name)
    return check(day) if check else None


# ---- users ------------------------------------------------------------------

BEGINNER_HIKES = ("tunnel-mountain", "johnston-canyon-to-the-ink-pots", "lake-agnes-tea-house")
INTERMEDIATE_HIKES = ("ha-ling-peak", "prairie-mountain", "sulphur-skyline", "rawson-lake")
EXPERT_HIKES = ("iceline-trail", "wilcox-pass", "mount-yamnuska", "skyline-trail", "burstall-pass",
                "sentinel-pass-via-larch-valley", "rockwall-trail")
USERS = ("signed_out", "no_hikes", "beginner", "intermediate", "expert", "personalization_off")


def make_user(kind: str, by_slug: dict, home: str | None) -> HikerProfile:
    def hikes(slugs):
        return [HikeRecord(by_slug[s], date(2026, 7, 1 + i), None) for i, s in enumerate(slugs) if s in by_slug]

    if kind == "signed_out":  # the guest planner asks; "I'm just starting" is the strictest answer
        return build_profile([], StatedPreferences(experience_level="new"))
    if kind == "no_hikes":
        return build_profile([], StatedPreferences(), home_province=home)
    if kind == "beginner":
        return build_profile(hikes(BEGINNER_HIKES), StatedPreferences(experience_level="new"), home_province=home)
    if kind == "intermediate":
        return build_profile(hikes(INTERMEDIATE_HIKES), StatedPreferences(experience_level="few_seasons"),
                             home_province=home)
    if kind == "expert":
        return build_profile(hikes(EXPERT_HIKES), StatedPreferences(experience_level="seasoned",
                                                                    hiking_style="both"), home_province=home)
    if kind == "personalization_off":  # history ignored: level only
        return build_profile([], StatedPreferences(experience_level="few_seasons"), home_province=home)
    raise ValueError(kind)


# ---- combinations -----------------------------------------------------------

@dataclass(frozen=True)
class Combo:
    date_key: str
    user: str
    location: str
    where: str  # near | province | anywhere   ("province" is also "near me denied": home province)
    length: str | None
    difficulty: str
    dog: bool
    activity: str
    avalanche: str | None  # avoid | allow | None (summer: not asked)

    @property
    def day(self) -> date:
        return DATES[self.date_key]

    def label(self) -> str:
        return (f"{self.date_key} {self.day} | {self.user} | {self.location}/{self.where} | "
                f"{self.length or 'any'} | {self.difficulty} | dog={'yes' if self.dog else 'no'} | "
                f"{self.activity} | avalanche={self.avalanche or '-'}")


def place_variants() -> list[tuple[str, str]]:
    out = []
    for name in LOCATIONS:
        if name == "outside Canada":
            out += [(name, "near"), (name, "anywhere")]  # denied: no home province, so "Anywhere"
        else:
            out += [(name, "near"), (name, "province")]
    return out


def combos() -> list[Combo]:
    out = []
    for date_key, day in DATES.items():
        winter, snowy = is_winter(day), is_winter(day) or is_shoulder(day)
        lengths = ["short", "half_day", "full_day", None] + ([] if winter else ["overnight"])
        activities = ["winter_hike", "snowshoe", "xc_ski"] if winter else ["hike"]
        avalanches = ["avoid", "allow"] if snowy else [None]
        for user, (location, where), length, difficulty, dog, activity, avalanche in product(
                USERS, place_variants(), lengths, ("easier", "similar", "push"), (False, True), activities,
                avalanches):
            out.append(Combo(date_key, user, location, where, length, difficulty, dog, activity, avalanche))
    return out


# ---- running one ------------------------------------------------------------

@dataclass
class Run:
    combo: Combo
    results: list  # Recommendation
    notes: list[str]
    profile: HikerProfile
    request: GuideRequest
    alternatives: list = ()


def run_combo(combo: Combo, facts: list[TrailFacts], profiles: dict) -> Run:
    """The planner's request, sent the way /api/guide/recommend handles it."""
    from app.guide.tools import ToolContext, planner_search

    point, home = LOCATIONS[combo.location]
    profile = profiles[(combo.user, combo.location)]
    snowy = is_winter(combo.day) or is_shoulder(combo.day)
    request = GuideRequest(
        on_date=combo.day, difficulty=combo.difficulty, length=combo.length,
        province=home if combo.where == "province" else None, dog=combo.dog, activity=combo.activity,
        avoid_avalanche=(combo.avalanche != "allow") if snowy else None, limit=3,
    )
    ctx = ToolContext(profile=profile, facts=facts, rows={}, today=TODAY,
                      near=point if combo.where == "near" else None)
    results, found = planner_search(ctx, request)
    return Run(combo, results, found["said"] + found["notes"], profile, request, found["alternatives"])


# ---- checks -----------------------------------------------------------------

BAD_TEXT = re.compile(r"\b(none|null|undefined|nan)\b|(?<![\d.])0 km\b|\s{2,}|\.\.(?!\.)|\(\s*\)", re.IGNORECASE)


def text_problems(text: str) -> bool:
    return not text or bool(BAD_TEXT.search(text)) or text != text.strip()


def check_run(run: Run, catalogue_ids: set) -> list[tuple[str, str]]:
    """[(failure code, detail)] for one planner run."""
    c, req, profile = run.combo, run.request, run.profile
    fails: list[tuple[str, str]] = []
    trails = [r.trail for r in run.results]
    if not trails:
        if not run.notes:
            fails.append(("empty_unexplained", "no trails and no explanation"))
        if len(run.alternatives) < 2:
            fails.append(("empty_no_alternatives", f"{len(run.alternatives)} one-tap alternatives"))
    elif len(trails) < 3 and not run.notes:
        fails.append(("under3_unexplained", f"{len(trails)} trails, no explanation"))
    if len({t.id for t in trails}) != len(trails):
        fails.append(("duplicate", "same trail twice"))
    exp = profile.experience
    for r in run.results:
        t = r.trail
        if t.id not in catalogue_ids:
            fails.append(("unknown_trail", t.name))
        if req.winter and req.wanted_activity not in t.winter_activities:
            fails.append(("season", f"{t.name}: not an official {req.wanted_activity} route in winter"))
        if not req.winter and "winter_only" in t.tags:
            fails.append(("season", f"{t.name}: winter-only route on a {c.day:%B} date"))
        if c.dog and t.dog_policy == "not_allowed":
            fails.append(("dog_banned", t.name))
        if c.dog and t.dog_policy == "unknown" and not (r.dog_note or "").startswith("Check"):
            fails.append(("dog_unknown_labelled", t.name))
        if req.snow_season:
            if req.avalanche_filter_applies(t) and t.avalanche_exposure not in ("none", "simple"):
                fails.append(("avalanche_unknown_or_serious", f"{t.name}: {t.avalanche_exposure}"))
            if req.winter and t.avalanche_exposure in ("challenging", "complex"):
                fails.append(("avalanche_serious", f"{t.name}: {t.avalanche_exposure}"))
        if req.winter and not any(AVALANCHE_CANADA_URL in reason for reason in r.reasons):
            fails.append(("avalanche_link_missing", t.name))
        km, gain = t.per_day_km, t.per_day_gain
        if (km is not None and km > exp.max_distance_km * CEILING) or (
                gain is not None and gain > exp.max_gain_m * CEILING):
            fails.append(("over_130", f"{t.name}: {km} km/{gain} m vs max {exp.max_distance_km} km/{exp.max_gain_m} m"))
        if readiness(profile, t, c.day).verdict == "not_yet":
            fails.append(("not_yet_suggested", t.name))
        partial_winter = req.winter and not t.winter_measures_known()
        if t.distance_km is None or t.distance_km <= 0:
            fails.append(("missing_distance", t.name))
        if t.elevation_gain_m is None and not partial_winter and UNMEASURED_CLIMB not in r.reasons:
            fails.append(("missing_gain", t.name))
        if r.est_hours is None and not partial_winter:
            fails.append(("missing_time", t.name))
        if r.est_hours is not None and (math.isnan(r.est_hours) or r.est_hours <= 0):
            fails.append(("bad_time", f"{t.name}: {r.est_hours}"))
        if not r.reasons:
            fails.append(("no_reasons", t.name))
        for reason in r.reasons:
            if text_problems(reason):
                fails.append(("broken_text", f"{t.name}: {reason!r}"))
        shut = closure(t, c.day)
        if shut:
            fails.append(("road_closure", f"{t.name}: {shut}"))
        widened = any("elsewhere" in n or "farther" in n or "km" in n for n in run.notes)
        if c.where == "province" and t.province_code != req.province and not widened:
            fails.append(("far_from_region", f"{t.name} ({t.province_code}) for {province_name(req.province)}"))
        if c.where == "near":
            point = LOCATIONS[c.location][0]
            km_away = km_to(point, t)
            if km_away is not None and km_away > 150 and not widened:
                fails.append(("far_unexplained", f"{t.name}: {km_away:.0f} km away, no note"))
    for note in run.notes:
        if text_problems(note):
            fails.append(("broken_text", f"note: {note!r}"))
    return fails


def check_readiness(profile: HikerProfile, trail: TrailFacts, day: date, catalogue) -> list[tuple[str, str]]:
    from app.guide.rules import above_ceiling, blocker, is_gentle

    answer = readiness(profile, trail, day, catalogue)
    fails = []
    if answer.verdict == "ready" and blocker(profile, trail, day):
        fails.append(("ready_but_rules_say_no", f"{trail.name}: {blocker(profile, trail, day)}"))
    elif (answer.verdict == "ready" and is_gentle(profile) and above_ceiling(profile, trail)
          and not (is_winter(day) and trail.winter_route_ends)):
        # The planner hides it (over 130% of their stated max) while "Am I ready?" says Ready.
        fails.append(("ready_but_planner_hides_it", trail.name))
    if is_winter(day) and trail.avalanche_exposure in ("challenging", "complex") and answer.verdict != "not_yet":
        fails.append(("ready_in_serious_avalanche", f"{trail.name}: {answer.verdict}"))
    needs_link = is_winter(day) or (is_shoulder(day) and trail.climate_zone == "alpine")
    if needs_link and trail.avalanche_exposure != "none" and not answer.avalanche_link:
        fails.append(("readiness_avalanche_link_missing", trail.name))
    if is_winter(day) and not trail.winter_activities and answer.verdict == "ready":
        fails.append(("ready_off_season", f"{trail.name}: no winter route, verdict Ready"))
    if closure(trail, day) and answer.verdict != "not_yet":
        fails.append(("readiness_ignores_closure", f"{trail.name}: {answer.verdict} ({closure(trail, day)})"))
    for reason in answer.reasons:
        if text_problems(reason.text):
            fails.append(("broken_text", f"{trail.name}: {reason.text!r}"))
    if answer.est_hours is not None and (math.isnan(answer.est_hours) or answer.est_hours <= 0):
        fails.append(("bad_time", trail.name))
    return fails


def check_trip(profile: HikerProfile, trail: TrailFacts, day: date, route_entry) -> list[tuple[str, str]]:
    from app.guide.trip import build_trip_plan

    plan = build_trip_plan(profile, trail, day, route_entry=route_entry)
    fails = []
    if plan.sunrise is None or plan.sunset is None:
        fails.append(("trip_no_daylight", trail.name))
    if trail.distance_km is not None and plan.moving_hours is None and not (is_winter(day) and trail.winter_route_ends):
        fails.append(("trip_no_time", trail.name))
    if plan.trailhead is None:
        fails.append(("trip_no_trailhead", trail.name))
    for text in [*plan.notes, *plan.conditions, *plan.permits, plan.daylight_warning or "x"]:
        if text_problems(text):
            fails.append(("broken_text", f"{trail.name}: {text!r}"))
    if closure(trail, day) and not any("clos" in n.lower() for n in plan.notes + plan.conditions):
        fails.append(("trip_ignores_closure", f"{trail.name}: {closure(trail, day)}"))
    return fails


def check_goal(profile: HikerProfile, goal: TrailFacts, target: date, catalogue) -> list[tuple[str, str]]:
    from app.guide.progression import build_goal_plan, ramp_ok

    plan = build_goal_plan(profile, goal, target, catalogue, TODAY)
    fails = []
    if not plan.steps and not plan.easier_goal and not plan.notes:
        fails.append(("goal_empty_unexplained", goal.name))
    goal_steps = [s for s in plan.steps if s.kind == "goal"]
    if plan.steps and not plan.feasible and goal_steps:
        fails.append(("goal_infeasible_still_scheduled", f"{goal.name}: {plan.notes[0] if plan.notes else ''}"))
    elif plan.steps and not ramp_ok(plan.steps, profile):
        fails.append(("goal_ramp", goal.name))
    if is_winter(target) and not goal.winter_activities and goal_steps:
        fails.append(("goal_off_season", f"{goal.name}: goal day {target} but no winter route"))
    for step in plan.steps:
        t = step.trail
        if is_winter(step.planned_date) and step.trail.id != goal.id and not t.winter_activities:
            fails.append(("goal_season", f"{goal.name}: step {t.name} on {step.planned_date} has no winter route"))
        shut = closure(t, step.planned_date)
        if shut:
            fails.append(("goal_road_closure", f"{goal.name}: step {t.name} on {step.planned_date}: {shut}"))
        if t.distance_km is None:
            fails.append(("goal_missing_distance", f"{goal.name}: step {t.name}"))
        elif t.elevation_gain_m is None and not (step.kind == "goal" and any("climb" in n for n in plan.notes)):
            fails.append(("goal_missing_gain", f"{goal.name}: step {t.name}"))
    if closure(goal, target) and goal_steps:
        fails.append(("goal_target_closed", f"{goal.name} on {target}: {closure(goal, target)}"))
    return fails


def next_saturday_after(day: date, weeks: int) -> date:
    return this_weekend(day) + timedelta(weeks=weeks)


__all__ = ["DATES", "PAST_DATE", "TODAY", "USERS", "LOCATIONS", "Combo", "combos", "run_combo", "check_run",
           "check_readiness", "check_trip", "check_goal", "make_user", "closure", "CLOSURES", "replace"]
