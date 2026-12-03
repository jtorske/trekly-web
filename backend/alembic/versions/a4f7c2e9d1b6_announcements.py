"""What's new: announcements and who has seen them

- announcements: one row per announcement (id is a short slug such as
  "winter-2026"), with title, body, an optional "Try it" link (a path on
  Trekly, never another site; link_url and link_label come together), a
  published_at and an active flag. Written by scripts/announcements.py from
  catalog_data/announcements.json; the API serves only active ones whose
  published_at has passed.
- announcement_seen: one row per signed-in user per announcement they've
  seen, so the card is shown once on every device. Never removed; goes with
  the account (ON DELETE CASCADE) or the announcement.

Both are written and read only by the API: row-level security is on with no
policies, and anon/authenticated hold no grants.

Revision ID: a4f7c2e9d1b6
Revises: e4b8d1f6a3c7
Create Date: 2026-12-01 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op


revision: str = "a4f7c2e9d1b6"
down_revision: Union[str, Sequence[str], None] = "e4b8d1f6a3c7"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

CLIENTS = "anon, authenticated"


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE public.announcements (
            id text PRIMARY KEY CONSTRAINT announcements_id_check CHECK (id ~ '^[a-z0-9-]{1,60}$'),
            title text NOT NULL CONSTRAINT announcements_title_check CHECK (length(title) BETWEEN 1 AND 80),
            body text NOT NULL CONSTRAINT announcements_body_check CHECK (length(body) BETWEEN 1 AND 400),
            link_url text CONSTRAINT announcements_link_url_check
                CHECK (link_url IS NULL OR (link_url LIKE '/%' AND link_url NOT LIKE '//%')),
            link_label text,
            published_at timestamptz NOT NULL,
            active boolean NOT NULL DEFAULT true,
            created_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT announcements_link_label_check CHECK (
                (link_url IS NULL) = (link_label IS NULL) AND (link_label IS NULL OR length(link_label) <= 40)
            )
        )
        """
    )
    op.execute(
        """
        CREATE TABLE public.announcement_seen (
            user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
            announcement_id text NOT NULL REFERENCES public.announcements (id) ON DELETE CASCADE,
            seen_at timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY (user_id, announcement_id)
        )
        """
    )
    for table in ("announcements", "announcement_seen"):
        op.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"REVOKE ALL ON public.{table} FROM {CLIENTS}")


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS public.announcement_seen")
    op.execute("DROP TABLE IF EXISTS public.announcements")
