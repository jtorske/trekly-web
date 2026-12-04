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


def test_renditions_are_webp_at_three_sizes_and_the_full_one_stays_under_400_kb():
    source = _detailed()
    first_try = _webp(_resized(Image.open(io.BytesIO(source)).convert("RGB"), hero.FULL_WIDTH), 80)
    assert len(first_try) > hero.MAX_FULL_BYTES  # so the quality really had to step down
    made = hero.make_renditions(source)
    assert len(made.full) <= hero.MAX_FULL_BYTES and made.width == hero.FULL_WIDTH
    sizes = {name: Image.open(io.BytesIO(getattr(made, name))) for name in ("full", "medium", "small")}
    assert {img.format for img in sizes.values()} == {"WEBP"}
    assert sizes["full"].width <= hero.FULL_WIDTH and (made.width, made.height) == sizes["full"].size
    assert sizes["medium"].width == 1000 and sizes["small"].width == 640


def test_renditions_drop_gps_and_refuse_portrait_or_small_photos():
    made = hero.make_renditions(jpeg(width=2400, height=1600, gps=True))
    assert "exif" not in Image.open(io.BytesIO(made.full)).info
    with pytest.raises(PhotoError, match="landscape"):
        hero.make_renditions(jpeg(width=1700, height=2400))
    with pytest.raises(PhotoError, match="at least"):
        hero.make_renditions(jpeg(width=1200, height=800))


# ---------------------------------------------------------------- fixtures

@pytest.fixture
def setup(client, session_factory, monkeypatch):
    monkeypatch.setenv("ADMIN_USER_IDS", str(ADMIN))
    monkeypatch.delenv("PHOTO_ADMIN_USER_IDS", raising=False)
    monkeypatch.setenv("SUPABASE_URL", "https://test-project.supabase.co")
    storage = FakeStorage()
    app.dependency_overrides[routes.get_hero_storage] = lambda: storage
    app.dependency_overrides[admin_trail_photos.get_image_fetcher] = lambda: (lambda url: jpeg(width=2400, height=1600))
    session = session_factory()
    session.add(Profile(id=ADMIN, display_name="Jordan Torske"))
    session.commit()
    session.close()
    return {"storage": storage}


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


def test_adding_a_queue_photo_stores_three_renditions_inactive_and_audits_it(client, auth_headers, queue, setup,
                                                                            session_factory):
    response = client.post(f"{BASE}/images", headers=auth_headers(ADMIN), json={
        "season": "winter", "origin": "queue", "trail_id": str(queue["Fenland Trail"]), "candidate_id": "commons:Fenl-1"})
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["active"] is False and body["alt"] == "" and body["author"] == "Natulive Canada"
    assert body["license"] == "CC BY-SA 4.0" and body["source"] == "commons"
    files = setup["storage"].files
    assert sorted(p.rsplit("-", 1)[1] for p in files) == ["full.webp", "medium.webp", "small.webp"]
    assert all(len(data) <= hero.MAX_FULL_BYTES for data in files.values())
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
