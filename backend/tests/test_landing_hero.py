"""The landing hero rotation: photo rules and renditions, the public read,
and the admin editor (admins only, every change audited)."""

import io
import uuid

import pytest
from PIL import Image, ImageChops
from sqlalchemy import select

from app import landing_hero as hero
from app.main import app
from app.models.admin import AdminAuditLog
from app.models.account import Profile
from app.models.landing_hero import LandingHeroImage, LandingHeroSettings
from app.models.trail import Trail
from app.models.trail_photo import TrailPhotoCandidates, TrailPhotoReview
from app.routers import landing_hero as routes
from app.routers import admin_trail_photos
from app.trail_photos import PhotoError, _resized, _webp
from tests.test_trail_photos import FakeStorage, candidate, jpeg


class HeroStorage(FakeStorage):
    """FakeStorage that also records content types and serves downloads."""

    def __init__(self):
        super().__init__()
        self.types = {}

    def upload(self, path, data, upsert=False, content_type="image/webp"):
        self.files[path] = data
        self.types[path] = content_type

    def download(self, path, limit=10 * 1024 * 1024):
        return self.files[path], self.types[path]

ADMIN = uuid.UUID("aaaaaaaa-0000-4000-8000-0000000000a1")
BASE = "/api/admin/landing-hero"
CC_BY_SA = "https://creativecommons.org/licenses/by-sa/4.0/"


def hero_candidate(cid="commons:1", **overrides):
    fields = {"title": "Emerald Lake in winter.jpg", "width": 4000, "height": 2667, "photographer": "Natulive Canada",
              "license": "CC BY-SA 4.0", "license_url": CC_BY_SA,
              "source_url": "https://commons.wikimedia.org/wiki/File:Emerald_Lake_in_Winter.jpg"}
    return candidate(cid, **{**fields, **overrides})


# ---------------------------------------------------------------- rules

@pytest.mark.parametrize("license,ok", [
    ("CC BY-SA 4.0", True), ("CC BY 2.0", True), ("CC-BY-SA-3.0", True), ("CC BY-SA 3.0 de", True),
    ("CC0", True), ("CC0 1.0", True), ("Public domain", False), ("Public Domain Mark", False),
    ("CC BY-NC 2.0", False), ("CC BY-ND 4.0", False), ("Pixabay Content License", False), ("", False), (None, False),
])
def test_only_cc0_cc_by_and_cc_by_sa(license, ok):
    assert hero.license_allowed(license) is ok


@pytest.mark.parametrize("raw,clean", [
    ("Natulive Canada", "Natulive Canada"),
    ('<a href="//commons.wikimedia.org/wiki/User:JLRPHOTO">JLRPHOTO</a>', "JLRPHOTO"),
    ("User:Jack Borno (talk)", "Jack Borno"),
    ("Photo by  Wilson   Hui.", "Wilson Hui"),
    ("Unknown author", None), ("Anonymous", None), ("Own work", None), ("someone@example.com", None),
    ("", None), (None, None), ("x" * 121, None),
])
def test_credit_cleanup(raw, clean):
    assert hero.clean_author(raw) == clean


@pytest.mark.parametrize("overrides,expected", [
    ({}, None),
    ({"width": 1920, "height": 1280}, "Only 1920 px wide"),
    ({"width": 2000, "height": 3000}, "Not a landscape"),
    ({"width": 6000, "height": 1500}, "Not a landscape"),  # a panorama strip
    ({"license": "Public domain"}, "isn't CC0, CC BY or CC BY-SA"),
    ({"photographer": "Unknown"}, "No author"),
    ({"license_url": None}, "No source page or licence link"),
    ({"title": "Moose at Emerald Lake.jpg"}, "Subject isn't a landscape"),
])
def test_problems(overrides, expected):
    issue = hero.problem(hero_candidate(**overrides))
    assert (issue is None) if expected is None else (expected in issue)


def _detailed(width=2600, height=1700):
    """A gradient with grain: over 400 KB as a 1920 px WebP at quality 80, under it at 64."""
    base = Image.linear_gradient("L").resize((width, height)).convert("RGB")
    grain = Image.effect_noise((width, height), 24).convert("RGB")
    out = io.BytesIO()
    ImageChops.add(base, grain, scale=1.6).save(out, "PNG")
    return out.getvalue()


def _formats(made):
    return {Image.open(io.BytesIO(r.webp)).format for r in made.landscape + made.portrait} | (
        {Image.open(io.BytesIO(r.avif)).format for r in made.landscape + made.portrait} if hero.avif_supported() else set())


def test_renditions_cover_every_hero_width_in_avif_and_webp_plus_portrait_crops():
    made = hero.make_renditions(jpeg(width=4000, height=2667))
    assert [r.width for r in made.landscape] == [1280, 1920, 2560, 3200, 3840]
    assert [(r.width, r.height) for r in made.portrait] == [(1080, 1920), (1440, 2560)]
    assert (made.width, made.height) == (4000, 2667)
    assert _formats(made) == ({"WEBP", "AVIF"} if hero.avif_supported() else {"WEBP"})
    for r in made.landscape + made.portrait:
        assert Image.open(io.BytesIO(r.webp)).size == (r.width, r.height)


