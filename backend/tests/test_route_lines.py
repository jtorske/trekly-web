"""Validation rules, trailhead choice and outputs for route lines (app/route_lines.py)."""

import xml.etree.ElementTree as ET

import pytest

from app import route_geometry as g
from app import route_lines as rl

START = (51.0, -116.0)


def line_north(km, start=START, n=50):
    """A straight line north from start, km long."""
    dlat = km / 111.195
    return [(start[0] + dlat * i / n, start[1]) for i in range(n + 1)]


def loop(km, start=START):
    side = km / 4 / 111.195
    k = 1 / 0.6293  # cos(51°)
    return [start, (start[0] + side, start[1]), (start[0] + side, start[1] + side * k),
            (start[0], start[1] + side * k), start]


# ---------------------------------------------------------------- names

@pytest.mark.parametrize("candidate,names,expected", [
    ("Lake Agnes", ["Lake Agnes Tea House"], True),
    ("Lake Agnes Trail", ["Lake Agnes Tea House"], True),
    ("Plain of Six Glaciers", ["Plain of Six Glaciers"], True),
    ("Lake Louise Lakeshore", ["Lake Agnes Tea House"], False),
    ("Trail", ["Lake Agnes Tea House"], False),
    ("Sentier des Crêtes", ["Sentier des Cretes"], True),
    (None, ["Anything"], False),
])
def test_name_matches(candidate, names, expected):
    assert rl.name_matches(candidate, names) is expected


def test_generic_words_dont_match_trailheads():
    assert rl.name_matches_any("Lake Agnes Trailhead", ["Lake Agnes Tea House"])
    assert not rl.name_matches_any("Lake Louise Trailhead", ["Lake Agnes Tea House"])


# ---------------------------------------------------------------- trailhead

def feature(kind, at, name=None, id_="node/1"):
    tags = {"highway": "trailhead"} if kind == "trailhead" else {"amenity": "parking"}
    if name:
        tags["name"] = name
    return {"id": id_, "tags": tags, "at": list(at)}


def offset(m_north, m_east=0.0, start=START):
    return (start[0] + m_north / 111195, start[1] + m_east / (111195 * 0.6293))


def test_named_trailhead_wins_over_a_nearer_unnamed_one():
    feats = [feature("trailhead", offset(50), id_="node/near"),
             feature("trailhead", offset(900), "Lake Agnes Trailhead", "node/named")]
    th = rl.pick_trailhead(START, feats, ["Lake Agnes Tea House"])
    assert th["ref"] == "node/named" and not th["weak"]


def test_nearest_trailhead_then_parking_then_anchor():
    assert rl.pick_trailhead(START, [feature("trailhead", offset(400))], ["X"])["source"].startswith("OSM trailhead")
    assert rl.pick_trailhead(START, [feature("trailhead", offset(700))], ["X"])["weak"]
    cars = [feature("parking", offset(300), "Upper Lot")]
    assert rl.pick_trailhead(START, cars, ["X"])["source"].startswith("OSM car park")
    unnamed_car = [feature("parking", offset(100))]
    assert rl.pick_trailhead(START, unnamed_car, ["X"])["weak"]


def test_catalogue_start_used_only_when_close_to_the_anchor():
    th = rl.pick_trailhead(START, [], ["X"], catalogue=offset(200), catalogue_is_start=True)
    assert th["source"] == "catalogue start point"
    assert rl.pick_trailhead(START, [], ["X"], catalogue=offset(200), catalogue_is_start=False)["weak"]
    assert rl.pick_trailhead(START, [], ["X"], catalogue=offset(800), catalogue_is_start=True)["weak"]


# ---------------------------------------------------------------- validation

def test_out_and_back_within_15_percent_passes():
    check = rl.check_line(line_north(3.3), "out_and_back", START, 7.0, "osm_routing")
    assert check["passed"] and check["distance_verified"]
    assert check["hiked_km"] == pytest.approx(6.6, abs=0.05)


def test_contradicting_length_fails_for_every_source():
    for source in rl.SOURCES:
        check = rl.check_line(line_north(2.5), "out_and_back", START, 7.0, source)
        assert not check["passed"]
        assert "published 7 km" in check["reasons"][0]


def test_start_more_than_300_m_from_trailhead_fails():
    check = rl.check_line(line_north(3.5), "out_and_back", offset(-350), 7.0, "parks_canada")
    assert not check["passed"] and any("from the trailhead" in r for r in check["reasons"])
    assert rl.check_line(line_north(3.5), "out_and_back", offset(-250), 7.0, "parks_canada")["passed"]


def test_loop_must_close():
    closed = rl.check_line(loop(8), "loop", START, 8.0, "osm_relation")
    assert closed["passed"]
    open_loop = loop(8)[:-1] + [offset(400)]
    check = rl.check_line(open_loop, "loop", START, 8.0, "osm_relation")
    assert any("doesn't close" in r for r in check["reasons"])


def test_missing_distance_passes_only_for_named_sources_and_is_unverified():
    for source in rl.NAMED_SOURCES:
        check = rl.check_line(line_north(3), "out_and_back", START, None, source)
        assert check["passed"] and check["distance_verified"] is False
    routed = rl.check_line(line_north(3), "out_and_back", START, None, "osm_routing")
    assert not routed["passed"] and "needs one" in routed["reasons"][0]


