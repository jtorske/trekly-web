"""scripts/route_maps.py without the network: framing, hashing, upload plan."""

import importlib.util
import json
import uuid
from pathlib import Path

import numpy as np

from app.models.trail import Trail
from app.models.trail_photo import TrailPhoto, TrailRouteMap

_spec = importlib.util.spec_from_file_location(
    "route_maps", Path(__file__).resolve().parent.parent / "scripts" / "route_maps.py"
)
maps = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(maps)

ROUTE = {"line": [[51.0, -116.0], [51.05, -116.02], [51.1, -116.0]],
         "trailhead": [51.0, -116.0, 1500], "high_point": [51.1, -116.0, 2400]}


def test_the_route_fits_its_box_in_every_size():
    # Metres in a projected CRS: a 9 km x 3 km route.
    line = np.array([[0.0, 0.0], [3000.0, 4000.0], [0.0, 9000.0]])
    for variant, size in (("hero", maps.HERO), ("thumb", maps.THUMB)):
        bounds, mpp = maps.frame(line, size, maps.ROUTE_BOX[variant])
        px = np.array(maps.to_pixels(line, bounds, mpp, 1))
        x0, y0, x1, y1 = maps.ROUTE_BOX[variant]
        w, h = size
        assert px[:, 0].min() >= x0 * w - 1 and px[:, 0].max() <= x1 * w + 1
        assert px[:, 1].min() >= y0 * h - 1 and px[:, 1].max() <= y1 * h + 1


def test_short_routes_still_show_country_around_them():
    line = np.array([[0.0, 0.0], [200.0, 100.0]])
    bounds, _ = maps.frame(line, maps.HERO, maps.ROUTE_BOX["hero"])
    assert bounds[2] - bounds[0] >= maps.MIN_SPAN_M


def test_the_hash_changes_with_the_route_only():
    same = maps.route_hash({**ROUTE, "profile": [[0, 1500]]})
    assert maps.route_hash(ROUTE) == same and len(same) == 12
    moved = {**ROUTE, "line": ROUTE["line"] + [[51.2, -116.1]]}
    assert maps.route_hash(moved) != same


def test_contour_interval_keeps_the_map_readable():
    assert maps.contour_interval(150) == 5
    assert maps.contour_interval(900) == 25
    assert maps.contour_interval(2500) == 100


def test_upload_plan_says_what_is_new_redrawn_unchanged_and_shown(session_factory):
    session = session_factory()
    a = Trail(name="A", region="R, AB", country_code="CA", province_code="AB", terrain_difficulty="easy")
    b = Trail(name="B", region="R, AB", country_code="CA", province_code="AB", terrain_difficulty="easy")
    c = Trail(name="C", region="R, AB", country_code="CA", province_code="AB", terrain_difficulty="easy")
    session.add_all([a, b, c])
    session.flush()
    session.add(TrailRouteMap(trail_id=b.id, hero_path=f"{b.id}/route-map-aaaaaaaaaaaa-hero.webp",
                              thumb_path=f"{b.id}/route-map-aaaaaaaaaaaa-thumb.webp", hero_width=1600,
                              hero_height=1000, route_hash="aaaaaaaaaaaa"))
    session.add(TrailRouteMap(trail_id=c.id, hero_path=f"{c.id}/route-map-cccccccccccc-hero.webp",
                              thumb_path=f"{c.id}/route-map-cccccccccccc-thumb.webp", hero_width=1600,
                              hero_height=1000, route_hash="cccccccccccc"))
    session.add(TrailPhoto(trail_id=c.id, source="commons", photographer="P", license="CC BY 2.0",
                           source_url="https://commons.wikimedia.org/wiki/File:X.jpg",
                           hero_path=f"{c.id}/{uuid.uuid4()}-hero.webp", thumb_path=f"{c.id}/{uuid.uuid4()}-thumb.webp",
                           hero_width=1600, hero_height=1000, approved_by=uuid.uuid4()))
    session.commit()
    entry = lambda name, digest: {"name": name, "province_code": "AB", "hash": digest}  # noqa: E731
    plan = maps.plan_upload(session, {"a": entry("A", "111111111111"), "b": entry("B", "bbbbbbbbbbbb"),
                                      "c": entry("C", "cccccccccccc"), "z": entry("Gone", "000000000000")},
                            drawable={"a", "b", "c", "z"})
    assert [t.name for t, *_ in plan["new"]] == ["A"]
    assert [t.name for t, *_ in plan["changed"]] == ["B"]
    assert [t.name for t, *_ in plan["unchanged"]] == ["C"]
    assert plan["unmatched"] == ["Gone"]
    # C has a photo, so its map waits in the wings.
    assert plan["shown"] == ["A", "B"]
    session.close()


