"""The winter photo slot: winter-listed trails only, separate from the main
photo, shown in winter mode only (the frontend picks it; the API carries both)."""

import importlib.util
import json
import uuid
from pathlib import Path

import pytest

from app.main import app
from app.models.trail import Trail
from app.models.trail_photo import TrailPhoto, TrailPhotoCandidates, TrailPhotoReview, TrailWinterPhoto
from app.routers import admin_trail_photos as admin
from tests.test_trail_photos import ADMIN, FakeStorage, candidate, jpeg

SCRIPTS = Path(__file__).resolve().parent.parent / "scripts"


def _script(name):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


loader = _script("load_photo_candidates")
prune = _script("prune_photo_candidates")
search = _script("find_trail_photos")


@pytest.fixture
def trails(session_factory, client):
    session = session_factory()
    rows = [
        Trail(name="Lake Agnes Tea House", region="Banff National Park, AB", country_code="CA", province_code="AB",
              terrain_difficulty="easy", typical_duration_nights=0, popularity_rank=1),
        Trail(name="Tunnel Mountain", region="Banff National Park, AB", country_code="CA", province_code="AB",
              terrain_difficulty="easy", typical_duration_nights=0, popularity_rank=2,
              winter_activities=["winter_hike"]),
    ]
    session.add_all(rows)
    session.commit()
    ids = {"agnes": str(rows[0].id), "tunnel": str(rows[1].id), "tunnel_slug": rows[1].slug}
    session.close()
    return ids


def search_output(season, *names):
    return {"generated": "2026-12-01", "season": season, "trails": [
        {"name": name, "province_code": "AB", "destination": name, "best_confidence": "high",
         "default_choice": f"commons:{season}-{i}",
         "candidates": [candidate(f"commons:{season}-{i}", title=f"{name} in {season}.jpg")]}
        for i, name in enumerate(names)
    ]}


def load(session_factory, data):
    session = session_factory()
    plan = loader.plan_load(session, data)
    if not plan.problems:
        loader.apply_plan(session, plan)
    session.close()
    return plan


@pytest.fixture
def setup(session_factory, monkeypatch, trails):
    load(session_factory, search_output("summer", "Lake Agnes Tea House", "Tunnel Mountain"))
    load(session_factory, search_output("winter", "Tunnel Mountain"))
    monkeypatch.setenv("PHOTO_ADMIN_USER_IDS", str(ADMIN))
    monkeypatch.setenv("SUPABASE_URL", "https://test-project.supabase.co")
    storage = FakeStorage()
    app.dependency_overrides[admin.get_photo_storage] = lambda: storage
    app.dependency_overrides[admin.get_image_fetcher] = lambda: (lambda url: jpeg())
    return {"storage": storage, **trails}


BASE = "/api/admin/trail-photos"


# ---------------------------------------------------------------- loading

def test_winter_candidates_load_into_their_own_slot(setup, session_factory):
    session = session_factory()
    rows = {(str(r.trail_id), r.season): r for r in session.query(TrailPhotoCandidates).all()}
    session.close()
    assert set(rows) == {(setup["agnes"], "summer"), (setup["tunnel"], "summer"), (setup["tunnel"], "winter")}
    assert rows[(setup["tunnel"], "winter")].candidates[0]["id"] == "commons:winter-0"
    assert rows[(setup["tunnel"], "summer")].candidates[0]["id"] == "commons:summer-1"


def test_trails_not_listed_for_winter_get_no_winter_candidates(trails, session_factory):
    plan = load(session_factory, search_output("winter", "Lake Agnes Tea House"))
    assert any("not listed for winter use" in p for p in plan.problems)
    session = session_factory()
    assert session.query(TrailPhotoCandidates).count() == 0
    session.close()


# ---------------------------------------------------------------- review page

def test_review_list_has_a_labelled_winter_entry_for_winter_trails_only(client, auth_headers, setup):
    items = client.get(BASE, headers=auth_headers(ADMIN)).json()
    slots = [(item["trail"]["id"], item["season"]) for item in items]
    assert slots == [(setup["agnes"], "summer"), (setup["tunnel"], "summer"), (setup["tunnel"], "winter")]
    winter = items[2]
    assert winter["candidates"][0]["id"] == "commons:winter-0" and winter["current_photo"] is None


