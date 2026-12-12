"""Measured trail routes from catalog_data/trail_routes.json.

Written by scripts/trail_routes.py apply. Each entry, keyed by trail name and
province, holds the four trail measures with where each value came from
("measured" from OpenStreetMap + NRCan MRDEM, or "published" by the park),
and, when the mapped line matches the park's figures, the route itself: the
line, trailhead, high point and elevation profile.

scripts/seed_trails.py passes routes_by_name() to the catalogue sync, which
overlays the measures onto catalogue entries so seeding keeps them. The trail
page reads the route through GET /api/trails/{id}/route.
"""

import json
from functools import lru_cache
from pathlib import Path

from app.route_lines import line_of, network_features

ROUTES_PATH = Path(__file__).resolve().parents[1] / "catalog_data" / "trail_routes.json"


@lru_cache
def load_routes(path: Path = ROUTES_PATH) -> dict:
    if not path.exists():
        return {"meta": {}, "trails": {}}
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    for entry in data.get("trails", {}).values():
        route = entry.get("route") or {}
        # Validated routes (scripts/route_lines.py) are stored as GeoJSON;
        # everything downstream reads [[lat, lon], ...].
        if route.get("geojson") and not route.get("line"):
            route["line"] = line_of(route["geojson"])
    return data


@lru_cache
def routes_by_name(path: Path = ROUTES_PATH) -> dict[tuple[str, str | None], dict]:
    return {(t["name"], t["province_code"]): t for t in load_routes(path)["trails"].values()}


def route_for(name: str, province_code: str | None, path: Path = ROUTES_PATH) -> dict | None:
    return routes_by_name(path).get((name, province_code))


def validated_route(entry: dict | None) -> dict | None:
    """The entry's route when it passed scripts/route_lines.py validation
    (has a source record), else None: only these get a map, chart and GPX."""
    route = (entry or {}).get("route") or {}
    return route if route.get("geojson") and route.get("source") else None


def validated_network(entry: dict | None) -> dict | None:
    """A groomed ski trail network drawn as a network (route_lines.py
    network): its lines, trailhead, source, note and grooming report link.
    Never a route: no GPX, no elevation chart, no trail measures."""
    network = (entry or {}).get("network") or {}
    if not (network.get("geojson") and network.get("source")):
        return None
    return {**network, "features": network_features(network["geojson"])}


def map_source(entry: dict | None) -> dict | None:
    """The source record behind the trail's route-map image: the validated
    route's, else the network's."""
    drawn = validated_route(entry) or validated_network(entry)
    return drawn["source"] if drawn else None


def access_note(entry: dict | None) -> tuple[str | None, str | None]:
    """(trailhead name, note) when the trailhead has a written access note,
    e.g. Crypt Lake's boat landing; (None, None) otherwise. Only the note
    counts: trailhead_point.access is a mode or the route check's road lookup."""
    point = (entry or {}).get("trailhead_point")
    note = point.get("note") if isinstance(point, dict) else None
    if not isinstance(note, str) or not note.strip():
        return None, None
    name = point.get("name")
    return (name.strip() or None) if isinstance(name, str) else None, note.strip()