def test_a_map_whose_route_failed_validation_is_taken_down(session_factory):
    session = session_factory()
    a = Trail(name="A", region="R, AB", country_code="CA", province_code="AB", terrain_difficulty="easy")
    b = Trail(name="B", region="R, AB", country_code="CA", province_code="AB", terrain_difficulty="easy")
    session.add_all([a, b])
    session.flush()
    for t in (a, b):
        session.add(TrailRouteMap(trail_id=t.id, hero_path=f"{t.id}/route-map-aaaaaaaaaaaa-hero.webp",
                                  thumb_path=f"{t.id}/route-map-aaaaaaaaaaaa-thumb.webp", hero_width=1600,
                                  hero_height=1000, route_hash="aaaaaaaaaaaa"))
    session.commit()
    entry = {"name": "A", "province_code": "AB", "hash": "aaaaaaaaaaaa"}
    # B's route no longer validates; a stale manifest entry for it is ignored.
    plan = maps.plan_upload(session, {"a": entry, "b": {**entry, "name": "B"}}, drawable={"a"})
    assert [t.name for t, *_ in plan["unchanged"]] == ["A"]
    assert [t.name for t, _ in plan["removed"]] == ["B"]
    assert maps.old_files(plan["removed"][0][1])[-1].endswith("-aaaaaaaaaaaa-medium.webp")
    session.close()


def test_only_validated_routes_are_drawable(tmp_path):
    from app import route_lines as rl

    line = [[51.0, -116.0], [51.05, -116.02], [51.1, -116.0]]
    data = {"meta": {}, "trails": {
        "ok": {"name": "Ok", "province_code": "AB",
               "route": {"geojson": rl.to_geojson(line, 0), "source": rl.SOURCES["parks_canada"]}},
        "old": {"name": "Old", "province_code": "AB", "route": {"line": line}},
        "none": {"name": "None", "province_code": "AB", "route": {}},
    }}
    path = tmp_path / "routes.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    drawable = maps.drawable_routes(path)
    assert [t["key"] for t in drawable] == ["ok"]
    assert drawable[0]["route"]["line"][0] == [51.0, -116.0]


def test_a_ski_network_is_drawable_as_lines_with_only_a_trailhead(tmp_path):
    from app import route_lines as rl

    parts = [[[51.0, -116.0], [51.01, -116.0]], [[51.01, -116.0], [51.02, -116.01]]]
    feats = rl.mark_major([rl.network_feature({"piste:difficulty": d}, p) for d, p in zip(("easy", "advanced"), parts)])
    data = {"meta": {}, "trails": {"net": {"name": "Net", "province_code": "AB", "route": {}, "network": {
        "geojson": rl.to_network_geojson(feats, 0), "source": rl.SOURCES["osm_network"], "trailhead": [51.0, -116.0],
        "context": {"lodge": {"name": "Day Lodge", "at": [51.0, -116.0]}}}}}}
    path = tmp_path / "routes.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    [net] = maps.drawable_routes(path)
    assert [f["line"] for f in net["route"]["features"]] == parts
    assert [f["difficulty"] for f in net["route"]["features"]] == ["easy", "difficult"]
    assert net["route"]["context"]["lodge"]["name"] == "Day Lodge" and "high_point" not in net["route"]
    single = {"line": [p for part in parts for p in part], "trailhead": [51.0, -116.0]}
    assert maps.route_hash(net["route"]) != maps.route_hash(single)


