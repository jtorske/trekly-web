"""What's new: announcements, and which ones each signed-in user has seen.

An announcement is a row (catalog_data/announcements.json, written by
scripts/announcements.py), never code: the next one is one more record.
It's shown once, as a small dismissible card, when it's active and its
published_at has passed; /whats-new lists every published one.

Both tables are written only by the API (migration a4f7c2e9d1b6). Clients
hold no grants: the page and the card read through /api/announcements.
"""

from sqlalchemy import Boolean, CheckConstraint, Column, DateTime, ForeignKey, Text, Uuid
from sqlalchemy.sql import func, true

from app.database import Base

TITLE_MAX = 80
BODY_MAX = 400
LINK_LABEL_MAX = 40


class Announcement(Base):
    __tablename__ = "announcements"
    __table_args__ = (
        CheckConstraint("length(id) BETWEEN 1 AND 60", name="announcements_id_check"),
        CheckConstraint(f"length(title) BETWEEN 1 AND {TITLE_MAX}", name="announcements_title_check"),
        CheckConstraint(f"length(body) BETWEEN 1 AND {BODY_MAX}", name="announcements_body_check"),
        # "Try it" links stay on Trekly: a path, never another site.
        CheckConstraint(
            "link_url IS NULL OR (link_url LIKE '/%' AND link_url NOT LIKE '//%')",
            name="announcements_link_url_check",
        ),
        CheckConstraint(
            f"(link_url IS NULL) = (link_label IS NULL) AND (link_label IS NULL OR length(link_label) <= {LINK_LABEL_MAX})",
            name="announcements_link_label_check",
        ),
    )

    # A short slug, e.g. "winter-2026"; it's also the browser's "seen" key.
    id = Column(Text, primary_key=True)
    title = Column(Text, nullable=False)
    body = Column(Text, nullable=False)
    link_url = Column(Text, nullable=True)
    link_label = Column(Text, nullable=True)
    published_at = Column(DateTime(timezone=True), nullable=False)
    active = Column(Boolean, nullable=False, server_default=true(), default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class AnnouncementSeen(Base):
    __tablename__ = "announcement_seen"

    # Same value as auth.users.id; the FK to auth.users is added in the migration.
    user_id = Column(Uuid, primary_key=True)
    announcement_id = Column(Text, ForeignKey("announcements.id", ondelete="CASCADE"), primary_key=True)
    seen_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