def test_avif_is_available_on_this_pillow():
    # requirements.txt pins a Pillow whose wheels include libavif; without it
    # the hero quietly serves WebP only.
    assert hero.avif_supported()


def test_a_smaller_photo_gets_its_own_width_and_no_upscaled_files():
    made = hero.make_renditions(jpeg(width=2400, height=1600), min_width=hero.MIN_WIDTH)
    assert [r.width for r in made.landscape] == [1280, 1920, 2400]
    # Within 10% of a listed width: that width is enough.
    made = hero.make_renditions(jpeg(width=2000, height=1333), min_width=hero.MIN_WIDTH)
    assert [r.width for r in made.landscape] == [1280, 1920]
    # A 2000 x 1333 photo's 9:16 crop is 750 px wide: one crop at its own size.
    assert [(r.width, r.height) for r in made.portrait] == [(750, 1333)]


def test_landscape_files_start_high_and_portraits_keep_their_settings():
    # Big screens get AVIF q70 / WebP q82 first; only the budget steps them down.
    assert hero.AVIF_QUALITIES[0] == 70 and hero.WEBP_QUALITIES[0] == 82
    assert hero.AVIF_QUALITIES[-1] >= 58 and hero.WEBP_QUALITIES[-1] >= 78
    assert hero.PORTRAIT_AVIF_QUALITIES == (50, 46, 42, 38)
    assert hero.PORTRAIT_WEBP_QUALITIES == (80, 75, 70, 65)
    assert hero.LANDSCAPE_BUDGETS[3840] == 900 * hero.KB


def test_detailed_photos_step_down_to_their_byte_budget_but_not_below_the_floor():
    detailed = _detailed(3200, 2134)  # random grain: make it once
    made = hero.make_renditions(detailed)
    for r in made.landscape:
        budget = hero.LANDSCAPE_BUDGETS.get(r.width)
        if budget and hero.avif_supported():
            floor = hero._avif(_resized(Image.open(io.BytesIO(detailed)).convert("RGB"), r.width),
                               hero.AVIF_QUALITIES[-1])
            assert len(r.avif) <= max(budget, len(floor))
    for r in made.landscape + made.portrait:
        assert len(r.webp) <= hero.MAX_FILE_BYTES and (r.avif is None or len(r.avif) <= hero.MAX_FILE_BYTES)


@pytest.mark.parametrize("size,focal,box,inside", [
    ((4000, 2667), (50, 50), (1250, 0, 2750, 2667), (50.0, 50.0)),
    ((4000, 2667), (10, 30), (0, 0, 1500, 2667), (26.7, 30.0)),  # pinned at the left edge
    ((4000, 2667), (95, 50), (2500, 0, 4000, 2667), (86.7, 50.0)),
])
def test_portrait_crops_centre_on_the_focal_point_within_the_edges(size, focal, box, inside):
    assert hero.portrait_crop(*size, *focal) == (box, inside)


def test_renditions_drop_gps_and_refuse_portrait_or_small_photos():
    made = hero.make_renditions(jpeg(width=2400, height=1600, gps=True))
    for r in made.landscape + made.portrait:
        assert "exif" not in Image.open(io.BytesIO(r.webp)).info
        if r.avif:
            assert not Image.open(io.BytesIO(r.avif)).info.get("exif")
    with pytest.raises(PhotoError, match="landscape"):
        hero.make_renditions(jpeg(width=1700, height=2400))
    with pytest.raises(PhotoError, match="at least"):
        hero.make_renditions(jpeg(width=1200, height=800))


def test_manifest_and_legacy_paths_name_every_file():
    made = hero.make_renditions(jpeg(width=4000, height=2667))
    stem = "0b1c2d3e-0000-4000-8000-000000000001"
    manifest = hero.manifest(stem, made)
    files = hero.rendition_files(stem, made.landscape + made.portrait)
    assert sorted(hero.manifest_paths(manifest)) == sorted(path for path, _, _ in files)
    assert hero.legacy_paths(stem, made) == (f"landing/{stem}-l1920.webp", f"landing/{stem}-l1280.webp",
                                             f"landing/{stem}-l1280.webp")
    assert manifest["portrait"][0]["webp"] == f"landing/{stem}-p1080x1920.webp"


def test_commons_originals_are_fetched_whole_with_a_large_thumbnail_as_fallback():
    original = "https://upload.wikimedia.org/wikipedia/commons/5/55/Emerald.jpg?utm_source=commons.wikimedia.org"
    assert hero.hero_fetch_urls({"image_url": original, "width": 5472}) == [
        "https://upload.wikimedia.org/wikipedia/commons/5/55/Emerald.jpg",
        "https://upload.wikimedia.org/wikipedia/commons/thumb/5/55/Emerald.jpg/3840px-Emerald.jpg",
    ]
    assert hero.hero_fetch_urls({"image_url": original, "width": 3000}) == [
        "https://upload.wikimedia.org/wikipedia/commons/5/55/Emerald.jpg"]
    flickr = "https://live.staticflickr.com/1/2_b.jpg"
    assert hero.hero_fetch_urls({"image_url": flickr, "width": 4000}) == [flickr]


