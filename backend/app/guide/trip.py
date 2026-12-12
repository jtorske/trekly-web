"""Trip plans: build_trip_plan(profile, trail, on_date, ...). Deterministic.

- Times (sunrise and sunset worked out in app/guide/sun.py, no API), from
  their pace-adjusted moving time plus BREAK_SHARE for breaks:
  latest_start finishes FINISH_BEFORE_SUNSET before sunset; turnaround_by is
  the latest time to be halfway (the turnaround on an out-and-back, a
  halfway check otherwise); suggested_start is SUGGESTED_START (or first
  light, if later), never after latest_start, with its expected finish.
- The trailhead and elevation profile come from the validated route in
  catalog_data/trail_routes.json when there is one (route_info), otherwise
  the trail's own location and no profile.
- Conditions: the trail's typical season, its winter use and avalanche
  rating, official links, and avalanche.ca in the snow season. The live
  forecast is fetched by the browser (Open-Meteo), as on the trail page.
- Gear check: a kit list for the trail, season and length, against the
  gear categories they own (profile.gear_categories).
- Permits: a Parks Canada pass in national parks; backcountry reservations
  and the "Set an alert" link for overnight trails with watchable sites.

Wording never calls a trail or its conditions safe.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta

from app.guide.estimate import AVALANCHE_CANADA_URL, TrailFacts, in_avalanche_season, is_winter, naismith_hours
from app.guide.profile import HikerProfile
from app.guide.recommend import AVALANCHE_LABELS
from app.guide.sun import daylight, time_zone

FINISH_BEFORE_SUNSET = timedelta(hours=1)
SUGGESTED_START = time(8, 0)
BREAK_SHARE = 0.2  # breaks on top of moving time
ROUND_MINUTES = 15
LONG_DAY_HOURS = 6
PROFILE_POINTS = 120
BEAR_COUNTRY = ("AB", "BC", "YT", "NT")
PARKS_CANADA_PASS = "https://parks.canada.ca/voyage-travel/admission"

# (key, label, category slugs that count as having it). Slugs are catalogue
# subcategories or top-level categories (app/catalog/taxonomy.py).
DAY_KIT = (
    ("navigation", "Map, compass or GPS", ("navigation", "gps-satellite", "compasses")),
    ("light", "Headlamp", ("lighting",)),
    ("first_aid", "First-aid kit", ("first-aid",)),
    ("emergency", "Emergency shelter or blanket", ("emergency", "bivy-sacks")),
    ("rain", "Rain shell", ("rainwear",)),
    ("insulation", "Warm layer", ("insulation", "fleece-midlayers")),
    ("water", "Water bottles or reservoir", ("bottles-reservoirs", "hydration")),
    ("footwear", "Hiking boots or trail runners", ("hiking-boots", "trail-runners")),
)
LONG_DAY_KIT = (("treatment", "Water filter or treatment", ("water-treatment",)),)
BEAR_KIT = (("bear_spray", "Bear spray", ("bear-safety",)),)
SNOW_KIT = (
    ("hands_head", "Toque and gloves", ("headwear-gloves",)),
    ("poles", "Trekking poles", ("trekking-poles",)),
    ("gaiters", "Gaiters", ("gaiters",)),
)
OVERNIGHT_KIT = (
    ("pack", "Backpack", ("backpacks",)),
    ("shelter", "Tent, tarp or bivy", ("tents", "tarps", "bivy-sacks")),
    ("sleeping", "Sleeping bag or quilt", ("sleeping-bags", "quilts")),
    ("pad", "Sleeping pad", ("sleeping-pads",)),
    ("stove", "Stove and pot", ("stoves", "cookware")),
    ("food_storage", "Food storage (bear-resistant where required)", ("food-storage",)),
    ("treatment", "Water filter or treatment", ("water-treatment",)),
)


@dataclass(frozen=True)
class GearItem:
    key: str
    label: str
    have: bool


@dataclass(frozen=True)
class Link:
    label: str
    url: str


@dataclass
class TripPlan:
    trail: TrailFacts
    on_date: date
    trailhead: tuple[float, float, int | None] | None
    trailhead_source: str  # "route" | "trail" | "none"
    profile: list[tuple[float, int]]  # [(km, m)] from the validated route, downsampled; empty without one
    time_zone: str
    sunrise: time | None
    sunset: time | None
    moving_hours: float | None
    total_hours: float | None
    suggested_start: time | None
    expected_finish: time | None
    latest_start: time | None
    turnaround_by: time | None
    turnaround_kind: str | None  # "turnaround" | "halfway"
    daylight_warning: str | None
    season: str
    conditions: list[str] = field(default_factory=list)
    links: list[Link] = field(default_factory=list)
    gear: list[GearItem] = field(default_factory=list)
    permits: list[str] = field(default_factory=list)
    alert_watchable: bool = False
    notes: list[str] = field(default_factory=list)

    @property
    def missing_gear(self) -> list[GearItem]:
        return [g for g in self.gear if not g.have]


SEASONS = {12: "winter", 1: "winter", 2: "winter", 3: "spring", 4: "spring", 5: "spring",
           6: "summer", 7: "summer", 8: "summer", 9: "fall", 10: "fall", 11: "fall"}


def route_info(entry: dict | None) -> tuple[tuple[float, float, int | None] | None, list[tuple[float, int]]]:
    """(trailhead, profile) from a trail_routes.json entry. Prefers the route
    session's validated data when present; a missing or failed route gives
    (None, [])."""
    if not entry:
        return None, []
    try:
        from app.trail_routes import validated_route  # added by the route-maps work
        route = validated_route(entry) or {}
    except ImportError:
        route = entry.get("route") or {}
    trailhead = None
    point = entry.get("trailhead_point")
    if isinstance(point, dict) and point.get("lat") is not None and point.get("lon") is not None:
        start = route.get("trailhead") or []
        elevation = start[2] if len(start) > 2 else None
        trailhead = (float(point["lat"]), float(point["lon"]), round(elevation) if elevation is not None else None)
    elif route.get("trailhead") and len(route["trailhead"]) >= 2 and None not in route["trailhead"][:2]:
        start = route["trailhead"]
        elevation = start[2] if len(start) > 2 else None
        trailhead = (float(start[0]), float(start[1]), round(elevation) if elevation is not None else None)
    profile = [(float(km), int(m)) for km, m in (route.get("profile") or []) if km is not None and m is not None]
    if len(profile) > PROFILE_POINTS:
        step = len(profile) / PROFILE_POINTS
        profile = [profile[int(i * step)] for i in range(PROFILE_POINTS)] + [profile[-1]]
    return trailhead, profile


def trailhead_note(entry: dict | None) -> str | None:
    """The route data's note on reaching the trailhead (e.g. by boat), if any."""
    point = (entry or {}).get("trailhead_point")
    if not isinstance(point, dict):
        return None
    note = point.get("note")
    note = note.strip() if isinstance(note, str) else ""
    # "access" is a mode ("boat") or the route check's road lookup (a dict:
    # near / what / dist_m), which says nothing a hiker needs.
    access = point.get("access")
    access = access.strip().lower() if isinstance(access, str) else ""
    if note:
        return note[:200]
    if access and access not in ("road", "car", "trailhead"):
        return f"The trailhead is reached by {access}: allow for it in your start time."
    return None


