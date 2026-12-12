"""Validated route lines: where a trail's map line comes from and whether it
may be drawn.

A trail page draws a route map, an elevation chart and offers a GPX file
only for a line that passed validation here. scripts/route_lines.py builds
the candidates (an OpenStreetMap route relation, official open data, or
routing over OpenStreetMap paths, in that order) and keeps the first that
passes; this module holds the rules, the source and licence records, and
the GeoJSON / GPX output. Pure functions only, unit-tested in
tests/test_route_lines.py.

Rules (user spec, 2026-11-24):
- the hiked length is within 15% of the published distance;
- the line starts within 300 m of the trail's trailhead point;
- a loop's ends are close together (route_geometry.LOOP_CLOSE_M);
- a line with no published distance to check against passes only when it
  comes from a named route relation or official open data, and is then
  marked distance_verified = False in the data (not shown on the page).
  A line routed over OSM paths always needs a published distance.
Anything else gets no map: never a guessed line.
"""

from __future__ import annotations

import re
import unicodedata
from xml.sax.saxutils import escape

from app import route_geometry as g

MAX_LENGTH_OFF = 0.15
TRAILHEAD_MAX_M = 300
FAR_TRAILHEAD_M = 1000  # reported: trailhead this far from the catalogue coordinate
GAIN_FLAG_OFF = 0.20
GPX_NOTE = "For planning only. Carry a map and check conditions."

ODBL = {
    "licence": "Open Database License (ODbL) 1.0",
    "licence_url": "https://www.openstreetmap.org/copyright",
    "attribution": "© OpenStreetMap contributors",
}

# Attribution wording as each licence requires it (section "Attribution" of
# each Open Government Licence: "Contains information licensed under the
# Open Government Licence – <jurisdiction>." with a link to the licence).
SOURCES = {
    "osm_relation": {
        "label": "OpenStreetMap hiking route relation",
        "dataset_url": "https://www.openstreetmap.org",
        **ODBL,
    },
    "parks_canada": {
        "label": "Parks Canada, Trails APCA (open data)",
        "dataset_url": "https://open.canada.ca/data/en/dataset/64a90e8d-5bc0-4027-8645-b5881b4068d4",
        "licence": "Open Government Licence – Canada",
        "licence_url": "https://open.canada.ca/en/open-government-licence-canada",
        "attribution": "Contains information licensed under the Open Government Licence – Canada.",
    },
    "databc": {
        "label": "Recreation Sites and Trails BC, Recreation Line (DataBC)",
        "dataset_url": "https://catalogue.data.gov.bc.ca/dataset/recreation-line",
        "licence": "Open Government Licence – British Columbia",
        "licence_url": "https://www2.gov.bc.ca/gov/content/data/policy-standards/open-data/open-government-licence-bc",
        "attribution": "Contains information licensed under the Open Government Licence – British Columbia.",
    },
    "alberta": {
        "label": "Alberta Designated and Provincial Trails (open data)",
        "dataset_url": "https://geodiscover.alberta.ca/geoportal/rest/metadata/item/0d8c631ee1b64fd78a712d99f4f8b91e/html",
        "licence": "Open Government Licence – Alberta",
        "licence_url": "https://open.alberta.ca/licence",
        "attribution": "Contains information licensed under the Open Government Licence – Alberta.",
    },
    "ontario": {
        "label": "Ontario Trail Network segments (Land Information Ontario)",
        "dataset_url": "https://data.ontario.ca/en/dataset/trail-segments",
        "licence": "Open Government Licence – Ontario",
        "licence_url": "https://www.ontario.ca/page/open-government-licence-ontario",
        "attribution": "Contains information licensed under the Open Government Licence – Ontario.",
    },
    "osm_routing": {
        "label": "Routed over OpenStreetMap paths",
        "dataset_url": "https://www.openstreetmap.org",
        **ODBL,
    },
    # A groomed ski trail network (user rule 2026-12-11): the layout only,
    # drawn as a network, never as one route; no GPX or elevation chart.
    "osm_network": {
        "label": "OpenStreetMap ski trails",
        "dataset_url": "https://www.openstreetmap.org",
        **ODBL,
    },
}
OFFICIAL = ("parks_canada", "databc", "alberta", "ontario")
# A line from these may pass without a published distance (marked unverified).
NAMED_SOURCES = ("osm_relation", *OFFICIAL)