# ---------------------------------------------------------------- fixtures

@pytest.fixture
def setup(client, session_factory, monkeypatch):
    monkeypatch.setenv("ADMIN_USER_IDS", str(ADMIN))
    monkeypatch.delenv("PHOTO_ADMIN_USER_IDS", raising=False)
    monkeypatch.setenv("SUPABASE_URL", "https://test-project.supabase.co")
    storage, originals = HeroStorage(), HeroStorage()
    app.dependency_overrides[routes.get_hero_storage] = lambda: storage
    app.dependency_overrides[routes.get_originals_storage] = lambda: originals
    app.dependency_overrides[admin_trail_photos.get_image_fetcher] = lambda: (lambda url: jpeg(width=2400, height=1600))
    session = session_factory()
    session.add(Profile(id=ADMIN, display_name="Jordan Torske"))
    session.commit()
    session.close()
    return {"storage": storage, "originals": originals}


def add_row(session_factory, season="winter", active=True, sort_order=0, **overrides):
    session = session_factory()
    name = uuid.uuid4()
    row = LandingHeroImage(
        season=season, full_path=f"landing/{name}-full.webp", medium_path=f"landing/{name}-medium.webp",
        small_path=f"landing/{name}-small.webp", width=1920, height=1280, author="JLRPHOTO",
        license="CC BY-SA 4.0", license_url=CC_BY_SA, source_url="https://commons.wikimedia.org/wiki/File:X.jpg",
        source="commons", alt_text="A frozen lake" if active else "", active=active, sort_order=sort_order,
        created_by=ADMIN, **overrides,
    )
    session.add(row)
    session.commit()
    row_id = row.id
    session.close()
    return row_id


def audit_actions(session_factory):
    session = session_factory()
    rows = session.scalars(select(AdminAuditLog).order_by(AdminAuditLog.created_at)).all()
    session.close()
    return [(row.action, row.details) for row in rows]


# ---------------------------------------------------------------- public read

def test_public_sets_are_empty_with_default_settings_when_nothing_is_picked(client):
    body = client.get("/api/landing-hero").json()
    for season in ("winter", "summer"):
        assert body[season]["images"] == []
        assert body[season]["settings"] == {"interval_ms": 7000, "transition": "crossfade", "transition_ms": 1000,
                                            "rotate": True}


def test_each_season_gets_its_own_photos_plus_the_all_season_ones_in_order(client, setup, session_factory):
    winter = add_row(session_factory, "winter", sort_order=2)
    summer = add_row(session_factory, "summer", sort_order=0)
    both = add_row(session_factory, "all", sort_order=1)
    add_row(session_factory, "winter", active=False, sort_order=0)  # off: never public
    response = client.get("/api/landing-hero")
    assert response.headers["cache-control"] == "public, max-age=60"
    body = response.json()
    assert [i["id"] for i in body["winter"]["images"]] == [str(both), str(winter)]
    assert [i["id"] for i in body["summer"]["images"]] == [str(summer), str(both)]
    image = body["winter"]["images"][0]
    assert image["url"].startswith("https://test-project.supabase.co/storage/v1/object/public/trail-photos/landing/")
    assert image["url"].endswith("-full.webp") and image["small_url"].endswith("-small.webp")
    assert image["alt"] == "A frozen lake" and image["focal_x"] == 50


def test_public_sets_never_hold_more_than_eight(client, setup, session_factory):
    for i in range(10):
        add_row(session_factory, "winter", sort_order=i)
    assert len(client.get("/api/landing-hero").json()["winter"]["images"]) == 8


# ---------------------------------------------------------------- access

def test_non_admins_cannot_read_or_change_the_rotation(client, setup, auth_headers, session_factory):
    image = add_row(session_factory)
    outsider = auth_headers(uuid.uuid4())
    calls = [
        ("GET", BASE, None), ("GET", f"{BASE}/winter-queue", None), ("GET", f"{BASE}/search?q=lake", None),
        ("POST", f"{BASE}/images", {"season": "winter", "origin": "search", "candidate_id": "commons:1"}),
        ("PUT", f"{BASE}/upload?season=winter", None),
        ("PATCH", f"{BASE}/images/{image}", {"active": False}), ("DELETE", f"{BASE}/images/{image}", None),
        ("PUT", f"{BASE}/order", {"season": "winter", "ids": [str(image)]}),
        ("PUT", f"{BASE}/settings/winter", {"interval_ms": 5000}),
    ]
    for method, path, body in calls:
        assert client.request(method, path, headers=outsider, json=body).status_code == 403, (method, path)
        assert client.request(method, path, json=body).status_code == 401, (method, path)
    session = session_factory()
    assert session.get(LandingHeroImage, image).active is True
    assert session.query(LandingHeroImage).count() == 1
    session.close()
    assert setup["storage"].files == {} and setup["storage"].deleted == []
    assert audit_actions(session_factory) == []


# ---------------------------------------------------------------- winter queue