def test_approving_a_winter_photo_leaves_the_main_photo_alone(client, auth_headers, setup, session_factory):
    headers = auth_headers(ADMIN)
    tunnel = setup["tunnel"]
    main = client.post(f"{BASE}/{tunnel}/approve", headers=headers, json={"candidate_id": "commons:summer-1"})
    assert main.status_code == 200
    snow = client.post(f"{BASE}/{tunnel}/approve?season=winter", headers=headers, json={"candidate_id": "commons:winter-0"})
    assert snow.status_code == 200
    # A summer candidate can't be approved into the winter slot, nor the other way round.
    wrong = client.post(f"{BASE}/{tunnel}/approve?season=winter", headers=headers, json={"candidate_id": "commons:summer-1"})
    assert wrong.status_code == 404

    session = session_factory()
    photo, winter = session.get(TrailPhoto, uuid.UUID(tunnel)), session.get(TrailWinterPhoto, uuid.UUID(tunnel))
    assert photo.candidate_id == "commons:summer-1" and winter.candidate_id == "commons:winter-0"
    assert photo.hero_path != winter.hero_path
    reviews = {r.season: r.decision for r in session.query(TrailPhotoReview).all()}
    assert reviews == {"summer": "approved", "winter": "approved"}
    session.close()

    # The public API carries both; the frontend shows winter_photo in winter mode only.
    page = client.get(f"/api/trails/by-slug/{setup['tunnel_slug']}").json()
    assert page["photo"]["hero_url"] != page["winter_photo"]["hero_url"]
    assert page["winter_photo"]["hero_url"].endswith(winter.hero_path)

    # "No photo" in the winter slot removes only the winter photo.
    assert client.post(f"{BASE}/{tunnel}/reject?season=winter", headers=headers).status_code == 204
    session = session_factory()
    assert session.get(TrailWinterPhoto, uuid.UUID(tunnel)) is None
    assert session.get(TrailPhoto, uuid.UUID(tunnel)) is not None
    session.close()
    page = client.get(f"/api/trails/by-slug/{setup['tunnel_slug']}").json()
    assert page["winter_photo"] is None and page["photo"] is not None


@pytest.mark.parametrize("method, path, kwargs", [
    ("post", "approve", {"json": {"candidate_id": "commons:summer-0"}}),
    ("post", "reject", {}),
    ("put", "upload", {"content": jpeg(), "headers": {"Content-Type": "image/jpeg"}}),
])
def test_the_winter_slot_is_refused_for_trails_not_listed_for_winter(client, auth_headers, setup, method, path, kwargs):
    headers = {**auth_headers(ADMIN), **kwargs.pop("headers", {})}
    response = getattr(client, method)(f"{BASE}/{setup['agnes']}/{path}?season=winter", headers=headers, **kwargs)
    assert response.status_code == 422
    assert "winter" in response.json()["detail"]


def test_removing_the_winter_photo_keeps_the_main_photo_and_its_review(client, auth_headers, setup, session_factory):
    headers = auth_headers(ADMIN)
    tunnel = setup["tunnel"]
    client.post(f"{BASE}/{tunnel}/approve", headers=headers, json={"candidate_id": "commons:summer-1"})
    client.post(f"{BASE}/{tunnel}/approve?season=winter", headers=headers, json={"candidate_id": "commons:winter-0"})
    assert client.delete(f"{BASE}/{tunnel}/photo?season=winter", headers=headers).status_code == 204
    session = session_factory()
    assert session.get(TrailPhoto, uuid.UUID(tunnel)) is not None
    assert [r.season for r in session.query(TrailPhotoReview).all()] == ["summer"]
    session.close()


def test_the_winter_loader_skips_trails_that_already_have_a_winter_photo(client, auth_headers, setup, session_factory):
    client.post(f"{BASE}/{setup['tunnel']}/approve?season=winter", headers=auth_headers(ADMIN),
                json={"candidate_id": "commons:winter-0"})
    session = session_factory()
    plan = loader.plan_load(session, search_output("winter", "Tunnel Mountain"))
    assert plan.has_photo == ["Tunnel Mountain (AB)"] and not plan.rows
    # The main slot doesn't care about the winter photo.
    assert not loader.plan_load(session, search_output("summer", "Tunnel Mountain")).has_photo
    session.close()


