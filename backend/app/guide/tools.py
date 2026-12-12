"""The tools the chat model may call: thin wrappers over the Phase 1 engine.

The backend runs them, never the model. Every argument is validated with
Pydantic (extra keys refused); a bad call goes back to the model as an
error it can correct. Each tool returns:
- `data`: a compact JSON-able dict for the model (trail facts and the
  hiker's numbers only: no names, usernames, emails or ids);
- `cards`: what the chat panel shows (real Trekly trail and readiness cards);
- `trail_names`: every trail name in the result, so chat.py can check the
  reply names no trail the tools didn't return.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field, replace
from datetime import date
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from app.guide.estimate import (
    AVALANCHE_CANADA_URL,
    SCENERY,
    scenery_of,
    TrailFacts,
    format_hours,
    in_avalanche_season,
    is_winter,
    this_weekend,
)
from app.guide.intent import WISH_LABELS
from app.guide.place import CITIES, FAR_STEPS_KM, NEAR_STEPS_KM, Point, near_label, province_name, within
from app.guide.profile import HikerProfile
from app.guide.readiness import LABELS, readiness
from app.guide.recommend import AVALANCHE_LABELS, GuideRequest, dog_note, measured, recommend
from app.preferences import REGION_SLUGS
from app.provinces import PROVINCE_CODES

SEASONS = {12: "winter", 1: "winter", 2: "winter", 3: "spring", 4: "spring", 5: "spring",
           6: "summer", 7: "summer", 8: "summer", 9: "fall", 10: "fall", 11: "fall"}


class ToolError(ValueError):
    """A call the model can fix: bad arguments, an unknown trail."""


@dataclass
class ToolContext:
    profile: HikerProfile
    # Live trails as the Guide sees them, and their database rows (for cards).
    facts: list[TrailFacts]
    rows: dict
    today: date
    db: Any = None
    # Trails already shown in this conversation ("show me more").
    shown_ids: set = field(default_factory=set)
    # The browser's location, rounded (place.round_point). Used for this
    # request only; never in anything the model sees.
    near: Point | None = None
    # They tapped "Use my location" and the browser said no.
    location_denied: bool = False


@dataclass
class ToolOutput:
    data: dict
    cards: list[dict] = field(default_factory=list)
    trail_names: set[str] = field(default_factory=set)
    # For code only (never sent to the model): the one-line assumption shown
    # under the reply, a reply chat.py uses as is, and what the search used
    # (for quick replies).
    assumed: str | None = None
    lead: str | None = None
    meta: dict = field(default_factory=dict)


# ---- arguments ------------------------------------------------------------

class _Args(BaseModel):
    model_config = ConfigDict(extra="forbid")


DateArg = Field(default=None, max_length=12, description="YYYY-MM-DD, or 'this_weekend'. Omit for this weekend.")


class SearchTrailsArgs(_Args):
    date: str | None = DateArg
    difficulty: Literal["easier", "similar", "push"] | None = None
    length: Literal["short", "half_day", "full_day", "overnight"] | None = None
    province: str | None = Field(default=None, description="Two-letter code, e.g. AB, BC, ON.")
    regions: list[str] = Field(default_factory=list, max_length=5, description="Park slugs, e.g. banff, jasper.")
    dog: bool = False
    activity: Literal["hike", "winter_hike", "snowshoe", "xc_ski"] = "hike"
    avoid_avalanche: bool | None = None
    include_hiked: bool = False
    more: bool = Field(default=False, description="True for 'show me more': skips trails already shown.")
    near_me: bool = Field(default=False, description="They said near me / nearby / close to home.")
    near_city: str | None = Field(default=None, max_length=40,
                                  description="A Canadian city they named, e.g. Calgary, Canmore, Vancouver.")
    wishes: list[Literal[tuple(WISH_LABELS)]] = Field(
        default_factory=list, max_length=3,
        description="Vague wishes as labels: 'with a view' -> summits, lakes, waterfalls, 'quiet' -> quiet.")

    @field_validator("near_city")
    @classmethod
    def _city(cls, value):
        if value is None:
            return value
        for name, _, _ in CITIES:
            if value.strip().lower() in (name.lower(), name.lower().replace("é", "e")):
                return name
        raise ValueError("unknown city; use province or regions instead")

    @field_validator("province")
    @classmethod
    def _province(cls, value):
        if value is not None and value.upper() not in PROVINCE_CODES:
            raise ValueError("unknown province code")
        return value.upper() if value else value

    @field_validator("regions")
    @classmethod
    def _regions(cls, values):
        unknown = [v for v in values if v not in REGION_SLUGS]
        if unknown:
            raise ValueError(f"unknown regions {unknown}; use: {', '.join(REGION_SLUGS)}")
        return values


class TrailArgs(_Args):
    trail: str = Field(min_length=2, max_length=80, description="The trail's slug or exact name from a tool result.")


class TrailDateArgs(TrailArgs):
    date: str | None = DateArg


class NoArgs(_Args):
    pass


# ---- helpers --------------------------------------------------------------

def resolve_date(value: str | None, today: date) -> date:
    if value in (None, "", "this_weekend"):
        return this_weekend(today)
    try:
        day = date.fromisoformat(value)
    except ValueError:
        raise ToolError("date must be YYYY-MM-DD or this_weekend") from None
    if day < today or (day - today).days > 366:
        raise ToolError("date must be between today and a year from now")
    return day


def resolve_trail(ctx: ToolContext, query: str) -> TrailFacts:
    q = query.strip().lower()
    for trail in ctx.facts:
        if trail.slug == q or trail.name.lower() == q:
            return trail
    matches = [t for t in ctx.facts if q in t.name.lower()]
    if len(matches) == 1:
        return matches[0]
    if matches:
        raise ToolError("several trails match: " + "; ".join(f"{t.name} ({t.slug})" for t in matches[:5]))
    raise ToolError("no Trekly trail matches; use search_trails to find one")


def _trail_summary(trail: TrailFacts) -> dict:
    return {
        "slug": trail.slug,
        "name": trail.name,
        "province": trail.province_code,
        "park": trail.park_name,
        "terrain": trail.terrain,
        "distance_km": trail.distance_km,
        "gain_m": trail.elevation_gain_m,
        "high_point_m": trail.max_elevation_m,
        "nights": trail.nights,
    }


def _trail_card(ctx: ToolContext, trail: TrailFacts, extra: dict) -> dict:
    from app.schemas.trail import TrailListItemOut

    row = ctx.rows.get(trail.id)
    return {"type": "trail", "trail": TrailListItemOut.model_validate(row).model_dump(mode="json") if row else None,
            **extra}


# ---- tools ----------------------------------------------------------------

QUIET_RANK = 40  # "quiet": outside the catalogue's 40 most popular trails
LENGTH_WORDS = {"short": "a short hike", "half_day": "a half-day hike", "full_day": "a full-day hike",
                "overnight": "an overnight trip"}
ACTIVITY_WORDS = {"winter_hike": "a winter hike", "snowshoe": "a snowshoe outing", "xc_ski": "a ski outing"}


@dataclass(frozen=True)
class PlaceStep:
    trails: list
    province: str | None
    regions: tuple[str, ...]
    label: str  # what the hiker sees: "within 150 km of Calgary", "in Alberta"


@dataclass(frozen=True)
class Place:
    steps: list[PlaceStep]
    # For the model: never the hiker's location.
    model_label: str
    source: str  # asked | city | location | home | anywhere | none
    # Sentence when the place came from their profile ("Using Alberta from your profile.").
    from_profile: str | None = None
    # How the assumption line names it ("near Calgary"); default: the first step's label.
    display: str | None = None


def resolve_place(ctx: ToolContext, *, province: str | None, regions: list[str] | tuple, near_me: bool,
                  near_city: str | None) -> Place | None:
    """Where to search, widest last. None: "near me" and nothing to go on (ask once)."""
    facts = ctx.facts
    if regions or province:
        from app.preferences import REGIONS

        labels = [r.label for r in REGIONS if r.slug in regions] or [province_name(province) or province]
        label = "in " + " and ".join(labels)
        return Place([PlaceStep(facts, province, tuple(regions), label),
                      PlaceStep(facts, None, (), "from elsewhere in Canada")], label, "asked")
    if near_city:
        name, lat, lon = next(c for c in CITIES if c[0] == near_city)
        return Place(_near_steps(Point(lat, lon), facts, name), f"near {name}", "city", display=f"near {name}")
    if ctx.near is not None:
        where = near_label(ctx.near)
        return Place(_near_steps(ctx.near, facts, where[5:]), "near the hiker (location not shared)", "location",
                     display=where)
    home = ctx.profile.home_province if ctx.profile.home_province != "outside" else None
    if home and province_name(home):
        name = province_name(home)
        return Place([PlaceStep(facts, home, (), f"in {name}"), PlaceStep(facts, None, (), "from elsewhere in Canada")],
                     f"in {name} (their home province)", "home",
                     from_profile=f"Using {name} from your profile." if near_me else None)
    if near_me:
        return None
    return Place([PlaceStep(facts, None, (), "anywhere in Canada")], "anywhere in Canada", "anywhere")


def _near_steps(point: Point, facts: list, name: str) -> list[PlaceStep]:
    """Nearest first: 150, 300, 600 km, then farther out, then all of Canada."""
    steps = [PlaceStep(within(point, facts, km), None, (), f"within {km} km of {name}") for km in NEAR_STEPS_KM]
    steps += [PlaceStep(within(point, facts, km), None, (), f"within {km:,} km") for km in FAR_STEPS_KM]
    steps.append(PlaceStep(facts, None, (), "from farther away in Canada"))
    return steps


def _wish_filter(wishes: list[str]):
    scenery = [w for w in wishes if w in SCENERY]
    quiet = "quiet" in wishes

    def keep(trail: TrailFacts) -> bool:
        if scenery and not set(scenery) & scenery_of(trail):
            return False
        return not quiet or (trail.popularity_rank or 1000) > QUIET_RANK
    return keep


def _when_words(on_date: date, today: date) -> str:
    weekend = this_weekend(today)
    if on_date == weekend:
        return "this weekend"
    if (on_date - weekend).days == 7:
        return "next weekend"
    return f"on {on_date:%a}, {on_date:%b} {on_date.day}"


def _search_steps(ctx: ToolContext, request: GuideRequest, place: Place, keep) -> tuple[list, int, int]:
    """Results from the nearest place step out until request.limit fit.

    (results, the last step that added any, how many the first step found)
    """
    results, exclude = [], set(request.exclude_ids)
    used = first = 0
    for i, step in enumerate(place.steps):
        pool = [t for t in step.trails if keep(t) and t.id not in exclude]
        found = recommend(ctx.profile, replace(request, province=step.province, regions=step.regions,
                                               exclude_ids=frozenset(exclude), limit=request.limit - len(results)),
                          pool).results if pool else []
        if i == 0:
            first = len(found)
        results += found
        exclude |= {r.trail.id for r in found}
        if found:
            used = i
        if len(results) >= request.limit:
            break
    return results, used, first


def _widen_note(place: Place, first_count: int, used: int, total: int = 3) -> str | None:
    if used == 0:
        return None
    first, last = place.steps[0].label, place.steps[used].label
    if place.source in ("location", "city"):
        last = last.split(" of ")[0]
    if first_count:
        return f"Only {first_count} fit {first}, so I added more {last}."
    return f"Nothing fit {first}, so {'this is' if total == 1 else 'these are'} {last}."


# The relaxation ladder: after the place has widened all the way, length
# loosens one band at a time, then difficulty one step. Safety filters
# (season, dog bans, avalanche, closures, the 130% cap, readiness blockers)
# live in recommend() and never relax.
LENGTH_LOOSER = {"full_day": ("half_day", "short", None), "half_day": ("short", None), "short": (None,),
                 "overnight": (None,)}
LENGTH_NAMES = {"full_day": "full-day", "half_day": "half-day", "short": "short", "overnight": "overnight"}
DIFFICULTY_LOOSER = {"easier": "similar", "push": "similar"}
DIFFICULTY_NAMES = {"easier": "take it easy", "push": "push me", "similar": "like usual"}
ACTIVITY_NAMES = {"winter_hike": "winter hiking", "snowshoe": "snowshoeing", "xc_ski": "cross-country skiing"}


def ladder(request: GuideRequest) -> list[tuple[GuideRequest, tuple | None]]:
    levels: list[tuple[GuideRequest, tuple | None]] = [(request, None)]
    for looser in LENGTH_LOOSER.get(request.length, ()):
        levels.append((replace(request, length=looser), ("length", request.length, looser)))
    if request.difficulty in DIFFICULTY_LOOSER:
        loosest = levels[-1][0]
        levels.append((replace(loosest, difficulty=DIFFICULTY_LOOSER[request.difficulty]),
                       ("difficulty", request.difficulty, DIFFICULTY_LOOSER[request.difficulty])))
    return levels


def _relax_note(kind: str, old: str, added: list, had: int, limit: int = 3) -> str:
    """One note per relaxed setting. had: picks before it; a bigger pool than the 3 cards says "Few"."""
    if kind == "length":
        name = LENGTH_NAMES[old]
        if None in added:
            what = "day hikes" if old == "overnight" else "other lengths"
        else:
            what = " and ".join(LENGTH_NAMES[a] for a in added) + " ones"
        if not had:
            return f"No {name} trips fit, so I added {what}."
        if limit > 3:
            return f"Few {name} trips fit, so I added {what}."
        return f"Only {had} {name} {'trip' if had == 1 else 'trips'} fit, so I added {what}."
    lead = ("Few fit" if limit > 3 else f"Only {had} fit") if had else "Nothing fit"
    return f"{lead} \"{DIFFICULTY_NAMES[old]}\", so I added trails at your usual level."


def alternatives(request: GuideRequest) -> list[dict]:
    """One-tap ways out of an empty result: another date, another activity, the full list."""
    out = [{"action": "date", "label": "Pick another date"}]
    if request.dog:
        out.append({"action": "dog", "value": "no", "label": "Without the dog"})
    if request.winter:
        other = next(a for a in ("snowshoe", "winter_hike", "xc_ski") if a != request.wanted_activity)
        out.append({"action": "activity", "value": other, "label": f"Try {ACTIVITY_NAMES[other]}"})
        out.append({"action": "link", "href": "/trail-list?season=winter", "label": "See all winter trails"})
    else:
        out.append({"action": "link", "href": "/trail-list", "label": "See all trails"})
    return out[:3]


def _climb_ladder(ctx: ToolContext, request: GuideRequest, place: Place, keep) -> tuple[list, list[str]]:
    results, exclude = [], set(request.exclude_ids)
    widen = None
    # Per relaxed setting: (picks before it, what it added, the farthest place step used).
    relaxed: dict[str, dict] = {}
    for variant, change in ladder(request):
        found, used, first = _search_steps(
            ctx, replace(variant, exclude_ids=frozenset(exclude), limit=request.limit - len(results)), place, keep)
        if found:
            if change is None:
                widen = _widen_note(place, first, used, len(found))
            else:
                kind, old, new = change
                entry = relaxed.setdefault(kind, {"had": len(results), "old": old, "added": [], "used": 0})
                entry["added"].append(new)
                entry["used"] = max(entry["used"], used)
        results += found
        exclude |= {r.trail.id for r in found}
        if len(results) >= request.limit:
            break
    said = [widen] if widen else []
    for kind, entry in relaxed.items():
        note = _relax_note(kind, entry["old"], entry["added"], entry["had"], request.limit)
        if entry["used"]:
            label = place.steps[entry["used"]].label
            label = label.split(" of ")[0] if place.source in ("location", "city") else label
            if not any(label in s for s in said):
                note += f" Includes trails {label}."
        said.append(note)
    return results, said


def find_trails(ctx: ToolContext, request: GuideRequest, place: Place, wishes: list[str]) -> tuple[list, dict]:
    """The one search behind the planner, search_trails and plan_big_day.

    Widen the place (nearest first), then loosen length one band, then
    difficulty one step, saying what changed. An unmatched wish is dropped
    with a note. Never relaxed: everything in recommend()'s safety filters.
    Nothing at all: the engine's reason from the widest search, plus
    one-tap alternatives.
    """
    keep = _wish_filter(wishes)
    results, said = _climb_ladder(ctx, request, place, keep)
    labels = " and ".join(WISH_LABELS[w] for w in wishes)
    if wishes and not results:
        results, said = _climb_ladder(ctx, request, place, lambda t: True)
        if results:
            said.insert(0, f"No {labels} fit, so here are other picks.")
    elif wishes:
        scenery = [w for w in wishes if w in SCENERY]
        if scenery:
            said.append(f"{' and '.join(WISH_LABELS[w] for w in scenery).capitalize()} matched from trail descriptions.")
        if "quiet" in wishes:
            said.append("Quiet means less popular, as Trekly has no crowd counts.")
    # Trails with a measured climb first (stable: otherwise nearest and best first).
    results.sort(key=lambda r: not measured(r.trail, request))
    notes: list[str] = []
    alts: list[dict] = []
    if not results:
        # Why, from the widest search at the original answers: the safety filter that empties it.
        notes = recommend(ctx.profile, replace(request, province=None, regions=()),
                          [t for t in ctx.facts if keep(t)]).notes or ["No trails in the catalogue fit yet."]
        alts = alternatives(request)
    elif len(results) < min(request.limit, 3):
        said.append("That's everything that fits, even after widening the search.")
    return results, {"notes": notes, "said": said, "alternatives": alts}


def planner_search(ctx: ToolContext, request: GuideRequest) -> tuple[list, dict]:
    """The planner's search (POST /api/guide/recommend): its province or regions,
    else the rounded location, else all of Canada (the "Anywhere" answer)."""
    if request.province or request.regions or ctx.near is not None:
        place = resolve_place(ctx, province=request.province, regions=request.regions, near_me=False, near_city=None)
    else:
        place = Place([PlaceStep(ctx.facts, None, (), "anywhere in Canada")], "anywhere in Canada", "anywhere")
    return find_trails(ctx, request, place, [])


def _assumption(request: GuideRequest, place: Place, today: date, said: list[str]) -> str:
    what = (ACTIVITY_WORDS.get(request.wanted_activity) if request.winter else None) or \
        LENGTH_WORDS.get(request.length or "", "a day hike")
    where = "" if place.from_profile else " " + (place.display or place.steps[0].label)
    parts = [f"Assuming {what} {_when_words(request.on_date, today)}{where}."]
    if place.from_profile:
        parts.insert(0, place.from_profile)
    parts += said
    parts.append("Tap a chip to change.")
    return " ".join(parts)


def search_trails(ctx: ToolContext, args: SearchTrailsArgs) -> ToolOutput:
    on_date = resolve_date(args.date, ctx.today)
    request = GuideRequest(
        on_date=on_date, difficulty=args.difficulty or "similar", length=args.length, province=args.province,
        regions=tuple(args.regions), dog=args.dog, activity=args.activity, avoid_avalanche=args.avoid_avalanche,
        include_hiked=args.include_hiked, exclude_ids=frozenset(ctx.shown_ids) if args.more else frozenset(), limit=3,
    )
    place = resolve_place(ctx, province=args.province, regions=args.regions, near_me=args.near_me,
                          near_city=args.near_city)
    meta = {"length": args.length, "difficulty": request.difficulty, "dog": args.dog, "date": on_date,
            "more": args.more,
            "activity": request.wanted_activity, "winter": request.winter, "near": False}
    if place is None:
        return ToolOutput(
            data={"results": [], "needs_place": True,
                  "notes": ["Trekly doesn't know where they are. Ask once which region, or offer their location."]},
            meta={**meta, "needs_place": True})
    meta["near"] = place.source in ("location", "city")
    meta["place_source"] = place.source
    results, found = find_trails(ctx, request, place, list(args.wishes))
    trails, cards = [], []
    for r in results:
        est = format_hours(r.est_hours) if r.est_hours is not None else None
        trails.append({
            **_trail_summary(r.trail),
            "est_time_for_them": est,
            "reasons": list(r.reasons),
            "avalanche_terrain": AVALANCHE_LABELS[r.trail.avalanche_exposure] if request.snow_season else None,
            "dog_note": r.dog_note,
        })
        cards.append(_trail_card(ctx, r.trail, {
            "reasons": list(r.reasons), "est_label": est, "dog_note": r.dog_note, "dog_policy": r.trail.dog_policy,
        }))
        ctx.shown_ids.add(r.trail.id)
    meta["first"] = results[0].trail.name if results else None
    meta["alternatives"] = found["alternatives"]
    return ToolOutput(
        data={"date": on_date.isoformat(), "winter": request.winter, "place": place.model_label, "results": trails,
              "notes": found["notes"] + [s for s in found["said"] if "km" not in s],
              **({"avalanche_link": AVALANCHE_CANADA_URL} if request.snow_season else {})},
        cards=cards,
        trail_names={r.trail.name for r in results},
        assumed=_assumption(request, place, ctx.today, found["said"]) if results else None,
        meta=meta,
    )


class BigDayArgs(_Args):
    date: str | None = DateArg
    wishes: list[Literal[tuple(WISH_LABELS)]] = Field(default_factory=list, max_length=3)
    province: str | None = Field(default=None, description="Two-letter code, e.g. AB, BC, ON.")
    regions: list[str] = Field(default_factory=list, max_length=5, description="Park slugs, e.g. banff, jasper.")
    near_me: bool = False

    _province = field_validator("province")(SearchTrailsArgs._province.__func__)
    _regions = field_validator("regions")(SearchTrailsArgs._regions.__func__)


def _round_to(value: float, step: int) -> int:
    return int(round(value / step) * step)


def big_day_size(profile: HikerProfile) -> dict | None:
    """What a big day means for them, from their Journal: a bit past their biggest day."""
    if not profile.has_history:
        return None
    exp = profile.experience
    low = max(round(exp.max_distance_km * 1.05), round(exp.max_distance_km) + 1)
    high = max(round(exp.max_distance_km * 1.25), low + 1)
    gain = max(_round_to(exp.max_gain_m * 1.1, 50), 50)
    return {"biggest_km": exp.max_distance_km, "biggest_gain_m": round(exp.max_gain_m),
            "big_day_km": [low, high], "big_day_gain_m": gain}


def _km_words(value: float) -> str:
    return f"{value:.1f}".rstrip("0").rstrip(".") + " km"


def plan_big_day(ctx: ToolContext, args: BigDayArgs) -> ToolOutput:
    on_date = resolve_date(args.date, ctx.today)
    size = big_day_size(ctx.profile)
    place = resolve_place(ctx, province=args.province, regions=args.regions, near_me=args.near_me, near_city=None)
    if place is None:
        place = resolve_place(ctx, province=None, regions=(), near_me=False, near_city=None)
    request = GuideRequest(on_date=on_date, difficulty="push", exclude_ids=frozenset(), limit=6)
    results, found = find_trails(ctx, request, place, list(args.wishes))
    cards, names, verdicts = [], set(), []
    for r in results:
        card, answer = _readiness_card(ctx, r.trail, on_date)
        if answer.verdict == "not_yet":
            continue
        cards.append(card)
        names |= {r.trail.name, *(t.name for t in answer.build_up)}
        verdicts.append({**_trail_summary(r.trail), "verdict": LABELS[answer.verdict]})
        ctx.shown_ids.add(r.trail.id)
        if len(cards) == 3:
            break
    if size:
        lead = (f"Your biggest day is {_km_words(size['biggest_km'])} / {size['biggest_gain_m']:,} m, "
                f"so a big day for you is about {size['big_day_km'][0]}-{size['big_day_km'][1]} km / "
                f"{size['big_day_gain_m']:,} m.")
        lead += " Here are three that fit, with how ready you are." if len(cards) == 3 else (
            " These fit, with how ready you are." if cards else " Nothing fits that yet, so build up first.")
    else:
        lead = ("You haven't logged any hikes yet, so I can't size a big day for you. Log past hikes in your "
                "Trail Journal and I'll use them.")
        if cards:
            lead += " Meanwhile, here are popular stretch trails."
    request = replace(request, length=None)
    assumed = _assumption(request, place, ctx.today, found["said"]).replace("Assuming a day hike", "Assuming a big day")
    return ToolOutput(
        data={"date": on_date.isoformat(), "big_day": size, "based_on": "journal" if size else "nothing logged",
              "place": place.model_label, "results": verdicts, "notes": found["notes"],
              **({"avalanche_link": AVALANCHE_CANADA_URL} if request.snow_season else {})},
        cards=cards, trail_names=names, lead=lead, assumed=assumed if cards else None,
        meta={"length": None, "difficulty": "push", "dog": False, "date": on_date, "winter": request.winter,
              "near": place.source in ("location", "city"), "place_source": place.source, "big_day": True,
              "first": verdicts[0]["name"] if verdicts else None},
    )


def get_trail(ctx: ToolContext, args: TrailArgs) -> ToolOutput:
    trail = resolve_trail(ctx, args.trail)
    data = {
        **_trail_summary(trail),
        "description": (trail.description or "")[:300] or None,
        "winter_activities": list(trail.winter_activities),
        "avalanche_terrain": AVALANCHE_LABELS[trail.avalanche_exposure],
        "dogs": {"on_leash": "allowed on a leash", "not_allowed": "not allowed"}.get(trail.dog_policy, "check dog rules"),
    }
    return ToolOutput(data=data, cards=[_trail_card(ctx, trail, {"reasons": [], "est_label": None,
                                                                   "dog_note": dog_note(trail),
                                                                   "dog_policy": trail.dog_policy})],
                      trail_names={trail.name})


def _readiness_card(ctx: ToolContext, trail: TrailFacts, on_date: date):
    answer = readiness(ctx.profile, trail, on_date, ctx.facts)
    est = format_hours(answer.est_hours) if answer.est_hours is not None else None
    return {
        "type": "readiness",
        "slug": trail.slug,
        "name": trail.name,
        "verdict": answer.verdict,
        "label": answer.label,
        "date": on_date.isoformat(),
        "est_label": est,
        "reasons": [{"level": r.level, "text": r.text} for r in answer.reasons],
        "build_up": [{"slug": t.slug, "name": t.name} for t in answer.build_up],
        "avalanche_link": answer.avalanche_link,
    }, answer


def check_readiness(ctx: ToolContext, args: TrailDateArgs) -> ToolOutput:
    trail = resolve_trail(ctx, args.trail)
    on_date = resolve_date(args.date, ctx.today) if args.date else ctx.today
    card, answer = _readiness_card(ctx, trail, on_date)
    est = card["est_label"]
    return ToolOutput(
        data={"trail": trail.name, "date": on_date.isoformat(), "verdict": LABELS[answer.verdict],
              "reasons": [r.text for r in answer.reasons if r.level != "info"][:4],
              "est_moving_time": est, "build_up_first": [t.name for t in answer.build_up],
              **({"avalanche_link": answer.avalanche_link} if answer.avalanche_link else {})},
        cards=[card],
        trail_names={trail.name, *(t.name for t in answer.build_up)},
        meta={"trail": trail.name, "date": on_date, "readiness": answer.verdict},
    )


def get_conditions(ctx: ToolContext, args: TrailDateArgs) -> ToolOutput:
    from app.models.trail import Trail
    from app.models.trail_seasonal_condition import TrailSeasonalCondition

    trail = resolve_trail(ctx, args.trail)
    on_date = resolve_date(args.date, ctx.today) if args.date else ctx.today
    season = SEASONS[on_date.month]
    data: dict = {"trail": trail.name, "date": on_date.isoformat(), "season": season,
                  "live_forecast": "On the trail page (Open-Meteo)."}
    row = ctx.rows.get(trail.id)
    if ctx.db is not None:
        condition = ctx.db.query(TrailSeasonalCondition).filter_by(trail_id=trail.id, season=season).first()
        if condition is not None:
            data["typical_for_season"] = {
                "avg_low_c": float(condition.avg_low_c), "avg_high_c": float(condition.avg_high_c),
                "precip": condition.precip_likelihood, "high_wind": condition.high_wind,
            }
        if row is None:
            row = ctx.db.get(Trail, trail.id)
    snowy = is_winter(on_date) or in_avalanche_season(on_date)
    if snowy:
        data["winter_activities"] = list(trail.winter_activities) or "not an official winter route"
        data["avalanche_terrain"] = AVALANCHE_LABELS[trail.avalanche_exposure]
        data["avalanche_link"] = AVALANCHE_CANADA_URL
        for field in ("winter_access_note", "winter_notes", "winter_report_url"):
            value = getattr(row, field, None) if row is not None else None
            if value:
                data[field] = value
    return ToolOutput(data=data, trail_names={trail.name})


def get_my_profile_summary(ctx: ToolContext, args: NoArgs) -> ToolOutput:
    """Numbers and categories only: never names, ids or anything they wrote."""
    p = ctx.profile
    exp = p.experience
    return ToolOutput(data={
        "based_on": "their Trail Journal" if p.has_history else "their stated experience",
        "hikes_logged": exp.hike_count,
        "biggest_day_km": exp.max_distance_km,
        "biggest_day_gain_m": exp.max_gain_m,
        "highest_point_m": exp.max_high_point_m,
        "typical_km": exp.typical_distance_km,
        "typical_gain_m": exp.typical_gain_m,
        "overnights_logged": exp.overnight_count,
        "winter_hikes_logged": p.winter.winter_hikes,
        "pace_factor": p.pace.factor,
        "pace_confidence": p.pace.confidence,
        "home_province": p.home_province if p.home_province != "outside" else None,
        "experience_level": p.preferences.experience_level,
        "hiking_style": p.preferences.hiking_style,
        "hikes_with_dog": p.preferences.hikes_with_dog,
        "scenery": list(p.preferences.scenery),
    })


TOOLS = {
    "search_trails": (search_trails, SearchTrailsArgs,
                      "Find Trekly trails that fit. Returns up to 3 ranked trails with reasons built from real numbers."),
    "get_trail": (get_trail, TrailArgs, "Facts about one Trekly trail (distance, gain, high point, terrain, rules)."),
    "check_readiness": (check_readiness, TrailDateArgs,
                        "'Am I ready?': Ready / Stretch / Not yet for this hiker on a trail, with reasons."),
    "get_conditions": (get_conditions, TrailDateArgs,
                       "Typical season conditions, winter use and avalanche terrain rating for a trail and date."),
    "plan_big_day": (plan_big_day, BigDayArgs,
                     "'Am I ready for a big day?' with no trail named: sizes a big day from their Journal and "
                     "returns 3 trails with readiness verdicts."),
    "get_my_profile_summary": (get_my_profile_summary, NoArgs,
                               "The hiker's numbers: biggest day, typical hike, pace, preferences."),
}


def tool_specs() -> list[dict]:
    specs = []
    for name, (_, model, description) in TOOLS.items():
        schema = model.model_json_schema()
        schema.pop("title", None)
        specs.append({"type": "function", "function": {"name": name, "description": description, "parameters": schema}})
    return specs


def run_tool(ctx: ToolContext, name: str, raw_arguments: str) -> ToolOutput:
    """Validate and run one call. Raises ToolError for anything the model got wrong."""
    if name not in TOOLS:
        raise ToolError(f"unknown tool {name!r}")
    function, model, _ = TOOLS[name]
    try:
        payload = json.loads(raw_arguments or "{}")
    except ValueError:
        raise ToolError("arguments must be a JSON object") from None
    if not isinstance(payload, dict):
        raise ToolError("arguments must be a JSON object")
    try:
        args = model.model_validate(payload)
    except ValidationError as error:
        problems = "; ".join(f"{'.'.join(map(str, e['loc'])) or 'arguments'}: {e['msg']}" for e in error.errors()[:3])
        raise ToolError(f"invalid arguments: {problems}") from None
    return function(ctx, args)