@pytest.fixture
def queue(setup, session_factory):
    session = session_factory()
    trails = [Trail(name=name, region="Banff National Park, AB", country_code="CA", province_code="AB",
                    terrain_difficulty="easy", typical_duration_nights=0, popularity_rank=rank,
                    winter_activities=["winter_hike"])
              for rank, name in enumerate(["Johnston Canyon", "Tunnel Mountain", "Fenland Trail"], start=1)]
    session.add_all(trails)
    session.flush()
    for trail in trails:
        session.add(TrailPhotoCandidates(
            trail_id=trail.id, season="winter", destination=trail.name, best_confidence="high",
            candidates=[hero_candidate(f"commons:{trail.name[:4]}-1"), hero_candidate(f"commons:{trail.name[:4]}-2", width=1600, height=1067)],
        ))
    # Johnston: approved (only its approved candidate shows); Tunnel: rejected (hidden); Fenland: undecided.
    session.add(TrailPhotoReview(trail_id=trails[0].id, season="winter", decision="approved",
                                 candidate_id="commons:John-2", reviewed_by=ADMIN))
    session.add(TrailPhotoReview(trail_id=trails[1].id, season="winter", decision="rejected", reviewed_by=ADMIN))
    # A summer row is never in the winter queue.
    session.add(TrailPhotoCandidates(trail_id=trails[1].id, season="summer", candidates=[hero_candidate("commons:summer")]))
    session.commit()
    ids = {t.name: t.id for t in trails}
    session.close()
    return ids


def test_winter_queue_offers_approved_and_undecided_trails_only(client, auth_headers, queue):
    items = client.get(f"{BASE}/winter-queue", headers=auth_headers(ADMIN)).json()
    assert [(i["trail_name"], i["decision"]) for i in items] == [("Johnston Canyon", "approved"), ("Fenland Trail", None)]
    assert [c["id"] for c in items[0]["candidates"]] == ["commons:John-2"]
    assert items[0]["candidates"][0]["problem"].startswith("Only 1600 px wide")
    fenland = items[1]["candidates"]
    assert fenland[0]["problem"] is None and fenland[0]["author"] == "Natulive Canada"


def test_adding_a_queue_photo_stores_its_original_and_renditions_inactive_and_audits_it(
        client, auth_headers, queue, setup, session_factory):
    response = client.post(f"{BASE}/images", headers=auth_headers(ADMIN), json={
        "season": "winter", "origin": "queue", "trail_id": str(queue["Fenland Trail"]), "candidate_id": "commons:Fenl-1"})
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["active"] is False and body["alt"] == "" and body["author"] == "Natulive Canada"
    assert body["license"] == "CC BY-SA 4.0" and body["source"] == "commons"
    files = setup["storage"].files
    # The fetcher returns 2400 x 1600: landscape 1280-2400 and one crop at its own 900 x 1600.
    names = sorted(p.split("-", 5)[5] for p in files)
    assert names == sorted(f"{n}.{ext}" for n in ("l1280", "l1920", "l2400", "p900x1600")
                           for ext in ("webp", "avif"))
    assert {setup["storage"].types[p] for p in files} == {"image/webp", "image/avif"}
    (original,) = setup["originals"].files
    assert original.endswith(".jpg") and setup["originals"].types[original] == "image/jpeg"
    assert body["url"].endswith("-l1920.webp") and body["small_url"].endswith("-l1280.webp")
    sources = body["sources"]
    assert [r["w"] for r in sources["landscape"]] == [1280, 1920, 2400]
    assert sources["landscape"][0]["avif"].startswith("https://test-project.supabase.co/storage/v1/object/public/")
    assert (sources["portrait_x"], sources["portrait_y"]) == (50.0, 50.0)
    (action, details), = audit_actions(session_factory)
    assert action == "landing_hero_add" and details["origin"] == "queue" and details["season"] == "winter"
    # Not public until it has alt text and is switched on.
    assert client.get("/api/landing-hero").json()["winter"]["images"] == []


def test_queue_photos_that_break_the_rules_are_refused(client, auth_headers, queue, setup):
    response = client.post(f"{BASE}/images", headers=auth_headers(ADMIN), json={
        "season": "winter", "origin": "queue", "trail_id": str(queue["Johnston Canyon"]), "candidate_id": "commons:John-2"})
    assert response.status_code == 422 and "2000" in response.json()["detail"]
    missing = client.post(f"{BASE}/images", headers=auth_headers(ADMIN), json={
        "season": "winter", "origin": "queue", "trail_id": str(queue["Fenland Trail"]), "candidate_id": "commons:nope"})
    assert missing.status_code == 404
    assert setup["storage"].files == {}


# ---------------------------------------------------------------- search