def test_gain_flag_over_20_percent():
    assert rl.gain_flag(500, 450) is None
    assert "off" in rl.gain_flag(600, 450)
    assert rl.gain_flag(600, None) is None


# ---------------------------------------------------------------- outputs

def test_geojson_round_trip_is_lon_lat_and_simplified():
    pts = line_north(2, n=200)
    gj = rl.to_geojson(pts)
    assert gj["type"] == "LineString"
    assert gj["coordinates"][0] == [round(START[1], 5), round(START[0], 5)]
    assert len(gj["coordinates"]) < 10  # a straight line simplifies to its ends
    back = rl.line_of(gj)
    assert back[0] == [round(START[0], 5), round(START[1], 5)]
    assert g.path_length_m(back) == pytest.approx(2000, rel=0.01)


def test_every_source_has_licence_and_attribution():
    for key, s in rl.SOURCES.items():
        assert s["licence"] and s["licence_url"].startswith("https://") and s["attribution"], key
    for key in rl.OFFICIAL:
        assert rl.SOURCES[key]["attribution"].startswith("Contains information licensed under the Open Government Licence")


def test_gpx_is_valid_and_carries_the_planning_note():
    text = rl.gpx("Lake <Agnes>", [[51.0, -116.0], [51.01, -116.0]], ["© OpenStreetMap contributors"], [1700, 1750])
    root = ET.fromstring(text)
    ns = {"g": "http://www.topografix.com/GPX/1/1"}
    pts = root.findall(".//g:trkpt", ns)
    assert len(pts) == 2 and pts[1].find("g:ele", ns).text == "1750"
    assert root.find(".//g:trk/g:name", ns).text == "Lake <Agnes>"
    assert rl.GPX_NOTE in text


def test_unverified_named_line_must_agree_with_the_page_distance():
    assert rl.check_line(line_north(3), "out_and_back", START, None, "ontario", page_km=6.5)["passed"]
    check = rl.check_line(line_north(3), "out_and_back", START, None, "ontario", page_km=20)
    assert not check["passed"] and "shown on the trail page" in check["reasons"][0]
    # A published figure takes over: the page distance isn't checked again.
    assert rl.check_line(line_north(3), "out_and_back", START, 6.2, "ontario", page_km=20)["passed"]


def test_missing_distance_is_its_own_category_not_a_contradiction():
    only_distance = [{"source": "osm_routing", "hiked_km": 8.0, "reasons": [rl.NEEDS_DISTANCE_REASON]}]
    assert rl.category("fail", only_distance) == "awaiting_distance"
    contradicts = [{"source": "osm_routing", "hiked_km": 1.9, "reasons": ["length 1.9 km vs published 2.5 km (24% off)"]}]
    assert rl.category("fail", contradicts) == "contradicts"
    # Missing distance plus a contradiction with the page's distance is a contradiction.
    both = [{"source": "osm_routing", "hiked_km": 15.7,
             "reasons": [rl.NEEDS_DISTANCE_REASON, "length 15.7 km vs 8.1 km shown on the trail page (94% off)"]}]
    assert rl.category("fail", both) == "contradicts"
    start = [{"source": "parks_canada", "hiked_km": 3, "reasons": ["starts 562 m from the trailhead"]}]
    assert rl.category("fail", start) == "trailhead"
    weak = [{"source": "osm_routing", "hiked_km": 3, "reasons": [rl.WEAK_TRAILHEAD_REASON]}]
    assert rl.category("fail", weak) == "weak_trailhead"
    assert rl.category("fail", [{"source": "osm_relation", "reasons": ["relation has a gap"]}]) == "no_line"
    assert rl.category("keep_pending", only_distance) == "keep_pending"


def test_boat_access_trailhead_is_fixed_with_its_note():
    th = rl.fixed_trailhead({"lat": 49.0312109, "lon": -113.8943941, "source": "OSM pier (Crypt Landing dock)",
                             "ref": "way/185604531", "name": "Crypt Landing",
                             "note": "Reached by boat from Waterton townsite", "access": "boat"})
    assert th["weak"] is False and th["access"] == "boat" and th["note"].startswith("Reached by boat")
    with pytest.raises(ValueError):
        rl.fixed_trailhead({"lat": 1, "lon": 2, "source": "x"})


def test_network_features_carry_difficulty_lighting_and_main_trails():
    long_way = [[51.0, -115.0], [51.03, -115.0]]  # about 3.3 km
    short = [[51.0, -115.0], [51.001, -115.0]]
    feats = rl.mark_major([
        rl.network_feature({"piste:name": "Olympic", "name": "Summer name", "piste:difficulty": "novice",
                            "piste:lit": "yes"}, long_way),
        rl.network_feature({"name": "Spur", "piste:difficulty": "expert"}, short),
        rl.network_feature({"piste:difficulty": "weird"}, short),
    ])
    assert [(f["name"], f["difficulty"], f["lit"], f["major"]) for f in feats] == [
        ("Olympic", "easy", True, True), ("Spur", "difficult", False, False), (None, "unknown", False, False)]
    back = rl.network_features(rl.to_network_geojson(feats, 0))
    assert [b["name"] for b in back] == ["Olympic", "Spur", None]
    assert back[0]["line"] == [[51.0, -115.0], [51.03, -115.0]]
