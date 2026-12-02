"""What's new (app/announcements.py, /api/announcements, /api/me/announcements).

What matters: an announcement is shown once, a dismissal is kept on the
server so it holds on every device, an inactive (or not yet published)
announcement never shows anywhere, and the data file can't carry a link off
Trekly or the word "safe". Client privileges on both tables are checked
against the local stack in test_client_privileges.py.
"""

import json
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from app import announcements as rules
from app.models.announcement import Announcement

PUBLIC = "/api/announcements"
UNSEEN = "/api/me/announcements/unseen"
NOW = datetime.now(timezone.utc)


def add(db, id, *, days_ago=1, active=True, link=("/trail-list?season=winter", "Try winter mode")):
    db.add(Announcement(
        id=id, title=f"Title {id}", body=f"Body {id}", link_url=link[0] if link else None,
        link_label=link[1] if link else None, published_at=NOW - timedelta(days=days_ago), active=active,
    ))
    db.commit()


@pytest.fixture
def person(client, make_token):
    def _make():
        user_id = uuid.uuid4()
        return {"id": user_id, "headers": {"Authorization": f"Bearer {make_token(user_id)}"}}

    return _make


def unseen(client, who):
    response = client.get(UNSEEN, headers=who["headers"])
    assert response.status_code == 200, response.text
    card = response.json()["announcement"]
    return card and card["id"]


def seen(client, who, id):
    return client.put(f"/api/me/announcements/{id}/seen", headers=who["headers"])


def test_the_public_list_has_published_ones_newest_first(client, db):
    add(db, "older", days_ago=10)
    add(db, "newer", days_ago=1)
    body = client.get(PUBLIC).json()
    assert [a["id"] for a in body] == ["newer", "older"]
    assert body[0]["link_url"] == "/trail-list?season=winter"
    assert body[0]["link_label"] == "Try winter mode"


def test_shown_once(client, db, person):
    add(db, "winter-2026")
    alice = person()
    assert unseen(client, alice) == "winter-2026"
    assert seen(client, alice, "winter-2026").status_code == 204
    assert unseen(client, alice) is None
    # Only the newest unseen one is offered, and seeing it clears the older ones.
    add(db, "older", days_ago=5)
    assert unseen(client, alice) is None
    bob = person()
    assert unseen(client, bob) == "winter-2026"
    assert seen(client, bob, "winter-2026").status_code == 204
    assert unseen(client, bob) is None


def test_a_newer_announcement_shows_after_an_older_one_was_seen(client, db, person):
    add(db, "first", days_ago=5)
    alice = person()
    assert seen(client, alice, "first").status_code == 204
    add(db, "second", days_ago=1)
    assert unseen(client, alice) == "second"


def test_dismissal_persists_on_every_device_and_for_good(client, db, person, make_token):
    add(db, "winter-2026")
    alice = person()
    assert seen(client, alice, "winter-2026").status_code == 204
    other_device = {"headers": {"Authorization": f"Bearer {make_token(alice['id'])}"}}
    assert unseen(client, other_device) is None
    # Dismissing again (a second tab) is harmless and changes nothing.
    assert seen(client, other_device, "winter-2026").status_code == 204
    assert unseen(client, alice) is None
    # Still listed on /whats-new.
    assert [a["id"] for a in client.get(PUBLIC).json()] == ["winter-2026"]


def test_a_disabled_announcement_never_shows(client, db, person):
    add(db, "withdrawn", active=False)
    alice = person()
    assert unseen(client, alice) is None
    assert client.get(PUBLIC).json() == []
    # It can't be marked seen either, so nothing records it.
    assert seen(client, alice, "withdrawn").status_code == 404


def test_a_disabled_newer_one_doesnt_hide_an_active_older_one(client, db, person):
    add(db, "live", days_ago=3)
    add(db, "withdrawn", days_ago=1, active=False)
    assert unseen(client, person()) == "live"
    assert [a["id"] for a in client.get(PUBLIC).json()] == ["live"]


def test_withdrawing_a_shown_one_removes_it_everywhere(client, db, person):
    add(db, "winter-2026")
    alice = person()
    assert unseen(client, alice) == "winter-2026"
    db.get(Announcement, "winter-2026").active = False
    db.commit()
    assert unseen(client, alice) is None
    assert client.get(PUBLIC).json() == []


def test_a_scheduled_one_waits_for_its_date(client, db, person):
    add(db, "next-week", days_ago=-7)
    assert unseen(client, person()) is None
    assert client.get(PUBLIC).json() == []
    assert seen(client, person(), "next-week").status_code == 404


def test_unknown_ids_and_signed_out_calls_are_refused(client, db, person):
    add(db, "winter-2026")
    assert seen(client, person(), "nope").status_code == 404
    assert client.get(UNSEEN).status_code == 401
    assert client.put("/api/me/announcements/winter-2026/seen").status_code == 401


def test_the_public_list_is_cacheable_and_the_personal_one_isnt(client, db, person):
    add(db, "winter-2026")
    assert "public" in client.get(PUBLIC).headers["cache-control"]
    assert client.get(UNSEEN, headers=person()["headers"]).headers["cache-control"] == "no-store"


# The data file ------------------------------------------------------------

def test_the_data_file_is_valid_and_never_calls_a_trail_safe():
    records = rules.load_announcements()
    assert records, "catalog_data/announcements.json has no announcements"
    for record in records:
        text = f"{record['title']} {record['body']}".lower()
        # The Terms wording ("not a judgment that a trail is safe") is the only allowed use.
        assert "safe" not in text.replace("not a judgment that a trail is safe", ""), record["id"]
        if "avalanche" in text:
            assert "avalanche forecast" in text and "avalanche training" in text, record["id"]


def test_the_winter_announcement_links_to_explore_in_winter_mode():
    winter = {r["id"]: r for r in rules.load_announcements()}["winter-2026"]
    assert winter["link_url"] == "/trail-list?season=winter"


@pytest.mark.parametrize("change, problem", [
    ({"link_url": "https://example.com", "link_label": "Go"}, "link_url"),
    ({"link_url": "//example.com", "link_label": "Go"}, "link_url"),
    ({"link_url": "/x", "link_label": None}, "both or neither"),
    ({"body": "x" * 401}, "body"),
    ({"published_at": "2026-12-01T09:00:00"}, "time zone"),
    ({"active": "yes"}, "active"),
    ({"id": "Has Spaces"}, "id"),
])
def test_the_data_file_check_refuses_bad_records(tmp_path, change, problem):
    record = {"id": "ok", "title": "T", "body": "B", "link_url": None, "link_label": None,
              "published_at": "2026-12-01T09:00:00-07:00", "active": True, **change}
    path = tmp_path / "a.json"
    path.write_text(json.dumps({"announcements": [record]}), encoding="utf-8")
    with pytest.raises(ValueError, match=problem):
        rules.load_announcements(path)


def test_sync_adds_then_updates_and_never_deletes(db):
    records = rules.load_announcements()
    assert rules.sync_announcements(db, records) == [(r["id"], "added") for r in records]
    db.commit()
    assert rules.sync_announcements(db, records) == []
    changed = [{**records[0], "active": False}]
    assert rules.sync_announcements(db, changed) == [(records[0]["id"], "changed: active")]
    db.commit()
    assert db.get(Announcement, records[0]["id"]).active is False
    assert rules.sync_announcements(db, []) == []
    assert db.get(Announcement, records[0]["id"]) is not None