# ---------------------------------------------------------------- clearing the queue

def test_prune_keeps_only_winter_candidates_of_winter_trails_and_backs_up_the_rest(setup, session_factory, tmp_path):
    session = session_factory()
    plan = prune.plan_prune(session)
    assert [(str(r.trail_id), r.season) for r in plan.keep] == [(setup["tunnel"], "winter")]
    assert sorted((str(r.trail_id), r.season) for r in plan.delete) == sorted(
        [(setup["agnes"], "summer"), (setup["tunnel"], "summer")])
    assert len(plan.undecided) == 2

    files = prune.backup_files(session, plan.delete, tmp_path / "pruned.json")
    for row in plan.delete:
        session.delete(row)
    session.commit()
    assert session.query(TrailPhotoCandidates).count() == 1
    session.close()

    # The backup reloads as it was.
    backup = json.loads(files["summer"].read_text(encoding="utf-8"))
    assert backup["season"] == "summer" and [t["name"] for t in backup["trails"]] == ["Lake Agnes Tea House", "Tunnel Mountain"]
    load(session_factory, backup)
    session = session_factory()
    assert session.query(TrailPhotoCandidates).count() == 3
    session.close()


# ---------------------------------------------------------------- the winter search

@pytest.mark.parametrize("title, taken, categories, reason", [
    ("Tunnel Mountain in winter.jpg", None, [], None),
    ("Frozen Vermilion Lakes.jpg", "2020-01-12 09:00:00", [], None),
    ("Banff.jpg", None, ["Tunnel Mountain in winter"], None),
    ("Raquette au lac.jpg", None, [], None),
    ("Tunnel Mountain.jpg", "2020-01-12", [], "doesn't say it shows snow or winter"),
    ("Snow-capped peaks over Banff.jpg", None, [], "doesn't say it shows snow or winter"),
    ("Tunnel Mountain winter.jpg", "2019-07-04 10:00", [], "taken in June to September"),
    ("Lake Louise snow.jpg", "Taken on 25 June 2012", [], "taken in June to September"),
    ("Lake Louise snow.jpg", "Taken on 14 January 2017, 15:33", [], None),
    ("Lake Louise snow.jpg", "September 3, 2015", [], "taken in June to September"),
    ("First snow and autumn larches.jpg", None, [], "says summer or autumn"),
])
def test_a_winter_candidate_must_say_it_shows_snow(title, taken, categories, reason):
    c = {"title": title, "description": "", "_categories": categories, "taken": taken}
    assert search.winter_rejection(c) == reason


def test_only_the_winter_listed_trails_are_searched():
    listed = search.winter_listed()
    assert len(listed) >= 59
    assert ("Tunnel Mountain", "AB") in listed and ("Lake Agnes Tea House", "AB") not in listed


def commons_page(pageid, title, lat, lon, taken=None):
    meta = {"Artist": {"value": "Someone"}, "LicenseShortName": {"value": "CC BY-SA 4.0"},
            "LicenseUrl": {"value": "https://creativecommons.org/licenses/by-sa/4.0"}}
    if taken:
        meta["DateTimeOriginal"] = {"value": taken}
    return {"pageid": pageid, "title": f"File:{title}", "coordinates": [{"lat": lat, "lon": lon}], "categories": [],
            "imageinfo": [{"mime": "image/jpeg", "url": f"https://upload.wikimedia.org/x/{pageid}.jpg",
                           "thumburl": f"https://upload.wikimedia.org/x/{pageid}-500.jpg", "width": 3000, "height": 2000,
                           "descriptionurl": f"https://commons.wikimedia.org/wiki/File:{pageid}", "extmetadata": meta}]}