ELEVATION_SOURCE = {
    "label": "NRCan MRDEM-30",
    "dataset_url": "https://open.canada.ca/data/en/dataset/18752265-bda3-498c-a4ba-9dfe68cb98da",
    "licence": "Open Government Licence – Canada",
    "licence_url": "https://open.canada.ca/en/open-government-licence-canada",
    "attribution": "Contains information licensed under the Open Government Licence – Canada.",
}

STOPWORDS = {"the", "to", "via", "and", "of", "a", "trail", "trails", "sentier", "sentiers", "du", "de", "des",
             "la", "le", "les", "loop", "route", "hike", "hiking", "path", "trailhead", "parking", "lot", "day",
             "use", "area", "et", "au", "aux", "d", "l"}


def tokens(name: str | None) -> set[str]:
    """Distinctive lower-case words of a name (accents and filler words dropped)."""
    if not name:
        return set()
    text = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    text = text.replace("'s", "s").replace("’s", "s")
    return {w for w in re.split(r"[^a-z0-9]+", text) if w and w not in STOPWORDS}


def name_matches(candidate: str | None, names) -> bool:
    """True when every distinctive word of the candidate is in one of `names`
    (e.g. "Lake Agnes" matches "Lake Agnes Tea House")."""
    words = tokens(candidate)
    if not words:
        return False
    return any(words <= tokens(n) for n in names if n)


# ---------------------------------------------------------------- trailhead

def pick_trailhead(anchor, features, names, catalogue=None, catalogue_is_start=False):
    """The trail's trailhead point, independent of any candidate line.

    `anchor` is the start the route spec was built from (lat, lon);
    `features` are OSM point features near it: dicts with "id", "tags" and
    "at" (lat, lon). Order of preference:
      1. an OSM trailhead node named like the trail, within 1.5 km;
      2. the nearest OSM trailhead node within 600 m;
      3. the nearest named OSM car park within 400 m;
      4. the catalogue coordinate, when it's recorded as the start and lies
         within 300 m of the anchor;
      5. the anchor itself (marked weak: it was picked by hand in Phase 1).
    Returns {lat, lon, source, ref, name, weak}.
    """
    def dist(f):
        return g.haversine_m(tuple(f["at"]), anchor)

    trailheads = [f for f in features if f["tags"].get("highway") == "trailhead"]
    parking = [f for f in features if f["tags"].get("amenity") == "parking" and f["tags"].get("name")]
    named = [f for f in trailheads if dist(f) <= 1500 and name_matches_any(f["tags"].get("name"), names)]
    if named:
        f = min(named, key=dist)
        return _point(f, "OSM trailhead (named for the trail)")
    near = [f for f in trailheads if dist(f) <= 600]
    if near:
        return _point(min(near, key=dist), "OSM trailhead (nearest the route's start)")
    cars = [f for f in parking if dist(f) <= 400]
    if cars:
        return _point(min(cars, key=dist), "OSM car park (nearest the route's start)")
    if catalogue and catalogue_is_start and g.haversine_m(tuple(catalogue), anchor) <= TRAILHEAD_MAX_M:
        return {"lat": round(catalogue[0], 6), "lon": round(catalogue[1], 6), "source": "catalogue start point",
                "ref": None, "name": None, "weak": False}
    return {"lat": round(anchor[0], 6), "lon": round(anchor[1], 6),
            "source": "route spec start point (picked by hand from OSM, no trailhead mapped)",
            "ref": None, "name": None, "weak": True}


def fixed_trailhead(spec_trailhead):
    """A trailhead set in the route spec. Used for boat-access trails (user
    rule, 2026-11-30): the start is the mapped dock or pier, not a road or car
    park, and it carries a note such as "Reached by boat from Waterton
    townsite". Must name its OSM feature."""
    t = spec_trailhead
    if not (t.get("ref") and t.get("note")):
        raise ValueError("a fixed trailhead needs an OSM ref and a note")
    return {"lat": round(t["lat"], 6), "lon": round(t["lon"], 6), "source": t["source"], "ref": t["ref"],
            "name": t.get("name"), "note": t["note"], "access": t.get("access"), "weak": False}


def name_matches_any(name, names) -> bool:
    """Looser than name_matches: shares a distinctive word that isn't a
    generic landform ("Lake Agnes Trailhead" ~ "Lake Agnes Tea House", but
    "Lake Louise" !~ "Lake Agnes")."""
    words = tokens(name) - GENERIC
    return bool(words) and any(words & tokens(n) for n in names if n)