def commons_page(pageid, title="Emerald Lake in winter.jpg", width=4000, height=2600, license="CC BY-SA 4.0",
                 artist='<a href="//commons.wikimedia.org/wiki/User:JLRPHOTO">JLRPHOTO</a>'):
    return {
        "pageid": pageid, "title": f"File:{title}",
        "imageinfo": [{
            "url": f"https://upload.wikimedia.org/wikipedia/commons/a/ab/{pageid}.jpg",
            "thumburl": f"https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/{pageid}.jpg/500px-{pageid}.jpg",
            "width": width, "height": height, "mime": "image/jpeg",
            "descriptionurl": f"https://commons.wikimedia.org/wiki/File:{pageid}.jpg",
            "extmetadata": {"Artist": {"value": artist}, "LicenseShortName": {"value": license},
                            "LicenseUrl": {"value": CC_BY_SA}},
        }],
    }


class FakeSources:
    def __init__(self, pages):
        self.pages, self.calls = pages, []

    def __call__(self, url, params):
        self.calls.append((url, params))
        if "pageids" in params:
            return {"query": {"pages": [p for p in self.pages if str(p["pageid"]) == params["pageids"]]}}
        return {"query": {"pages": self.pages}}


@pytest.fixture
def sources(setup):
    fake = FakeSources([
        commons_page(1),
        commons_page(2, license="CC BY-NC 2.0"),
        commons_page(3, width=1600, height=1000),
        commons_page(4, width=2000, height=3000),
        commons_page(5, artist="Unknown author"),
        commons_page(6, title="Bull moose at Emerald Lake.jpg"),
    ])
    app.dependency_overrides[routes.get_http_get] = lambda: fake
    return fake


def test_search_keeps_only_usable_photos(client, auth_headers, sources):
    body = client.get(f"{BASE}/search?q=emerald lake winter", headers=auth_headers(ADMIN)).json()
    assert [r["id"] for r in body["results"]] == ["commons:1"]
    assert body["hidden"] == 5
    assert body["results"][0]["author"] == "JLRPHOTO"


def test_a_search_result_is_re_read_from_its_source_when_added(client, auth_headers, sources, setup):
    headers = auth_headers(ADMIN)
    ok = client.post(f"{BASE}/images", headers=headers, json={"season": "summer", "origin": "search", "candidate_id": "commons:1"})
    assert ok.status_code == 201 and ok.json()["author"] == "JLRPHOTO"
    assert sources.calls[-1][1]["pageids"] == "1"
    refused = client.post(f"{BASE}/images", headers=headers, json={"season": "summer", "origin": "search", "candidate_id": "commons:2"})
    assert refused.status_code == 422
    unknown = client.post(f"{BASE}/images", headers=headers, json={"season": "summer", "origin": "search", "candidate_id": "flickr:1"})
    assert unknown.status_code == 404
    # The client can't pass its own credit or URL.
    extra = client.post(f"{BASE}/images", headers=headers, json={"season": "summer", "origin": "search",
                                                                  "candidate_id": "commons:1", "author": "Me"})
    assert extra.status_code == 422


# ---------------------------------------------------------------- upload

def test_an_upload_is_credited_to_the_admin_with_the_licence_they_pick(client, auth_headers, setup):
    headers = {**auth_headers(ADMIN), "Content-Type": "image/jpeg"}
    mine = client.put(f"{BASE}/upload?season=winter", headers=headers, content=jpeg(width=3000, height=2000))
    assert mine.status_code == 201, mine.text
    assert (mine.json()["author"], mine.json()["license"], mine.json()["license_url"]) == (
        "Jordan Torske", "All rights reserved", None)
    shared = client.put(f"{BASE}/upload?season=winter&license=cc-by-4.0", headers=headers, content=jpeg(width=3000, height=2000))
    assert shared.json()["license"] == "CC BY 4.0"
    small = client.put(f"{BASE}/upload?season=winter", headers=headers, content=jpeg(width=1800, height=1200))
    assert small.status_code == 422 and "2000" in small.json()["detail"]
    wrong = client.put(f"{BASE}/upload?season=winter", headers={**headers, "Content-Type": "image/gif"}, content=b"GIF89a")
    assert wrong.status_code == 415


PEXELS_PAGE = "https://www.pexels.com/photo/snowy-peaks-12345/"


def test_an_upload_from_another_source_is_credited_to_its_author(client, auth_headers, setup, session_factory):
    headers = {**auth_headers(ADMIN), "Content-Type": "image/jpeg"}
    params = {"season": "winter", "credit": "external", "author": "  Jane Doe ", "license_name": "Pexels License",
              "license_url": "https://www.pexels.com/license/", "source_url": PEXELS_PAGE, "title": "Moraine Lake"}
    added = client.put(f"{BASE}/upload", params=params, headers=headers, content=jpeg(width=3000, height=2000))
    assert added.status_code == 201, added.text
    body = added.json()
    assert (body["source"], body["author"], body["license"], body["license_url"], body["source_url"], body["title"]) == (
        "external", "Jane Doe", "Pexels License", "https://www.pexels.com/license/", PEXELS_PAGE, "Moraine Lake")
    assert ("landing_hero_add", ) == audit_actions(session_factory)[-1][:1]
    # "Other" licences may have no link; the photo's page is required.
    other = client.put(f"{BASE}/upload", params={**params, "license_name": "Free to use", "license_url": ""},
                       headers=headers, content=jpeg(width=3000, height=2000))
    assert other.status_code == 201 and other.json()["license_url"] is None
    for broken, detail in (({"source_url": ""}, "link to the photo"), ({"author": " "}, "photographer"),
                           ({"license_name": ""}, "licence"), ({"source_url": "javascript:alert(1)"}, "http")):
        refused = client.put(f"{BASE}/upload", params={**params, **broken}, headers=headers,
                             content=jpeg(width=3000, height=2000))
        assert refused.status_code == 422 and detail in refused.json()["detail"], (broken, refused.text)
    # Public read carries the source, so the landing page can say "on Pexels".
    session = session_factory()
    session.query(LandingHeroImage).update({"alt_text": "Peaks", "active": True})
    session.commit()
    session.close()
    shown = client.get("/api/landing-hero").json()["winter"]["images"]
    assert {image["source"] for image in shown} == {"external"}