def test_winter_search_keeps_snow_photos_of_the_trail_area_only(monkeypatch):
    trail = {"rank": 10, "name": "Tunnel Mountain", "region": "Banff National Park, AB", "province_code": "AB",
             "latitude": 51.18, "longitude": -115.56, "park_name": "Banff National Park"}
    pages = [
        commons_page(1, "Banff town in winter.jpg", 51.181, -115.561, "2021-02-01 10:00"),   # 100 m: kept
        commons_page(2, "Banff town winter view.jpg", 51.18, -115.56, "2021-07-01 10:00"),  # July: dropped
        commons_page(3, "Bow Valley summer.jpg", 51.18, -115.56),                            # summer: dropped
        commons_page(4, "Snowy Cascade Mountain.jpg", 51.25, -115.56),                       # ~8 km: park only, dropped
    ]
    monkeypatch.setattr(search, "commons_geosearch", lambda lat, lon, cache: {"query": {"pages": pages}})
    monkeypatch.setattr(search, "commons_text_search", lambda text, cache: None)
    monkeypatch.setattr(search, "commons_winter_search", lambda text, word, cache: None)
    monkeypatch.setattr(search, "commons_winter_categories", lambda text, cache: [])
    monkeypatch.setattr(search, "commons_place_category", lambda text, cache: None)
    monkeypatch.setattr(search, "wikipedia_geosearch", lambda *args, **kwargs: [])
    monkeypatch.setattr(search, "url_loads", lambda url: True)
    result = search.search_one(trail, Path("."), 5, None, 1600, winter=True)
    assert [c["id"] for c in result["candidates"]] == ["commons:1"]
    assert result["season"] == "winter"
    assert result["rejected"] == {
        "winter: taken in June to September": 1,
        "winter: says summer or autumn": 1,
        "winter: shows the park, not this trail's area": 1,
    }


# ---------------------------------------------------------------- wider winter search (Part 3)

def fake_commons(monkeypatch, pages):
    monkeypatch.setattr(search, "commons_geosearch", lambda lat, lon, cache: {"query": {"pages": pages}})
    monkeypatch.setattr(search, "commons_text_search", lambda text, cache: None)
    monkeypatch.setattr(search, "commons_winter_search", lambda text, word, cache: None)
    monkeypatch.setattr(search, "commons_winter_categories", lambda text, cache: [])
    monkeypatch.setattr(search, "commons_place_category", lambda text, cache: None)
    monkeypatch.setattr(search, "wikipedia_geosearch", lambda *args, **kwargs: [])
    monkeypatch.setattr(search, "url_loads", lambda url: True)


def test_a_winter_photo_1_to_3_km_off_must_name_the_trail(monkeypatch):
    """Bow Falls is 1.4 km from Tunnel Mountain's trail point, but it isn't Tunnel Mountain."""
    trail = {"rank": 10, "name": "Tunnel Mountain", "region": "Banff National Park, AB", "province_code": "AB",
             "latitude": 51.18, "longitude": -115.56, "park_name": "Banff National Park"}
    fake_commons(monkeypatch, [
        commons_page(1, "Bow Falls frozen.jpg", 51.1926, -115.56, "2014-02-01 10:00"),          # ~1.4 km, names nothing
        commons_page(2, "Tunnel Mountain summit in snow.jpg", 51.1926, -115.56, "2014-02-01"),  # ~1.4 km, names it
    ])
    result = search.search_one(trail, Path("."), 4, None, 1600, winter=["winter_hike"])
    assert [c["id"] for c in result["candidates"]] == ["commons:2"]
    best = result["candidates"][0]
    assert best["caption"] is None  # it shows the trail itself
    assert best["taken_on"] == "2014-02" and best["winter_evidence"] == 'says "snow"; taken in winter'


def test_a_generic_ski_network_may_show_its_park_named_and_captioned(monkeypatch):
    trail = {"rank": 143, "name": "Chignecto Ski Trails", "region": "Fundy National Park, NB", "province_code": "NB",
             "latitude": 45.6, "longitude": -65.0, "park_name": "Fundy National Park"}
    fake_commons(monkeypatch, [
        commons_page(1, "Fundy National Park in winter.jpg", 45.62, -65.0, "2018-02-16 08:00"),  # ~2 km, names the park
        commons_page(2, "Snowy coast.jpg", 45.62, -65.0, "2018-02-16 08:00"),                    # names nothing
        commons_page(3, "Molly Kool Centre in snow.jpg", 45.61, -65.0, "2014-02-01"),            # a building
    ])
    result = search.search_one(trail, Path("."), 4, None, 1600, winter=["xc_ski", "snowshoe"])
    assert result["generic_winter"] is True
    assert [c["id"] for c in result["candidates"]] == ["commons:1"]
    park = result["candidates"][0]
    assert park["confidence"] == "park" and park["caption"] == "Fundy National Park in winter"
    assert result["rejected"]["winter: park photo doesn't name the park"] == 1
    assert result["rejected"]["winter: a building or a link, not the place"] == 1


