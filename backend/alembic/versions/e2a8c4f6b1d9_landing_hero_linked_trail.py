"""landing hero: an optional linked trail per photo

- landing_hero_images.trail_id: the trail the photo shows, for the landing
  page's trail card ("View trail"). Optional; set on /admin/landing-hero.
  ON DELETE SET NULL, so removing a trail just unlinks its photo (trails are
  retired, never deleted, so this is a backstop).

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


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS public.landing_hero_images_trail_id_idx")
    op.execute("ALTER TABLE public.landing_hero_images DROP COLUMN IF EXISTS trail_id")
