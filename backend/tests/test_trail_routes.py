"""Trail route data: the routes file, the catalogue overlay, the DB sync and the route endpoint."""

import importlib.util
import json
from pathlib import Path

import pytest

from app import route_lines, trail_routes
from app.models.trail import Trail
from app.trail_catalog import sync_trails
from tests.test_trails import catalog, entry

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "trail_routes.py"
spec = importlib.util.spec_from_file_location("trail_routes_script", SCRIPT)
script = importlib.util.module_from_spec(spec)
spec.loader.exec_module(script)


def proposal(**overrides):
    """A built trail as scripts/trail_routes.py build writes it."""
    row = {
        "key": "rawson-lake-ab", "name": "Rawson Lake", "province_code": "AB", "rank": 1, "nights": 0,
        "notes": [], "flags": [], "choice_flags": [], "osm_ways": [123, 456], "osm_relations": [],
        "measured": {"distance_km": 7.9, "route_type": "out_and_back", "elevation_gain_m": 330,
                     "max_elevation_m": 2014, "trailhead_m": 1714},
        "final": {
            "distance_km": {"value": 7.9, "kind": "measured", "source": "OSM paths + NRCan MRDEM",
                            "published": {"value": 7.8, "url": "https://example.test/rawson"}},
            "route_type": {"value": "out_and_back", "kind": "measured", "source": "OSM paths + NRCan MRDEM"},
            "elevation_gain_m": {"value": 330, "kind": "measured", "source": "OSM paths + NRCan MRDEM"},
            "max_elevation_m": {"value": 2014, "kind": "measured", "source": "OSM paths + NRCan MRDEM"},
        },
        "geometry": [[50.6175, -115.1255], [50.5919, -115.1514]],
        "high_point": [50.5919, -115.1514, 2014],
        "profile": [[0.0, 1714], [3.9, 2014]],
    }
    row.update(overrides)
    return row


def test_route_entry_keeps_sources_and_route():
    route = script.route_entry(proposal())
    assert route["distance_km"] == 7.9 and route["elevation_gain_m"] == 330
    assert route["sources"]["distance_km"] == {
        "kind": "measured", "method": "OSM paths + NRCan MRDEM", "url": "https://www.openstreetmap.org/way/123",
        "published": {"value": 7.8, "url": "https://example.test/rawson"},
    }
    assert route["sources"]["max_elevation_m"]["elevation_url"].endswith("mrdem-30-dtm.tif")
    assert route["route"]["trailhead"] == [50.6175, -115.1255, 1714]
    assert route["route"]["profile"][-1] == [3.9, 2014]


def test_suspect_geometry_has_no_route_and_published_sources():
    suspect = proposal(
        choice_flags=["geometry doesn't match the published length; measured elevations not used"],
        final={"distance_km": {"value": 24.6, "kind": "published", "source": "https://example.test/park", "measured": 10.1},
               "route_type": {"value": "loop", "kind": "measured", "source": "OSM paths"}},
    )
    route = script.route_entry(suspect)
    assert route["route"] is None
    assert route["sources"]["distance_km"] == {"kind": "published", "url": "https://example.test/park", "measured": 10.1}
    assert "elevation_gain_m" not in route


def test_lake_ohara_description_mentions_the_road_walk():
    route = script.route_entry(proposal(key="elizabeth-parker-hut-lake-o-hara-bc"))
    assert "11 km road" in route["description"]


def test_catalogue_sync_overlays_route_measures(db):
    routes = {("Trail 001", "AB"): {"distance_km": 12.3, "route_type": "loop", "elevation_gain_m": 640,
                                    "max_elevation_m": 2410, "description": "Updated."}}
    sync_trails(db, catalog([entry(1), entry(2)]), countries=("CA",), limit=100, routes=routes)
    one = db.query(Trail).filter_by(name="Trail 001").one()
    two = db.query(Trail).filter_by(name="Trail 002").one()
    assert (float(one.distance_km), one.route_type, one.elevation_gain_m, one.max_elevation_m) == (12.3, "loop", 640, 2410)
    assert one.description == "Updated."
    assert two.elevation_gain_m == 500  # untouched: no route entry


def test_sync_db_updates_matches_only_and_never_retires(db):
    sync_trails(db, catalog([entry(1), entry(2)]), countries=("CA",), limit=100)
    trails = {"a": {"name": "Trail 001", "province_code": "AB", "distance_km": 9.4, "route_type": "out_and_back",
                    "elevation_gain_m": 777, "max_elevation_m": 2222},
              "b": {"name": "Not In The Database", "province_code": "AB", "distance_km": 1.0}}
    changed = script.sync_db(db, trails)
    assert [name for name, _ in changed] == ["Trail 001"]
    assert db.query(Trail).filter(Trail.retired_at.isnot(None)).count() == 0
    again = script.sync_db(db, trails)
    assert again == []  # idempotent