def test_park_photos_stay_out_for_a_trail_with_a_place_of_its_own(monkeypatch):
    trail = {"rank": 6, "name": "Jacques Lake", "region": "Jasper National Park, AB", "province_code": "AB",
             "latitude": 52.9, "longitude": -117.8, "park_name": "Jasper National Park"}
    fake_commons(monkeypatch, [commons_page(1, "Jasper National Park in winter.jpg", 52.95, -117.8, "2018-02-16")])
    result = search.search_one(trail, Path("."), 4, None, 1600, winter=["snowshoe"])
    assert result["candidates"] == [] and result["generic_winter"] is False


@pytest.mark.parametrize("name, activities, generic", [
    ("Chignecto Ski Trails", ["xc_ski", "snowshoe"], True),
    ("Cyprus Lake Ski Trail", ["xc_ski"], True),
    ("Great Divide (Lake Louise)", ["xc_ski"], True),
    ("Jacques Lake", ["snowshoe"], False),
    ("Moraine Lake Road", ["winter_hike", "snowshoe", "xc_ski"], False),
    ("Tunnel Mountain", [], False),
    ("Tunnel Mountain", True, False),
])
def test_which_trails_are_generic_ski_networks(name, activities, generic):
    assert search.is_generic_winter({"name": name}, activities) is generic


@pytest.mark.parametrize("candidate, caption", [
    ({"confidence": "high", "match": "Names Lake Louise"}, "Lake Louise in winter"),
    ({"confidence": "medium", "match": "Names Mirror Lake, near the trail"}, "Mirror Lake in winter"),
    ({"confidence": "high", "match": "Names Lake Louise Lakeshore"}, None),
    ({"confidence": "high", "match": "0.4 km from the route"}, None),
    ({"confidence": "park", "match": "Park: names the park"}, "Banff National Park in winter"),
])
def test_a_winter_caption_says_what_the_photo_shows(candidate, caption):
    trail = {"name": "Lake Louise Lakeshore"}
    assert search.winter_caption(candidate, trail, "Banff National Park") == caption


def test_a_building_named_in_the_trail_isnt_held_against_it():
    c = {"title": "Gros Morne Visitor Centre ski trails in snow.jpg", "description": "", "_categories": [], "taken": None}
    assert search.winter_rejection(c) == "a building or a link, not the place"
    assert search.winter_rejection(c, "Gros Morne Visitor Centre Ski Trails") is None


def test_approving_a_winter_photo_keeps_its_caption_and_an_own_upload_clears_it(client, auth_headers, setup, session_factory):
    session = session_factory()
    row = session.get(TrailPhotoCandidates, (uuid.UUID(setup["tunnel"]), "winter"))
    row.candidates = [{**row.candidates[0], "caption": "Banff from Tunnel Mountain in winter"}]
    session.commit()
    session.close()
    headers = auth_headers(ADMIN)
    tunnel = setup["tunnel"]
    response = client.post(f"{BASE}/{tunnel}/approve?season=winter", headers=headers, json={"candidate_id": "commons:winter-0"})
    assert response.status_code == 200
    page = client.get(f"/api/trails/by-slug/{setup['tunnel_slug']}").json()
    assert page["winter_photo"]["caption"] == "Banff from Tunnel Mountain in winter"
    assert page["photo"] is None or page["photo"].get("caption") is None


def test_the_search_follows_a_stored_geojson_route():
    routes = {("Tunnel Mountain", "AB"): {"route": {
        "geojson": {"type": "LineString", "coordinates": [[-115.5618, 51.1754], [-115.5500, 51.1900]]},
        "trailhead": [51.1754, -115.5618, 1400], "high_point": [51.19, -115.55, 1690]}}}
    trail = {"name": "Tunnel Mountain", "province_code": "AB", "latitude": 51.0, "longitude": -115.0}
    line, points, distance_from = search.trail_geometry(trail, routes)
    assert distance_from == "route" and line[0] == (51.1754, -115.5618) and len(points) >= 2
