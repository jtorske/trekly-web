"""winter: a hike's activity type, and the weekly @trekly winter pick

- hike_logs.activity_type: what the outing was, chosen when logging it:
  hike, winter_hike, snowshoe or xc_ski. Null (every existing entry) reads
  as a hike. Written only through the API (clients can't write hike_logs).
- trekly_post_drafts / trekly_post_type_settings: 'winter_pick' joins the
  post types. It is always reviewed before it's published
  (app/trekly_posts/service.py ALWAYS_REVIEWED).

Revision ID: c5a8e2f7d3b9
Revises: a9d4c7e2b6f1
Create Date: 2026-11-30 12:00:00
"""
from typing import Sequence, Union

from alembic import op


revision: str = "c5a8e2f7d3b9"
down_revision: Union[str, Sequence[str], None] = "a9d4c7e2b6f1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

OLD_TYPES = "'trending', 'spotlight', 'new_on_trekly', 'roundup', 'fun_fact', 'conditions'"
NEW_TYPES = OLD_TYPES + ", 'winter_pick'"


def _types(types: str) -> None:
    for table, name in (("trekly_post_drafts", "trekly_post_drafts_type_check"),
                        ("trekly_post_type_settings", "trekly_post_type_settings_type_check")):
        op.execute(f"ALTER TABLE public.{table} DROP CONSTRAINT {name}")
        op.execute(f"ALTER TABLE public.{table} ADD CONSTRAINT {name} CHECK (post_type IN ({types}))")


def upgrade() -> None:
    op.execute("""
        ALTER TABLE public.hike_logs
          ADD COLUMN activity_type text,
          ADD CONSTRAINT hike_logs_activity_type_check
            CHECK (activity_type IS NULL OR activity_type IN ('hike', 'winter_hike', 'snowshoe', 'xc_ski'))
    """)
    _types(NEW_TYPES)


def downgrade() -> None:
    op.execute("DELETE FROM public.trekly_post_drafts WHERE post_type = 'winter_pick'")
    op.execute("DELETE FROM public.trekly_post_type_settings WHERE post_type = 'winter_pick'")
    _types(OLD_TYPES)
    op.execute("ALTER TABLE public.hike_logs DROP COLUMN IF EXISTS activity_type")