GENERIC = {"lake", "lakes", "mount", "mountain", "mont", "creek", "falls", "peak", "river", "pass", "ridge", "canyon",
           "glacier", "valley", "park", "provincial", "national", "north", "south", "east", "west", "upper", "lower",
           "lac", "big", "little", "point", "bay", "cove", "head", "hill", "meadows", "summit", "coastal", "coast",
           "beach", "island", "camp", "campground", "day", "centre", "center", "visitor", "main", "road"}


def _point(feature, source):
    lat, lon = feature["at"]
    return {"lat": round(lat, 6), "lon": round(lon, 6), "source": source, "ref": feature["id"],
            "name": feature["tags"].get("name"), "weak": False}


# ---------------------------------------------------------------- validation

def check_line(points, route_type, trailhead, published_km, source, page_km=None):
    """Validation of one candidate line. Returns
    {passed, reasons, hiked_km, start_m, ends_m, off, distance_verified}.

    `page_km` is the distance the trail page already shows. With no
    published figure, a named line must still agree with it within 15%, so
    a partly mapped official trail isn't drawn as if it were the whole hike."""
    reasons = []
    hiked_km = g.hiked_distance_km(points, route_type)
    start_m = g.haversine_m(points[0], trailhead)
    ends_m = g.haversine_m(points[0], points[-1])
    off = g.disagreement(hiked_km, published_km)
    if off is not None and off > MAX_LENGTH_OFF:
        reasons.append(f"length {hiked_km:.1f} km vs published {published_km:g} km ({off:.0%} off)")
    if published_km is None and source not in NAMED_SOURCES:
        reasons.append(NEEDS_DISTANCE_REASON)
    page_off = g.disagreement(hiked_km, page_km)
    if published_km is None and page_off is not None and page_off > MAX_LENGTH_OFF:
        reasons.append(f"length {hiked_km:.1f} km vs {page_km:g} km shown on the trail page ({page_off:.0%} off)")
    if start_m > TRAILHEAD_MAX_M:
        reasons.append(f"starts {start_m:.0f} m from the trailhead")
    if route_type == "loop" and ends_m > g.LOOP_CLOSE_M:
        reasons.append(f"loop doesn't close: ends {ends_m:.0f} m apart")
    return {
        "passed": not reasons, "reasons": reasons, "hiked_km": round(hiked_km, 2), "start_m": round(start_m),
        "ends_m": round(ends_m), "off": None if off is None else round(off, 3),
        "distance_verified": published_km is not None and not reasons,
    }


NEEDS_DISTANCE_REASON = "no published distance, and a routed line needs one"
WEAK_TRAILHEAD_REASON = "hand-picked start isn't within 300 m of a car park, trailhead or drivable road in OSM"

# Why a trail has no validated line, most serious first. A trail lands in the
# first category any of its sources' reasons match.
CATEGORIES = (
    ("contradicts", "Contradicts a published distance", ("vs published", "shown on the trail page")),
    ("trailhead", "Starts more than 300 m from the trailhead", ("from the trailhead",)),
    ("weak_trailhead", "Hand-picked start without road or car-park access", ("hand-picked start",)),
    ("loop", "Loop doesn't close", ("doesn't close",)),
    ("no_line", "No usable line from any source", ()),
)


def category(status, attempts):
    """The review category for one trail's build result.

    pass / keep_pending pass through. A failed trail whose best line is
    held back only by a missing official distance is "awaiting_distance",
    never "contradicts": that's a different problem with a different fix."""
    if status in ("pass", "keep_pending"):
        return status
    lined = [a for a in attempts if "hiked_km" in a]
    if any(a.get("reasons") == [NEEDS_DISTANCE_REASON] for a in lined):
        return "awaiting_distance"
    reasons = [r for a in lined for r in a.get("reasons") or []]
    for key, _, needles in CATEGORIES:
        if needles and any(n in r for r in reasons for n in needles):
            return key
    return "no_line"


def gain_flag(profile_gain_m, published_gain_m):
    """A report line when the profile's gain is more than 20% off the published gain."""
    off = g.disagreement(profile_gain_m, published_gain_m)
    if off is None or off <= GAIN_FLAG_OFF:
        return None
    return f"profile gain {profile_gain_m} m vs published {published_gain_m} m ({off:.0%} off)"


# ---------------------------------------------------------------- output

def to_geojson(points, tolerance_m=4.0):
    """Simplified GeoJSON LineString ([lon, lat], 5 decimals ≈ 1 m)."""
    simple = g.simplify(list(points), tolerance_m)
    return {"type": "LineString", "coordinates": [[round(p[1], 5), round(p[0], 5)] for p in simple]}