def test_credit_fields_can_be_edited_and_uploads_can_switch_source(client, auth_headers, setup, session_factory):
    headers = auth_headers(ADMIN)
    upload = client.put(f"{BASE}/upload?season=winter", headers={**headers, "Content-Type": "image/jpeg"},
                        content=jpeg(width=3000, height=2000)).json()
    url = f"{BASE}/images/{upload['id']}"
    # Without a source page an upload can't become another source's photo.
    assert client.patch(url, headers=headers, json={"source": "external", "author": "Jane Doe"}).status_code == 422
    moved = client.patch(url, headers=headers, json={
        "source": "external", "author": "Jane Doe", "license": "Unsplash License",
        "license_url": "https://unsplash.com/license", "source_url": "https://unsplash.com/photos/abc"})
    assert moved.status_code == 200, moved.text
    assert (moved.json()["source"], moved.json()["author"]) == ("external", "Jane Doe")
    assert audit_actions(session_factory)[-1][0] == "landing_hero_update"
    back = client.patch(url, headers=headers, json={"source": "owner", "author": "Jordan Torske",
                                                    "license": "All rights reserved", "license_url": None})
    assert back.status_code == 200 and back.json()["source"] == "owner"

    commons = add_row(session_factory)
    fixed = client.patch(f"{BASE}/images/{commons}", headers=headers, json={"author": "Jack Borno"})
    assert fixed.status_code == 200 and fixed.json()["author"] == "Jack Borno"
    assert client.patch(f"{BASE}/images/{commons}", headers=headers, json={"source": "external"}).status_code == 422
    assert client.patch(f"{BASE}/images/{commons}", headers=headers, json={"license_url": ""}).status_code == 422
    assert client.patch(f"{BASE}/images/{commons}", headers=headers, json={"author": ""}).status_code == 422


# ---------------------------------------------------------------- edit

def test_a_photo_needs_alt_text_before_it_goes_live(client, auth_headers, setup, session_factory):
    image = add_row(session_factory, active=False)
    headers = auth_headers(ADMIN)
    assert client.patch(f"{BASE}/images/{image}", headers=headers, json={"active": True}).status_code == 422
    assert client.patch(f"{BASE}/images/{image}", headers=headers, json={"alt_text": "   ", "active": True}).status_code == 422
    done = client.patch(f"{BASE}/images/{image}", headers=headers, json={
        "alt_text": " Snow on Emerald Lake ", "title": "Emerald Lake, Yoho", "focal_x": 30, "focal_y": 65, "active": True})
    assert done.status_code == 200
    assert (done.json()["alt"], done.json()["title"], done.json()["focal_y"]) == ("Snow on Emerald Lake", "Emerald Lake, Yoho", 65)
    assert client.patch(f"{BASE}/images/{image}", headers=headers, json={"focal_x": 101}).status_code == 422
    # Clearing the alt text of a live photo is refused too.
    assert client.patch(f"{BASE}/images/{image}", headers=headers, json={"alt_text": ""}).status_code == 422
    (action, details), = audit_actions(session_factory)
    assert action == "landing_hero_update" and details["changes"]["active"] is True
    assert client.get("/api/landing-hero").json()["winter"]["images"][0]["title"] == "Emerald Lake, Yoho"


def test_at_most_eight_photos_per_season_counting_all_season_ones(client, auth_headers, setup, session_factory, sources):
    for i in range(7):
        add_row(session_factory, "winter", sort_order=i)
    both = add_row(session_factory, "all", sort_order=7)
    headers = auth_headers(ADMIN)
    full = client.post(f"{BASE}/images", headers=headers, json={"season": "winter", "origin": "search", "candidate_id": "commons:1"})
    assert full.status_code == 409 and "8 photos" in full.json()["detail"]
    # Summer has just the one 'all' photo, so it has room.
    assert client.post(f"{BASE}/images", headers=headers, json={"season": "summer", "origin": "search",
                                                                "candidate_id": "commons:1"}).status_code == 201
    summer_only = add_row(session_factory, "summer")
    # Making a summer photo 'all' would put nine in winter.
    assert client.patch(f"{BASE}/images/{summer_only}", headers=headers, json={"season": "all"}).status_code == 409
    assert client.patch(f"{BASE}/images/{both}", headers=headers, json={"season": "all"}).status_code == 200


