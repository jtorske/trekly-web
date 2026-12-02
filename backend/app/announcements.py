"""What's new (app/models/announcement.py): which announcements are out, and
which one a signed-in user should see next.

- Published: active and published_at has passed. An inactive one is never
  shown anywhere, not on /whats-new and not as a card, even to someone who
  hasn't seen it.
- Unseen: only the newest published one they haven't seen. Marking one seen
  also marks every older published one, so someone who missed a few gets one
  card, not a queue of them.
- Seen is kept on the server (one row per user per announcement), so it
  holds on every device and is never undone.
"""

import json
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.announcement import BODY_MAX, LINK_LABEL_MAX, TITLE_MAX, Announcement, AnnouncementSeen

ANNOUNCEMENTS_PATH = Path(__file__).resolve().parents[1] / "catalog_data" / "announcements.json"
FIELDS = ("title", "body", "link_url", "link_label", "published_at", "active")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(value: datetime) -> datetime:
    # SQLite (tests) hands back naive datetimes; they were stored as UTC.
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def published(db: Session, now: datetime | None = None) -> list[Announcement]:
    """Every announcement that's out, newest first."""
    now = now or _now()
    rows = db.scalars(select(Announcement).where(Announcement.active.is_(True))).all()
    out = [row for row in rows if _aware(row.published_at) <= now]
    return sorted(out, key=lambda row: (_aware(row.published_at), row.id), reverse=True)


def seen_ids(db: Session, user_id: UUID) -> set[str]:
    return set(db.scalars(select(AnnouncementSeen.announcement_id).where(AnnouncementSeen.user_id == user_id)))


def unseen(db: Session, user_id: UUID, now: datetime | None = None) -> Announcement | None:
    """The newest published announcement this user hasn't seen, if any."""
    already = seen_ids(db, user_id)
    out = published(db, now)
    if not out or out[0].id in already:
        # Anything older than one they've seen counts as seen too.
        return None
    return out[0]


def mark_seen(db: Session, user_id: UUID, announcement_id: str, now: datetime | None = None) -> bool:
    """Marks a published announcement, and every older published one, as seen.
    False if it isn't published (unknown, inactive or not out yet). Repeats
    change nothing. Doesn't commit."""
    out = published(db, now)
    ids = [row.id for row in out]
    if announcement_id not in ids:
        return False
    already = seen_ids(db, user_id)
    for older in ids[ids.index(announcement_id):]:
        if older not in already:
            db.add(AnnouncementSeen(user_id=user_id, announcement_id=older))
    return True


def commit_quietly(db: Session) -> None:
    """Two tabs dismissing the same card at once: the second insert loses, harmlessly."""
    try:
        db.commit()
    except IntegrityError:
        db.rollback()


# The data file ------------------------------------------------------------

def _check(record: dict) -> list[str]:
    problems = []
    if not record.get("id") or len(record["id"]) > 60 or not all(c.isalnum() or c == "-" for c in record["id"]):
        problems.append("id: 1-60 letters, digits or hyphens")
    if not 1 <= len(record.get("title") or "") <= TITLE_MAX:
        problems.append(f"title: 1-{TITLE_MAX} characters")
    if not 1 <= len(record.get("body") or "") <= BODY_MAX:
        problems.append(f"body: 1-{BODY_MAX} characters")
    url, label = record.get("link_url"), record.get("link_label")
    if (url is None) != (label is None):
        problems.append("link_url and link_label: both or neither")
    if url is not None and (not url.startswith("/") or url.startswith("//")):
        problems.append("link_url: a path on Trekly, starting with one /")
    if label is not None and len(label) > LINK_LABEL_MAX:
        problems.append(f"link_label: at most {LINK_LABEL_MAX} characters")
    if not isinstance(record.get("active"), bool):
        problems.append("active: true or false")
    try:
        if datetime.fromisoformat(record["published_at"]).tzinfo is None:
            problems.append("published_at: needs a time zone offset")
    except (KeyError, TypeError, ValueError):
        problems.append("published_at: an ISO date and time with an offset")
    return problems


def load_announcements(path: Path = ANNOUNCEMENTS_PATH) -> list[dict]:
    """The records in the data file, checked. Raises ValueError listing every problem."""
    records = json.loads(path.read_text(encoding="utf-8"))["announcements"]
    problems = [f"{r.get('id') or '?'}: {p}" for r in records for p in _check(r)]
    ids = [r.get("id") for r in records]
    problems += [f"{i}: listed twice" for i in sorted({i for i in ids if ids.count(i) > 1})]
    if problems:
        raise ValueError("; ".join(problems))
    return [{**r, "published_at": datetime.fromisoformat(r["published_at"]).astimezone(timezone.utc)} for r in records]


def sync_announcements(db: Session, records: list[dict]) -> list[tuple[str, str]]:
    """Inserts new records and updates changed ones. Never deletes: a record
    taken out of the file is left as it is (set active false to withdraw one).
    Returns (id, "added" | "changed: fields"). Doesn't commit."""
    changes = []
    for record in records:
        row = db.get(Announcement, record["id"])
        if row is None:
            db.add(Announcement(id=record["id"], **{f: record.get(f) for f in FIELDS}))
            changes.append((record["id"], "added"))
            continue
        diff = []
        for field in FIELDS:
            old, new = getattr(row, field), record.get(field)
            if field == "published_at":
                old = _aware(old)
            if old != new:
                setattr(row, field, new)
                diff.append(field)
        if diff:
            changes.append((record["id"], "changed: " + ", ".join(diff)))
    return changes