def test_network_view_turns_a_long_network_to_fill_the_frame():
    import math

    import numpy as np

    # A strip 6 km north-south and 300 m wide: turned well away from north-up.
    pts = np.array([[x, y] for y in range(0, 6000, 100) for x in (0, 300)], dtype=float)
    phi, mpp, _, _ = maps.network_view(pts, maps.HERO, maps.NETWORK_BOX["hero"])
    assert abs(math.degrees(phi)) >= 45
    upright = 6000 / ((maps.NETWORK_BOX["hero"][3] - maps.NETWORK_BOX["hero"][1]) * maps.HERO[1])
    assert mpp < upright / 2  # fills the frame far better than north-up


class _Storage:
    def __init__(self):
        self.uploaded = []

    def upload(self, path, data, upsert=False):
        self.uploaded.append(path)


def test_winter_only_upload_adds_winter_copies_and_changes_nothing_else(session_factory, tmp_path):
    session = session_factory()
    a = Trail(name="A", region="R, AB", country_code="CA", province_code="AB", terrain_difficulty="easy")
    b = Trail(name="B", region="R, AB", country_code="CA", province_code="AB", terrain_difficulty="easy")
    c = Trail(name="C", region="R, AB", country_code="CA", province_code="AB", terrain_difficulty="easy")
    session.add_all([a, b, c])
    session.flush()
    for t in (a, b, c):
        session.add(TrailRouteMap(trail_id=t.id, hero_path=f"{t.id}/route-map-aaaaaaaaaaaa-hero.webp",
                                  thumb_path=f"{t.id}/route-map-aaaaaaaaaaaa-thumb.webp", hero_width=1600,
                                  hero_height=1000, route_hash="aaaaaaaaaaaa"))
    session.commit()
    for v in ("hero", "medium", "thumb"):
        (tmp_path / f"a-winter-{v}.webp").write_bytes(b"x")
    winter = {v: f"a-winter-{v}.webp" for v in ("hero", "medium", "thumb")}
    manifest = {
        "a": {"name": "A", "province_code": "AB", "hash": "aaaaaaaaaaaa", "winter": winter},
        "b": {"name": "B", "province_code": "AB", "hash": "bbbbbbbbbbbb", "winter": winter},  # redrawn: needs a full upload
        # C isn't in this (partial) manifest: a normal upload would take its map down; this one mustn't.
    }
    storage = _Storage()
    assert maps.winter_only_upload(session, storage, tmp_path, manifest, dry_run=False) == 0
    rows = {r.trail_id: r for r in session.query(TrailRouteMap).all()}
    assert len(rows) == 3
    assert rows[a.id].has_winter and not rows[b.id].has_winter and not rows[c.id].has_winter
    assert rows[b.id].route_hash == "aaaaaaaaaaaa"
    assert sorted(storage.uploaded) == sorted(maps.winter_paths(rows[a.id].hero_path).values())
    assert all("-winter-" in path for path in storage.uploaded)
    session.close()


def test_the_api_offers_winter_map_urls_only_when_drawn():
    from app.schemas.trail import TrailRouteMapOut

    row = TrailRouteMap(trail_id=uuid.uuid4(), hero_path="t/route-map-aaaaaaaaaaaa-hero.webp",
                        thumb_path="t/route-map-aaaaaaaaaaaa-thumb.webp", hero_width=1600, hero_height=1000,
                        route_hash="aaaaaaaaaaaa", has_winter=False)
    assert TrailRouteMapOut.model_validate(row).winter_hero_url is None
    row.has_winter = True
    out = TrailRouteMapOut.model_validate(row)
    assert out.winter_hero_url.endswith("t/route-map-aaaaaaaaaaaa-winter-hero.webp")
    assert out.winter_medium_url.endswith("-winter-medium.webp")
    assert out.winter_thumb_url.endswith("-winter-thumb.webp")


def test_the_winter_style_is_the_theme_navy_with_a_white_route():
    pal = maps.PALETTES["winter"]
    assert pal["paper"] == (15, 29, 51) and pal["core"] == (238, 243, 248) and pal["peak"] == (240, 138, 60)
    assert pal["minor_a"] == 0.11