def test_reorder_and_remove(client, auth_headers, setup, session_factory):
    a, b, c = (add_row(session_factory, "winter", sort_order=i) for i in range(3))
    summer = add_row(session_factory, "summer")
    headers = auth_headers(ADMIN)
    assert client.put(f"{BASE}/order", headers=headers, json={"season": "winter", "ids": [str(c), str(a)]}).status_code == 409
    assert client.put(f"{BASE}/order", headers=headers, json={"season": "winter",
                                                             "ids": [str(c), str(a), str(summer)]}).status_code == 409
    ordered = client.put(f"{BASE}/order", headers=headers, json={"season": "winter", "ids": [str(c), str(a), str(b)]})
    assert [i["id"] for i in ordered.json()] == [str(c), str(a), str(b)]
    assert [i["id"] for i in client.get("/api/landing-hero").json()["winter"]["images"]] == [str(c), str(a), str(b)]

    session = session_factory()
    paths = [session.get(LandingHeroImage, a).full_path]
    session.close()
    assert client.delete(f"{BASE}/images/{a}", headers=headers).status_code == 204
    assert paths[0] in setup["storage"].deleted
    assert client.delete(f"{BASE}/images/{a}", headers=headers).status_code == 404
    assert [action for action, _ in audit_actions(session_factory)] == ["landing_hero_reorder", "landing_hero_remove"]


def test_rotation_settings(client, auth_headers, setup, session_factory):
    headers = auth_headers(ADMIN)
    saved = client.put(f"{BASE}/settings/winter", headers=headers, json={"interval_ms": 9000, "rotate": False})
    assert saved.status_code == 200
    assert saved.json() == {"interval_ms": 9000, "transition": "crossfade", "transition_ms": 1000, "rotate": False}
    for bad in ({"interval_ms": 1000}, {"interval_ms": 7000, "transition": "slide"}, {"interval_ms": 7000, "transition_ms": 9000}):
        assert client.put(f"{BASE}/settings/winter", headers=headers, json=bad).status_code == 422
    assert client.put(f"{BASE}/settings/all", headers=headers, json={"interval_ms": 7000}).status_code == 422
    public = client.get("/api/landing-hero").json()
    assert public["winter"]["settings"]["rotate"] is False and public["summer"]["settings"]["rotate"] is True
    session = session_factory()
    assert session.get(LandingHeroSettings, "winter").updated_by == ADMIN
    session.close()
    assert audit_actions(session_factory)[0][0] == "landing_hero_settings"


def test_credit_cleanup_shares_the_photo_search_junk_rule():
    # app.photo_credit's rule: greetings, notices and signatures aren't names.
    assert hero.clean_author("Thank you for visiting my page from Canada") is None
    assert hero.clean_author("Wheateater ( talk ) ( Uploads )") is None
    assert hero.clean_author("All rights reserved") is None
    assert hero.clean_author("Dave Smith from Calgary") == "Dave Smith from Calgary"


# ---------------------------------------------------------------- focal point and portrait crops

def _upload(client, auth_headers, width=4000, height=2667):
    headers = {**auth_headers(ADMIN), "Content-Type": "image/jpeg"}
    response = client.put(f"{BASE}/upload?season=winter", headers=headers, content=jpeg(width=width, height=height))
    assert response.status_code == 201, response.text
    return response.json()


def test_moving_the_focal_point_recuts_the_portrait_crops_from_the_original(client, auth_headers, setup):
    image = _upload(client, auth_headers)
    old = [r["webp"] for r in image["sources"]["portrait"]]
    landscape = image["sources"]["landscape"]
    moved = client.patch(f"{BASE}/images/{image['id']}", headers=auth_headers(ADMIN), json={"focal_x": 10, "focal_y": 30})
    assert moved.status_code == 200, moved.text
    sources = moved.json()["sources"]
    assert (sources["portrait_x"], sources["portrait_y"]) == (26.7, 30.0)
    assert sources["landscape"] == landscape
    new = [r["webp"] for r in sources["portrait"]]
    assert [r["w"] for r in sources["portrait"]] == [1080, 1440] and not set(new) & set(old)
    stored = setup["storage"].files
    assert all(url.split("/trail-photos/")[1] in stored for url in new)
    assert all(url.split("/trail-photos/")[1] not in stored for url in old)
    # Other edits leave the crops alone.
    alt = client.patch(f"{BASE}/images/{image['id']}", headers=auth_headers(ADMIN), json={"alt_text": "Peaks"})
    assert [r["webp"] for r in alt.json()["sources"]["portrait"]] == new


def test_older_photos_without_an_original_just_move_their_focal_point(client, auth_headers, setup, session_factory):
    row_id = add_row(session_factory)
    moved = client.patch(f"{BASE}/images/{row_id}", headers=auth_headers(ADMIN), json={"focal_x": 20})
    assert moved.status_code == 200 and moved.json()["focal_x"] == 20 and moved.json()["sources"] is None
    assert setup["storage"].files == {}


