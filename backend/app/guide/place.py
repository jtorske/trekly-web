"""Where to look: "near me" from a rounded browser location, or home.

The browser rounds its location to one decimal (about 10 km) before sending
it, and round_point() rounds again here. It is used for this one search
only: never stored, never logged, never put in anything sent to the chat
model (tools.py gives the model "near the hiker" and nothing else).

search radius widens in a fixed order (NEAR_STEPS_KM) until three trails
fit, and the reply says so ("Nothing fit within 150 km, so these are within
300 km."). Only place widens here; safety filters never do.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from app.guide.estimate import TrailFacts

# Straight-line km. Roads add a lot in the mountains, so the steps are generous.
NEAR_STEPS_KM = (150, 300, 600)
# Past 600 km the note says "farther away"; still nearest first before all of Canada.
FAR_STEPS_KM = (1200, 2500)

PROVINCE_NAMES = {
    "AB": "Alberta", "BC": "BC", "MB": "Manitoba", "NB": "New Brunswick", "NL": "Newfoundland and Labrador",
    "NS": "Nova Scotia", "NT": "the NWT", "NU": "Nunavut", "ON": "Ontario", "PE": "PEI", "QC": "Québec",
    "SK": "Saskatchewan", "YT": "the Yukon",
}

# For "near Calgary" in the reply (code only; the model never sees it).
CITIES = (
    ("Calgary", 51.05, -114.07), ("Edmonton", 53.55, -113.49), ("Canmore", 51.09, -115.36),
    ("Banff", 51.18, -115.57), ("Jasper", 52.87, -118.08), ("Lethbridge", 49.69, -112.84),
    ("Red Deer", 52.27, -113.81), ("Vancouver", 49.28, -123.12), ("Squamish", 49.70, -123.16),
    ("Whistler", 50.12, -122.95), ("Victoria", 48.43, -123.37), ("Kelowna", 49.89, -119.50),
    ("Kamloops", 50.67, -120.33), ("Nelson", 49.49, -117.29), ("Prince George", 53.92, -122.75),
    ("Whitehorse", 60.72, -135.06), ("Yellowknife", 62.45, -114.37), ("Saskatoon", 52.13, -106.67),
    ("Regina", 50.45, -104.62), ("Winnipeg", 49.90, -97.14), ("Thunder Bay", 48.38, -89.25),
    ("Sudbury", 46.49, -80.99), ("Toronto", 43.65, -79.38), ("Ottawa", 45.42, -75.70),
    ("Montréal", 45.50, -73.57), ("Québec City", 46.81, -71.21), ("Fredericton", 45.96, -66.64),
    ("Moncton", 46.09, -64.78), ("Halifax", 44.65, -63.57), ("Sydney", 46.14, -60.19),
    ("Charlottetown", 46.24, -63.13), ("St. John's", 47.56, -52.71), ("Corner Brook", 48.95, -57.95),
)
CITY_RADIUS_KM = 60


@dataclass(frozen=True)
class Point:
    lat: float
    lon: float


def round_point(lat: float, lon: float) -> Point | None:
    """One decimal (about 10 km); None for anything that isn't a place on Earth."""
    try:
        lat, lon = float(lat), float(lon)
    except (TypeError, ValueError):
        return None
    if not (math.isfinite(lat) and math.isfinite(lon)) or not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return None
    return Point(round(lat, 1), round(lon, 1))


def km_between(a: Point, lat: float, lon: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(a.lat), math.radians(lat)
    dp, dl = p2 - p1, math.radians(lon - a.lon)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(h)))


def km_to(point: Point, trail: TrailFacts) -> float | None:
    if trail.latitude is None or trail.longitude is None:
        return None
    return km_between(point, trail.latitude, trail.longitude)


def within(point: Point, trails: list[TrailFacts], radius_km: float) -> list[TrailFacts]:
    out = []
    for trail in trails:
        km = km_to(point, trail)
        if km is not None and km <= radius_km:
            out.append(trail)
    return out


def nearest_city(point: Point) -> str | None:
    best, best_km = None, None
    for name, lat, lon in CITIES:
        km = km_between(point, lat, lon)
        if best_km is None or km < best_km:
            best, best_km = name, km
    return best if best_km is not None and best_km <= CITY_RADIUS_KM else None


def near_label(point: Point) -> str:
    """'near Calgary', or 'near you' away from the cities we know."""
    city = nearest_city(point)
    return f"near {city}" if city else "near you"


def province_name(code: str | None) -> str | None:
    return PROVINCE_NAMES.get(code or "")