NETWORK = {
    "label": "Ski trail network",
    "geojson": route_lines.to_network_geojson(route_lines.mark_major([
        route_lines.network_feature({"piste:name": "Olympic", "piste:difficulty": "easy", "piste:lit": "yes"},
                                    [[51.09, -115.385], [51.10, -115.39]]),
        route_lines.network_feature({"name": "Bruin", "piste:difficulty": "advanced"},
                                    [[51.10, -115.39], [51.11, -115.395]]),
    ], min_km=1.0), 0),
    "context": {"lodge": {"name": "Day Lodge", "at": [51.0902, -115.3854], "ref": "way/360559335"}},
    "trailhead": [51.09, -115.385],
    "length_km": 65.4,
    "note": "Trail layout from OpenStreetMap; not official grooming status. "
            "Check the Nordic Centre's grooming report before you go.",
    "report_url": "https://www.nordic-pulse.com/ski-areas/CA/AB/Canmore-Nordic-Centre",
    "report_label": "Canmore Nordic Centre grooming report",
    "checked_on": "2026-12-11",
    "source": {"kind": "osm_network", **route_lines.SOURCES["osm_network"]},
}


@pytest.fixture
def routes_file(tmp_path, monkeypatch):
    path = tmp_path / "trail_routes.json"
    validated = script.route_entry(proposal(name="Trail 001"))
    line = validated["route"].pop("line")
    validated["route"].update(geojson=route_lines.to_geojson(line, 0), source=route_lines.SOURCES["parks_canada"],
                              elevation_source=route_lines.ELEVATION_SOURCE, checked_on="2026-11-25",
                              route_type="out_and_back", hiked_km=9.4)
    validated["trailhead_point"] = {"lat": 50.6175, "lon": -115.1255, "name": "Crypt Landing",
                                    "note": "Reached by boat from Waterton townsite", "access": "boat"}
    # Measured in Phase 1 but never validated: keeps its measures, gets no map.
    unvalidated = script.route_entry(proposal(name="Trail 003"))
    # A ski trail network: drawn as a network, never as a route.
    network = {"name": "Trail 004", "province_code": "AB", "trailhead_point": {"lat": 51.09, "lon": -115.385},
               "network": NETWORK}
    path.write_text(json.dumps({"meta": {}, "trails": {"x": validated, "y": unvalidated, "n": network}}),
                    encoding="utf-8")
    trail_routes.load_routes.cache_clear()
    trail_routes.routes_by_name.cache_clear()
    original = trail_routes.route_for
    monkeypatch.setattr("app.routers.trails.route_for", lambda name, province: original(name, province, path))
    yield path
    trail_routes.load_routes.cache_clear()
    trail_routes.routes_by_name.cache_clear()


def test_route_endpoint(client, session_factory, routes_file):
    session = session_factory()
    sync_trails(session, catalog([entry(1), entry(2)]), countries=("CA",), limit=100)
    session.commit()
    measured = session.query(Trail).filter_by(name="Trail 001").one().id
    other = session.query(Trail).filter_by(name="Trail 002").one().id
    session.close()

    body = client.get(f"/api/trails/{measured}/route").json()
    assert body["line"][0] == [50.6175, -115.1255]
    assert body["high_point"] == [50.5919, -115.1514, 2014]
    assert body["sources"]["distance_km"]["kind"] == "measured"
    assert body["route_source"]["licence"] == "Open Government Licence – Canada"
    assert body["route_source"]["attribution"].startswith("Contains information licensed")
    assert body["checked_on"] == "2026-11-25" and body["gpx"] is True
    assert body["trailhead_name"] == "Crypt Landing"
    assert body["trailhead_note"] == "Reached by boat from Waterton townsite"

    empty = client.get(f"/api/trails/{other}/route").json()
    assert empty["line"] is None and empty["profile"] == [] and empty["sources"] == {} and empty["gpx"] is False
    assert empty["trailhead_note"] is None
    assert client.get("/api/trails/00000000-0000-0000-0000-000000000000/route").status_code == 404


def test_unvalidated_route_has_no_line_but_keeps_its_sources(client, session_factory, routes_file):
    session = session_factory()
    sync_trails(session, catalog([entry(1), entry(2), entry(3)]), countries=("CA",), limit=100)
    session.commit()
    third = session.query(Trail).filter_by(name="Trail 003").one().id
    session.close()
    body = client.get(f"/api/trails/{third}/route").json()
    assert body["line"] is None and body["profile"] == [] and body["gpx"] is False
    assert body["sources"]["distance_km"]["kind"] == "measured"
    assert client.get(f"/api/trails/{third}/route.gpx").status_code == 404


def test_gpx_download(client, session_factory, routes_file):
    import xml.etree.ElementTree as ET

    session = session_factory()
    sync_trails(session, catalog([entry(1)]), countries=("CA",), limit=100)
    session.commit()
    trail = session.query(Trail).filter_by(name="Trail 001").one()
    trail_id, slug = trail.id, trail.slug
    session.close()
    response = client.get(f"/api/trails/{trail_id}/route.gpx")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/gpx+xml")
    assert f'filename="{slug}.gpx"' in response.headers["content-disposition"]
    root = ET.fromstring(response.text)
    ns = {"g": "http://www.topografix.com/GPX/1/1"}
    assert root.find(".//g:trk/g:name", ns).text == "Trail 001"
    assert len(root.findall(".//g:trkpt", ns)) >= 2
    assert "For planning only. Carry a map and check conditions." in response.text
    assert "Open Government Licence – Canada" in response.text


