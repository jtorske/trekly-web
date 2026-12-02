"""winter photos: a separate snow photo slot for winter-listed trails

- trail_winter_photos: same columns and checks as trail_photos. Winter mode
  shows a trail's winter photo when one is approved and falls back to its
  normal photo otherwise; summer mode never reads it. Public read; only the
  backend writes (as trail_photos).
- trail_photo_candidates / trail_photo_reviews: a `season` column ('summer'
  for the normal photo, 'winter' for the winter slot) joins the primary key,
  so a trail can hold both a summer and a winter search and decision.
  Existing rows become 'summer'.

Revision ID: e4b8d1f6a3c7
Revises: c7e1f4a9b3d2
Create Date: 2026-12-01 18:00:00.000000

"""
from typing import Sequence, Union

from alembic import op


revision: str = "e4b8d1f6a3c7"
down_revision: Union[str, Sequence[str], None] = "c7e1f4a9b3d2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

PHOTO_NAME = r"^[0-9a-f-]{36}/[0-9a-f-]{36}-(hero|thumb)\.webp$"


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE public.trail_winter_photos (
            trail_id uuid PRIMARY KEY REFERENCES public.trails (id) ON DELETE RESTRICT,
            source text NOT NULL,
            origin text CHECK (origin IS NULL OR length(origin) BETWEEN 1 AND 80),
            candidate_id text CHECK (candidate_id IS NULL OR length(candidate_id) <= 120),
            photographer text NOT NULL CHECK (length(photographer) BETWEEN 1 AND 200),
            license text CHECK (license IS NULL OR length(license) BETWEEN 1 AND 80),
            license_url text CHECK (license_url IS NULL OR license_url ~ '^https?://'),
            source_url text CHECK (source_url IS NULL OR source_url ~ '^https?://'),
            hero_path text NOT NULL CHECK (hero_path ~ '{PHOTO_NAME}'),
            thumb_path text NOT NULL CHECK (thumb_path ~ '{PHOTO_NAME}'),
            hero_width integer NOT NULL CHECK (hero_width > 0),
            hero_height integer NOT NULL CHECK (hero_height > 0),
            approved_by uuid NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            scope text,
            medium_path text,
            CONSTRAINT trail_winter_photos_source_check
                CHECK (source IN ('commons', 'openverse', 'pixabay', 'pexels', 'owner')),
            CONSTRAINT trail_winter_photos_scope_check
                CHECK (scope IS NULL OR scope IN ('trail', 'nearby', 'park')),
            -- A reused photo must say whose it is, under what license, and where it came from.
            CONSTRAINT trail_winter_photos_credit_check
                CHECK (source = 'owner' OR (license IS NOT NULL AND source_url IS NOT NULL))
        )
        """.replace("{PHOTO_NAME}", PHOTO_NAME)
    )
    op.execute("ALTER TABLE public.trail_winter_photos ENABLE ROW LEVEL SECURITY")
    op.execute(
        'CREATE POLICY "trail_winter_photos_select_all" ON public.trail_winter_photos '
        "FOR SELECT TO anon, authenticated USING (true)"
    )
    op.execute("REVOKE ALL ON public.trail_winter_photos FROM anon, authenticated")
    op.execute("GRANT SELECT ON public.trail_winter_photos TO anon, authenticated")

    for table in ("trail_photo_candidates", "trail_photo_reviews"):
        op.execute(
            f"ALTER TABLE public.{table} ADD COLUMN season text NOT NULL DEFAULT 'summer' "
            f"CONSTRAINT {table}_season_check CHECK (season IN ('summer', 'winter'))"
        )
        op.execute(f"ALTER TABLE public.{table} DROP CONSTRAINT {table}_pkey")
        op.execute(f"ALTER TABLE public.{table} ADD CONSTRAINT {table}_pkey PRIMARY KEY (trail_id, season)")


def downgrade() -> None:
    # Winter rows have no place in the one-slot tables; their Storage files
    # are left behind (remove them through the Storage API first if needed).
    for table in ("trail_photo_candidates", "trail_photo_reviews"):
        op.execute(f"DELETE FROM public.{table} WHERE season <> 'summer'")
        op.execute(f"ALTER TABLE public.{table} DROP CONSTRAINT {table}_pkey")
        op.execute(f"ALTER TABLE public.{table} DROP COLUMN season")
        op.execute(f"ALTER TABLE public.{table} ADD CONSTRAINT {table}_pkey PRIMARY KEY (trail_id)")
    op.execute("DROP TABLE IF EXISTS public.trail_winter_photos")