def test_removing_a_photo_deletes_its_renditions_and_original(client, auth_headers, setup):
    image = _upload(client, auth_headers)
    assert setup["storage"].files and setup["originals"].files
    assert client.delete(f"{BASE}/images/{image['id']}", headers=auth_headers(ADMIN)).status_code == 204
    assert setup["storage"].files == {} and setup["originals"].files == {}


def test_photos_over_6000_px_are_scaled_down_right_after_decoding():
    # 6400 x 4000 (25.6 MP): too small for half-scale JPEG decoding, so the cap does it.
    made = hero.make_renditions(jpeg(width=6400, height=4000))
    assert (made.width, made.height) == (6000, 3750)
    png = io.BytesIO()
    Image.new("RGB", (6400, 4000), (90, 130, 160)).save(png, "PNG")
    assert hero.decode_hero(png.getvalue()).size == (6000, 3750)


def test_huge_jpegs_decode_at_half_scale_and_huge_pngs_are_refused():
    big = io.BytesIO()
    Image.new("RGB", (8000, 5333), (90, 130, 160)).save(big, "JPEG")
    made = hero.make_renditions(big.getvalue())
    assert (made.width, made.height) == (4000, 2667)  # still covers 3840 px and the 1440 x 2560 crop
    assert [r.width for r in made.portrait] == [1080, 1440]
    png = io.BytesIO()
    Image.new("RGB", (7000, 4667), (90, 130, 160)).save(png, "PNG")
    with pytest.raises(PhotoError, match="30 megapixels"):
        hero.make_renditions(png.getvalue())


# ---------------------------------------------------------------- linked trail

def _trail(session_factory, name="Emerald Lake Loop", **overrides):
    session = session_factory()
    trail = Trail(name=name, slug=name.lower().replace(" ", "-"), region="Yoho National Park, BC", country_code="CA",
                  province_code="BC", park_name="Yoho National Park", park_type="national", terrain_difficulty="easy",
                  distance_km=5.2, route_type="loop", latitude=51.44, longitude=-116.53, max_elevation_m=1310,
                  winter_activities=["snowshoe", "xc_ski"], popularity_rank=1, **overrides)
    session.add(trail)
    session.commit()
    trail_id = trail.id
    session.close()
    return trail_id


def test_a_photo_links_to_a_trail_whose_facts_reach_the_landing_page(client, auth_headers, setup, session_factory):
    image = add_row(session_factory)
    trail = _trail(session_factory)
    headers = auth_headers(ADMIN)
    done = client.patch(f"{BASE}/images/{image}", headers=headers, json={"trail_id": str(trail)})
    assert done.status_code == 200
    assert done.json()["trail_id"] == str(trail)
    (action, details), *_ = audit_actions(session_factory)
    assert action == "landing_hero_update" and details["changes"] == {"trail_id": str(trail)}

    card = client.get("/api/landing-hero").json()["winter"]["images"][0]["trail"]
    assert card["name"] == "Emerald Lake Loop" and card["slug"] == "emerald-lake-loop"
    assert (card["park_name"], card["terrain"], card["distance_km"]) == ("Yoho National Park", "easy", 5.2)
    assert card["winter_activities"] == ["snowshoe", "xc_ski"]
    assert (card["latitude"], card["longitude"], card["max_elevation_m"]) == (51.44, -116.53, 1310)

    assert client.get("/api/landing-hero").json()["winter"]["images"][0]["text_side"] == "left"
    right = client.patch(f"{BASE}/images/{image}", headers=headers, json={"text_side": "right"})
    assert right.status_code == 200 and right.json()["text_side"] == "right"
    assert client.patch(f"{BASE}/images/{image}", headers=headers, json={"text_side": "middle"}).status_code == 422
    assert client.patch(f"{BASE}/images/{image}", headers=headers, json={"text_side": None}).status_code == 422

    # Null unlinks it.
    assert client.patch(f"{BASE}/images/{image}", headers=headers, json={"trail_id": None}).json()["trail_id"] is None
    assert client.get("/api/landing-hero").json()["winter"]["images"][0]["trail"] is None


def test_only_live_catalogue_trails_can_be_linked_and_a_retired_one_drops_off_the_card(
        client, auth_headers, setup, session_factory):
    from datetime import datetime, timezone

    image = add_row(session_factory)
    headers = auth_headers(ADMIN)
    missing = client.patch(f"{BASE}/images/{image}", headers=headers, json={"trail_id": str(uuid.uuid4())})
    assert missing.status_code == 422
    retired = _trail(session_factory, "Old Trail", retired_at=datetime.now(timezone.utc))
    assert client.patch(f"{BASE}/images/{image}", headers=headers, json={"trail_id": str(retired)}).status_code == 422

    live = _trail(session_factory)
    client.patch(f"{BASE}/images/{image}", headers=headers, json={"trail_id": str(live)})
    session = session_factory()
    session.get(Trail, live).retired_at = datetime.now(timezone.utc)
    session.commit()
    session.close()
    assert client.get("/api/landing-hero").json()["winter"]["images"][0]["trail"] is None
    # The editor still sees the link, so it can be cleared.
    admin_row = client.get(BASE, headers=headers).json()["images"][0]
    assert admin_row["trail_id"] == str(live) and admin_row["trail"] is None