def test_grouse_grind_description_uses_the_official_length():
    route = script.route_entry(proposal(key="grouse-grind-bc"))
    assert "2.5 km" in route["description"]


def test_unsourced_values_are_noted_not_overwritten():
    route = script.route_entry(proposal(key="sunshine-coast-trail-bc", final={
        "distance_km": {"value": 180.0, "kind": "published", "source": "https://sunshinecoasttrail.com/"}}))
    assert route["unsourced"]["fields"] == ["elevation_gain_m", "max_elevation_m"]
    assert "elevation_gain_m" not in route  # the catalogue's old value stays in place


def test_trailhead_comes_from_the_route_start_not_high_point_minus_gain():
    """East Coast Trail climbs 8477 m in total but tops out at 253 m: high -
    gain would put the trailhead 8 km below sea level. The route's own start
    point (Fort Amherst, 9 m) is what the forecast uses."""
    from app.routers.trails import route_trailhead

    trail = Trail(name="East Coast Trail", province_code="NL")
    entry = trail_routes.route_for("East Coast Trail", "NL")
    assert entry["max_elevation_m"] - entry["elevation_gain_m"] < 0  # the old formula's failure
    trailhead = route_trailhead(trail)
    assert trailhead is not None
    assert (round(trailhead.latitude, 3), round(trailhead.longitude, 3)) == (47.544, -52.918)
    assert trailhead.elevation_m == 9
    assert 0 <= trailhead.elevation_m <= entry["max_elevation_m"]


def test_trailhead_is_none_without_a_mapped_route():
    from app.routers.trails import route_trailhead

    assert route_trailhead(Trail(name="Not A Real Trail", province_code="AB")) is None


def test_access_note_only_from_a_written_note():
    note = trail_routes.access_note
    assert note({"trailhead_point": {"name": "Crypt Landing", "note": " Reached by boat "}}) == ("Crypt Landing", "Reached by boat")
    assert note({"trailhead_point": {"note": "Reached by boat"}}) == (None, "Reached by boat")
    # The road lookup or a bare mode isn't a note.
    assert note({"trailhead_point": {"name": "Lot", "access": {"near": "parking", "dist_m": 40}}}) == (None, None)
    assert note({"trailhead_point": {"access": "boat"}}) == (None, None)
    assert note({"trailhead_point": {"note": "  "}}) == (None, None)
    assert note(None) == (None, None)


def test_a_ski_network_is_served_as_a_network_never_a_route(client, session_factory, routes_file):
    session = session_factory()
    sync_trails(session, catalog([entry(1), entry(2), entry(3), entry(4)]), countries=("CA",), limit=100)
    session.commit()
    trail = session.query(Trail).filter_by(name="Trail 004").one().id
    session.close()
    body = client.get(f"/api/trails/{trail}/route").json()
    assert body["line"] is None and body["profile"] == [] and body["gpx"] is False
    assert body["network"]["label"] == "Ski trail network"
    olympic, bruin = body["network"]["trails"]
    assert olympic == {"name": "Olympic", "difficulty": "easy", "lit": True, "major": True,
                       "line": [[51.09, -115.385], [51.1, -115.39]]}
    assert (bruin["name"], bruin["difficulty"], bruin["lit"], bruin["major"]) == ("Bruin", "difficult", False, True)
    assert body["network"]["lodge"] == {"name": "Day Lodge", "at": [51.0902, -115.3854]}
    assert body["network"]["note"].startswith("Trail layout from OpenStreetMap; not official grooming status.")
    assert body["network"]["report_url"].startswith("https://www.nordic-pulse.com/")
    assert body["route_source"]["attribution"] == "© OpenStreetMap contributors"
    assert body["route_source"]["licence"] == "Open Database License (ODbL) 1.0"
    assert client.get(f"/api/trails/{trail}/route.gpx").status_code == 404



def test_a_network_map_is_flagged_so_the_page_can_open_it_full_screen(monkeypatch, routes_file):
    from app.schemas.trail import TrailRouteMapOut

    original = trail_routes.route_for
    monkeypatch.setattr(trail_routes, "route_for", lambda name, province: original(name, province, routes_file))

    def flagged(name: str) -> bool:
        from app.schemas.trail import TrailListItemOut

        fields = {k: None for k, f in TrailListItemOut.model_fields.items() if not f.is_required()}
        trail = TrailListItemOut.model_construct(**{**fields, "name": name, "province_code": "AB"})
        trail.route_map = TrailRouteMapOut(hero_url="h", thumb_url="t", width=1600, height=1000)
        return trail._route_map_credit().route_map.network

    assert flagged("Trail 004") is True
    assert flagged("Trail 001") is False
