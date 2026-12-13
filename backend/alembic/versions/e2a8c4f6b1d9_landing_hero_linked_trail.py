"""landing hero: an optional linked trail and a text side per photo

- landing_hero_images.trail_id: the trail the photo shows, for the landing
  page's trail card ("View trail"). Optional; set on /admin/landing-hero.
  ON DELETE SET NULL, so removing a trail just unlinks its photo (trails are
  retired, never deleted, so this is a backstop).
- landing_hero_images.text_side: 'left' (default) or 'right', the side of
  the photo the headline sits on (desktop), so it can go over the darker half.

Revision ID: e2a8c4f6b1d9
Revises: d1f7b3a9c5e2
Create Date: 2026-12-13 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op


revision: str = "e2a8c4f6b1d9"
down_revision: Union[str, Sequence[str], None] = "d1f7b3a9c5e2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE public.landing_hero_images ADD COLUMN trail_id uuid "
        "REFERENCES public.trails(id) ON DELETE SET NULL"
    )
    op.execute("CREATE INDEX landing_hero_images_trail_id_idx ON public.landing_hero_images (trail_id)")
    op.execute(
        "ALTER TABLE public.landing_hero_images ADD COLUMN text_side text NOT NULL DEFAULT 'left' "
        "CONSTRAINT landing_hero_images_text_side_check CHECK (text_side in ('left','right'))"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE public.landing_hero_images DROP COLUMN IF EXISTS text_side")
    op.execute("DROP INDEX IF EXISTS public.landing_hero_images_trail_id_idx")
    op.execute("ALTER TABLE public.landing_hero_images DROP COLUMN IF EXISTS trail_id")
