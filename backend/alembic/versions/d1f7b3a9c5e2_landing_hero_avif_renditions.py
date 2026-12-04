"""landing hero: originals kept, AVIF + WebP renditions and portrait crops

- landing_hero_images.original_path: the photo as received, in the new
  PRIVATE landing-originals bucket (no policies: only the service-role key
  reads or writes it), so renditions can be remade later.
- landing_hero_images.renditions (jsonb): every published file,
  {"landscape": [{"w", "h", "avif", "webp"}], "portrait": [...],
  "portrait_position": [x, y]} (app/landing_hero.py manifest()). NULL for
  rows made before this that haven't been regenerated.
- full_path / medium_path / small_path also accept the new file names
  (landing/{uuid}-l1600.webp and so on); the old names stay valid.
- the public trail-photos bucket also accepts image/avif.

Revision ID: d1f7b3a9c5e2
Revises: f8c3a1e6d2b4
Create Date: 2026-12-04 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op


revision: str = "d1f7b3a9c5e2"
down_revision: Union[str, Sequence[str], None] = "f8c3a1e6d2b4"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

TABLE = "public.landing_hero_images"
UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
OLD_PATH = r"^landing/[0-9a-f-]{36}-(full|medium|small)\.webp$"
NEW_PATH = rf"^landing/{UUID}-(full|medium|small|l[0-9]{{3,4}}|p[0-9]{{3,4}}x[0-9]{{3,4}})\.webp$"
ORIGINAL = rf"^{UUID}\.(jpg|png|webp)$"
ORIGINALS_BUCKET = "landing-originals"


def _path_checks(pattern: str) -> None:
    for column in ("full_path", "medium_path", "small_path"):
        name = f"landing_hero_images_{column}_check"
        op.execute(f"ALTER TABLE {TABLE} DROP CONSTRAINT {name}")
        op.execute(f"ALTER TABLE {TABLE} ADD CONSTRAINT {name} CHECK ({column} ~ '{pattern}')")


def upgrade() -> None:
    op.execute(
        f"""
        ALTER TABLE {TABLE}
            ADD COLUMN original_path text
                CONSTRAINT landing_hero_images_original_path_check CHECK (original_path ~ '{ORIGINAL}'),
            ADD COLUMN renditions jsonb
                CONSTRAINT landing_hero_images_renditions_check CHECK (
                    renditions IS NULL OR (jsonb_typeof(renditions) = 'object'
                    AND jsonb_typeof(renditions -> 'landscape') = 'array')
                )
        """
    )
    _path_checks(NEW_PATH)
    op.execute(
        "UPDATE storage.buckets SET allowed_mime_types = array_append(allowed_mime_types, 'image/avif') "
        "WHERE id = 'trail-photos' AND allowed_mime_types IS NOT NULL "
        "AND NOT ('image/avif' = ANY (allowed_mime_types))"
    )
    # Private, and no policies: only the service-role key can read or write it.
    op.execute(
        "INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) "
        f"VALUES ('{ORIGINALS_BUCKET}', '{ORIGINALS_BUCKET}', false, 41943040, "
        "ARRAY['image/jpeg','image/png','image/webp']) ON CONFLICT (id) DO NOTHING"
    )


def downgrade() -> None:
    # The originals bucket and any AVIF files are left in place (Storage
    # objects are removed through the Storage API). Rows made since this
    # revision can't satisfy the old path check: they must be removed first.
    op.execute(
        "UPDATE storage.buckets SET allowed_mime_types = array_remove(allowed_mime_types, 'image/avif') "
        "WHERE id = 'trail-photos' AND allowed_mime_types IS NOT NULL"
    )
    _path_checks(OLD_PATH)
    op.execute(f"ALTER TABLE {TABLE} DROP COLUMN IF EXISTS renditions, DROP COLUMN IF EXISTS original_path")