def _clock(moment: datetime | None) -> time | None:
    return None if moment is None else moment.timetz().replace(second=0, microsecond=0, tzinfo=None)


def _round_down(moment: datetime) -> datetime:
    minutes = (moment.minute // ROUND_MINUTES) * ROUND_MINUTES
    return moment.replace(minute=minutes, second=0, microsecond=0)


def _round_up(moment: datetime) -> datetime:
    floor = _round_down(moment)
    return floor if floor == moment.replace(second=0, microsecond=0) and moment.second == 0 else floor + timedelta(
        minutes=ROUND_MINUTES)


def gear_check(trail: TrailFacts, on_date: date, owned: frozenset[str], hours: float | None) -> list[GearItem]:
    kit = list(DAY_KIT)
    if trail.province_code in BEAR_COUNTRY:
        kit += BEAR_KIT
    if is_winter(on_date) or (in_avalanche_season(on_date) and trail.climate_zone == "alpine"):
        kit += SNOW_KIT
    if trail.nights:
        kit += OVERNIGHT_KIT
    elif hours is not None and hours > LONG_DAY_HOURS:
        kit += LONG_DAY_KIT
    seen, out = set(), []
    for key, label, slugs in kit:
        if key in seen:
            continue
        seen.add(key)
        out.append(GearItem(key, label, any(slug in owned for slug in slugs)))
    return out


def build_trip_plan(
    profile: HikerProfile,
    trail: TrailFacts,
    on_date: date,
    *,
    route_entry: dict | None = None,
    extras: dict | None = None,
    season_condition: dict | None = None,
    booking_links: list[Link] = (),
    alert_watchable: bool = False,
) -> TripPlan:
    """`extras` carries the trail's winter text fields and source URLs
    (winter_access_note, winter_notes, winter_report_url, avalanche_source_url,
    winter_source_url, dog_policy_source_url, park_type)."""
    extras = extras or {}
    trailhead, elevation_profile = route_info(route_entry)
    source = "route" if trailhead else "none"
    if trailhead is None and trail.latitude is not None and trail.longitude is not None:
        trailhead, source = (trail.latitude, trail.longitude, None), "trail"
    lat, lon = (trailhead[0], trailhead[1]) if trailhead else (None, None)
    zone = time_zone(trail.province_code, lon)

    winter_route_unknown = is_winter(on_date) and bool(trail.winter_route_ends)
    if winter_route_unknown:
        # The profile is the summer route's; in winter the route ends early, so
        # it isn't shown (as the trail page hides the route section then).
        elevation_profile = []
    base = None if winter_route_unknown else naismith_hours(trail.per_day_km, trail.per_day_gain)
    moving = round(base * profile.pace.factor, 2) if base else None
    total = round(moving * (1 + BREAK_SHARE), 2) if moving else None

    sunrise = sunset = latest = turnaround = suggested = finish = None
    warning = None
    turnaround_kind = None
    notes: list[str] = []
    from app.guide.rules import closed, day_label
    from app.trail_closures import access_note as closure_access_note

    shut = closed(trail, on_date)
    if shut:
        notes.append(f"Closed on {day_label(on_date)}: {shut.reason} Pick another date or trail.")
    elif (road := closure_access_note(trail.name, trail.province_code, on_date)):
        notes.append(road)
    if (access_note := trailhead_note(route_entry)):
        notes.append(access_note)
    if lat is not None:
        light = daylight(on_date, lat, lon, zone)
        if light.sunrise and light.sunset:
            sunrise, sunset = light.sunrise, light.sunset
            if total:
                finish_by = sunset - FINISH_BEFORE_SUNSET
                first_light = _round_up(sunrise)
                latest_at = _round_down(finish_by - timedelta(hours=total))
                if latest_at < first_light:
                    latest_at = first_light
                    warning = (f"This is longer than the daylight allows at your pace: even starting at first light "
                               f"you'd finish after {finish_by:%H:%M}. Pick a shorter trail or carry a headlamp.")
                suggested_at = max(first_light, sunrise.replace(hour=SUGGESTED_START.hour,
                                                                minute=SUGGESTED_START.minute, second=0, microsecond=0))
                suggested_at = min(suggested_at, latest_at)
                turnaround_kind = "turnaround" if trail.nights == 0 and not trail.winter_route_ends and (
                    extras.get("route_type") == "out_and_back") else "halfway"
                latest, suggested = latest_at, suggested_at
                turnaround = _round_down(latest_at + timedelta(hours=total / 2))
                finish = _round_up(suggested_at + timedelta(hours=total))
        else:
            notes.append("The sun doesn't rise or set that day here: plan by the clock and carry a headlamp.")
    else:
        notes.append("Trekly doesn't have this trail's location, so it can't work out daylight times.")
    if total is None:
        notes.append("Trekly can't estimate this outing's time (the winter route is shorter than the summer trail, "
                      "or the distance isn't known).")
    if trail.nights:
        notes.append(f"Times are for day 1 of {trail.days}: aim to reach camp with an hour of light to spare.")

    season = SEASONS[on_date.month]
    conditions: list[str] = []
    if season_condition:
        conditions.append(f"Typical {season}: {season_condition['avg_low_c']:g} to {season_condition['avg_high_c']:g} °C"
                          + (f", {season_condition['precip']} chance of precipitation" if season_condition.get('precip')
                             else "")
                          + (", prone to high winds" if season_condition.get("high_wind") else "") + ".")
    snowy = is_winter(on_date) or (in_avalanche_season(on_date) and trail.climate_zone == "alpine")
    links: list[Link] = []
    if snowy:
        if trail.winter_activities:
            conditions.append("Official winter route: " + ", ".join(a.replace("_", " ") for a in trail.winter_activities)
                              + ".")
        elif is_winter(on_date):
            conditions.append("Not an official winter route.")
        conditions.append(f"Avalanche terrain (ATES): {AVALANCHE_LABELS[trail.avalanche_exposure]}. "
                          "Check the avalanche forecast before you go.")
        for key in ("winter_access_note", "winter_notes"):
            if extras.get(key):
                conditions.append(extras[key])
        links.append(Link("Avalanche Canada forecast", AVALANCHE_CANADA_URL))
    for key, label in (("winter_report_url", "Trail and grooming report"),
                       ("avalanche_source_url", "Official avalanche terrain rating"),
                       ("winter_source_url", "Official winter route information"),
                       ("dog_policy_source_url", "Official dog rules")):
        if extras.get(key) and (snowy or key == "dog_policy_source_url"):
            links.append(Link(label, extras[key]))

    permits: list[str] = []
    if extras.get("park_type") == "national":
        permits.append("A Parks Canada pass is needed in national parks (daily pass or Discovery Pass).")
        links.append(Link("Parks Canada passes", PARKS_CANADA_PASS))
    if trail.nights:
        permits.append("Backcountry camping needs a reservation for each night.")
        links += list(booking_links)
        if alert_watchable:
            permits.append("Sold out? Set an alert and Trekly emails you when a site opens up.")

    return TripPlan(
        trail=trail, on_date=on_date, trailhead=trailhead, trailhead_source=source, profile=elevation_profile,
        time_zone=str(zone), sunrise=_clock(sunrise), sunset=_clock(sunset), moving_hours=moving, total_hours=total,
        suggested_start=_clock(suggested), expected_finish=_clock(finish), latest_start=_clock(latest),
        turnaround_by=_clock(turnaround), turnaround_kind=turnaround_kind,
        daylight_warning=warning, season=season, conditions=conditions, links=links,
        gear=gear_check(trail, on_date, profile.gear_categories, total), permits=permits,
        alert_watchable=alert_watchable, notes=notes,
    )
