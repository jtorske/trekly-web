"""What a chat message asks for, read by code (no model).

The chat model normally turns words into tool calls. When it doesn't (it
asks "which trail?" or "how far?" instead of searching), chat.py uses this
to search anyway with the hiker's words plus sensible defaults. It is also
what keeps the quick-reply chips in step with the conversation.

parse() reads every user turn in order, so later words win: "Something
easy" then "Shorter" means easier and short. Vague wishes map to the
engine's scenery labels (app/guide/estimate.py SCENERY), which are read
from trail names, descriptions and tags; "quiet" has no data behind it, so
it leans on popularity rank and the reply says so.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field, replace

from app.guide.place import CITIES, Point
from app.preferences import REGIONS

# Vague wish -> scenery key. "quiet" is special (popularity, not scenery).
WISHES: dict[str, tuple[str, ...]] = {
    "summits": ("view", "views", "vista", "panoram", "summit", "peak", "lookout", "scenic", "overlook", "ridge"),
    "lakes": ("lake", "lakes", "alpine lake", "tarn", "swim"),
    "waterfalls": ("waterfall", "waterfalls", "falls", "cascade"),
    "glaciers": ("glacier", "icefield"),
    "coast": ("coast", "ocean", "beach", "sea ", "seaside", "shore"),
    "forest": ("forest", "trees", "woods", "old growth", "old-growth", "rainforest"),
    "larches": ("larch", "larches", "fall colour", "fall color"),
    "canyons": ("canyon", "gorge"),
    "quiet": ("quiet", "peaceful", "solitude", "fewer people", "less busy", "not busy", "no crowds",
              "uncrowded", "hidden gem", "off the beaten"),
}
WISH_LABELS = {
    "summits": "views", "lakes": "lakes", "waterfalls": "waterfalls", "glaciers": "glaciers", "coast": "coast",
    "forest": "forest", "larches": "larches", "canyons": "canyons", "quiet": "quieter trails",
}

EASIER = ("easy", "easier", "gentle", "beginner", "relaxed", "chill", "mellow", "flat", "not too hard",
          "take it easy", "family", "kids", "casual")
PUSH = ("push me", "challenge", "challenging", "harder", "tough", "hard hike", "big day", "big hike",
        "bigger", "strenuous", "epic", "step up")
SIMILAR = ("like usual", "usual", "similar")
SHORT = ("short", "shorter", "quick", "few hours", "couple of hours", "couple hours", "an hour", "2 hours",
         "after work", "morning hike")
HALF = ("half day", "half-day")
FULL = ("full day", "full-day", "all day", "longer", "long hike", "long day")
OVERNIGHT = ("overnight", "backpack", "backpacking", "camp", "camping", "multi-day", "multi day", "night out")
NEAR = ("near me", "nearby", "close to home", "close by", "near home", "around here", "close to me",
        "near my place", "not far", "local", "use my location", "my location")
TRAIL_WORDS = ("hike", "hiking", "trail", "walk", "trek", "outing", "snowshoe", "ski", "adventure", "weekend",
               "ideas", "somewhere", "suggest", "recommend", "ready", "plan",
               "day trip", "scramble", "summit", "loop")

PROVINCES = (
    ("AB", ("alberta",)), ("BC", ("british columbia", "b.c.")), ("ON", ("ontario",)),
    ("QC", ("quebec", "québec")), ("NS", ("nova scotia",)), ("NL", ("newfoundland", "labrador")),
    ("NB", ("new brunswick",)), ("PE", ("prince edward island", "pei", "p.e.i.")), ("MB", ("manitoba",)),
    ("SK", ("saskatchewan",)), ("YT", ("yukon",)), ("NT", ("northwest territories", "nwt")),
    ("NU", ("nunavut",)),
)
REGION_WORDS = {r.slug: tuple({r.label.lower(), r.slug.replace("-", " ")}) for r in REGIONS}
REGION_WORDS["kananaskis"] += ("k-country", "k country")


def _has(text: str, words) -> bool:
    return any(re.search(rf"(?<![\w-]){re.escape(w.strip())}(?![\w])", text) for w in words)


@dataclass(frozen=True)
class Intent:
    trail_request: bool = False
    difficulty: str | None = None  # easier | similar | push
    length: str | None = None  # short | half_day | full_day | overnight
    dog: bool | None = None
    activity: str | None = None  # winter_hike | snowshoe | xc_ski
    wishes: tuple[str, ...] = ()
    when: str | None = None  # this_weekend | next_weekend
    near_me: bool = False
    # A place named in words ("near Canmore"): its point, and its name.
    city: tuple[str, Point] | None = None
    province: str | None = None
    regions: tuple[str, ...] = ()
    big_day: bool = False
    readiness: bool = False
    more: bool = False
    anywhere: bool = False
    asked: tuple[str, ...] = field(default=(), repr=False)


def parse_one(message: str, base: Intent = Intent()) -> Intent:
    raw = message.strip()
    t = f" {raw.lower()} "
    out = base
    changes: dict = {"asked": base.asked + (raw.lower(),), "more": False}

    if _has(t, ("any length", "any distance", "any duration", "doesn't matter", "don't mind", "you pick",
                "you choose", "up to you", "surprise me", "not sure", "whatever")):
        changes["length"] = None
    if _has(t, OVERNIGHT):
        changes["length"] = "overnight"
    elif _has(t, HALF):
        changes["length"] = "half_day"
    elif _has(t, FULL):
        changes["length"] = "full_day"
    elif _has(t, SHORT):
        changes["length"] = "short"

    big = _has(t, ("big day", "big hike", "biggest", "big one", "longest"))
    if big:
        changes["big_day"] = True
    if _has(t, PUSH) or big:
        changes["difficulty"] = "push"
    elif _has(t, EASIER):
        changes["difficulty"] = "easier"
    elif _has(t, SIMILAR):
        changes["difficulty"] = "similar"
    if _has(t, ("ready", "can i do", "could i do", "am i fit", "up for it")):
        changes["readiness"] = True

    if _has(t, ("no dog", "without the dog", "without my dog", "no pets", "leave the dog")):
        changes["dog"] = False
    elif _has(t, ("dog", "dogs", "pup", "puppy", "dog-friendly", "dog friendly")):
        changes["dog"] = True

    if _has(t, ("snowshoe", "snowshoes", "snowshoeing")):
        changes["activity"] = "snowshoe"
    elif _has(t, ("cross-country", "cross country", "xc ski", "nordic", "skate ski", "classic ski", "ski")):
        changes["activity"] = "xc_ski"
    elif _has(t, ("winter hike", "winter walk", "winter hiking")):
        changes["activity"] = "winter_hike"

    wishes = [key for key, words in WISHES.items() if _has(t, words)]
    if wishes:
        changes["wishes"] = tuple(dict.fromkeys(base.wishes + tuple(wishes)))[-3:]

    if _has(t, ("next weekend", "weekend after")):
        changes["when"] = "next_weekend"
    elif _has(t, ("this weekend", "saturday", "sunday", "tomorrow", "today")):
        changes["when"] = "this_weekend"

    if _has(t, NEAR):
        changes["near_me"] = True
        changes["anywhere"] = False
    if _has(t, ("anywhere", "all of canada", "any province", "don't mind where", "dont mind where")):
        changes.update(anywhere=True, near_me=False, province=None, regions=(), city=None)
    for code, words in PROVINCES:
        if _has(t, words) or re.search(rf"(?<!\w){code}(?!\w)", raw) and code in ("AB", "BC", "NS", "NL", "PEI"):
            changes.update(province=code, anywhere=False, city=None, regions=())
            break
    regions = tuple(slug for slug, words in REGION_WORDS.items() if _has(t, words))
    if regions:
        changes.update(regions=regions, anywhere=False, city=None)
    for name, lat, lon in CITIES:
        if _has(t, (name.lower(), name.lower().replace("é", "e"))):
            changes.update(city=(name, Point(lat, lon)), anywhere=False, province=None, regions=())
            break

    if _has(t, ("show me more", "more like", "more options", "other options", "others", "another one",
                "something else", "different ones", "more trails")) or t.strip() == "more":
        changes["more"] = True

    out = replace(out, **changes)
    signal = (
        _has(t, TRAIL_WORDS) or wishes or changes.get("length") or "difficulty" in changes or "dog" in changes
        or "activity" in changes or "when" in changes or changes.get("near_me") or "province" in changes
        or regions or changes.get("city") or changes["more"] or changes.get("anywhere")
    )
    return replace(out, trail_request=base.trail_request or bool(signal))


def parse(turns: list[dict]) -> Intent:
    """Every user turn in order: later words win."""
    intent = Intent()
    for turn in turns:
        if turn.get("role") == "user":
            intent = parse_one(turn.get("content") or "", intent)
    return intent


def last_request(turns: list[dict]) -> Intent:
    """Just the newest user message (is *this* message about trails?)."""
    for turn in reversed(turns):
        if turn.get("role") == "user":
            return parse_one(turn.get("content") or "")
    return Intent()