def line_of(geojson) -> list[list[float]]:
    """[[lat, lon], ...] from a stored GeoJSON LineString."""
    return [[c[1], c[0]] for c in (geojson or {}).get("coordinates") or []]


# OSM piste:difficulty -> the four colours a network map uses.
NETWORK_DIFFICULTY = {"novice": "easy", "easy": "easy", "intermediate": "intermediate",
                      "advanced": "difficult", "expert": "difficult", "freeride": "difficult", "extreme": "difficult"}
MAJOR_TRAIL_KM = 2.5  # a named trail this long (all its ways) is drawn a little thicker


def network_feature(tags: dict, coords) -> dict:
    """One trail of a network: its name (piste:name, else name), difficulty
    (easy / intermediate / difficult / unknown) and whether it's lit."""
    lit = tags.get("piste:lit") == "yes" or tags.get("lit") == "yes"
    return {"name": tags.get("piste:name") or tags.get("name") or None,
            "difficulty": NETWORK_DIFFICULTY.get(tags.get("piste:difficulty"), "unknown"),
            "lit": lit, "coords": list(coords)}


def mark_major(features: list[dict], min_km: float = MAJOR_TRAIL_KM) -> list[dict]:
    """Flag the main named trails: a name whose ways add up to min_km or more."""
    totals: dict[str, float] = {}
    for f in features:
        if f["name"]:
            totals[f["name"]] = totals.get(f["name"], 0) + g.path_length_m(f["coords"])
    return [{**f, "major": bool(f["name"]) and totals[f["name"]] >= min_km * 1000} for f in features]


def to_network_geojson(features: list[dict], tolerance_m=4.0) -> dict:
    """A FeatureCollection of the network's trails ([lon, lat], 5 decimals)."""
    return {"type": "FeatureCollection", "features": [{
        "type": "Feature",
        "properties": {"name": f["name"], "difficulty": f["difficulty"], "lit": f["lit"], "major": f["major"]},
        "geometry": {"type": "LineString", "coordinates": [
            [round(p[1], 5), round(p[0], 5)] for p in g.simplify(list(f["coords"]), tolerance_m)]},
    } for f in features]}


def network_features(geojson) -> list[dict]:
    """[{"name", "difficulty", "lit", "major", "line": [[lat, lon], ...]}] from
    a stored network FeatureCollection."""
    out = []
    for f in (geojson or {}).get("features") or []:
        props = f.get("properties") or {}
        line = [[c[1], c[0]] for c in (f.get("geometry") or {}).get("coordinates") or []]
        if len(line) >= 2:
            out.append({"name": props.get("name"), "difficulty": props.get("difficulty") or "unknown",
                        "lit": bool(props.get("lit")), "major": bool(props.get("major")), "line": line})
    return out


def to_multi_geojson(lines, tolerance_m=4.0):
    """Simplified GeoJSON MultiLineString for a trail network."""
    return {"type": "MultiLineString", "coordinates": [
        [[round(p[1], 5), round(p[0], 5)] for p in g.simplify(list(line), tolerance_m)] for line in lines]}


def lines_of(geojson) -> list[list[list[float]]]:
    """[[[lat, lon], ...], ...] from a stored GeoJSON MultiLineString."""
    return [[[c[1], c[0]] for c in part] for part in (geojson or {}).get("coordinates") or []]


def gpx(name, line, credits, elevations=None):
    """A GPX 1.1 track for a validated line. `line` is [[lat, lon], ...];
    `elevations` (optional) matches it point for point."""
    pts = []
    for i, (lat, lon) in enumerate(line):
        ele = elevations[i] if elevations and i < len(elevations) and elevations[i] is not None else None
        pts.append(f'      <trkpt lat="{lat:.5f}" lon="{lon:.5f}">' + (f"<ele>{ele:.0f}</ele>" if ele is not None else "")
                   + "</trkpt>")
    desc = escape(f"{GPX_NOTE} " + " ".join(credits))
    return "\n".join([
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<gpx version="1.1" creator="Trekly" xmlns="http://www.topografix.com/GPX/1/1">',
        f"  <metadata><name>{escape(name)}</name><desc>{desc}</desc></metadata>",
        f"  <trk><name>{escape(name)}</name><desc>{escape(GPX_NOTE)}</desc>",
        "    <trkseg>",
        *pts,
        "    </trkseg>",
        "  </trk>",
        "</gpx>",
        "",
    ])
