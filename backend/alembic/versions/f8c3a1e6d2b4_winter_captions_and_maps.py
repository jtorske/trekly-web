"""winter photo captions and winter route maps

- trail_winter_photos.caption: what a winter photo shows when it isn't the
  trail itself ("Lake Louise in winter", "Fundy National Park in winter").
  Copied from the reviewed candidate on approval; the site shows it in the
  credit line and the alt text. Null for a photo of the trail itself.
- trail_route_maps.has_winter: the map's winter-styled copy (navy, white
  route line) was uploaded next to it as route-map-{hash}-winter-{hero,
  medium,thumb}.webp. Winter mode shows it for a winter-listed trail with no
  winter photo, instead of a summer photo.

Revision ID: f8c3a1e6d2b4
Revises: c3e9f2a7b5d1
Create Date: 2026-12-03 23:30:00.000000

"""
from typing import Sequence, Union

from alembic import op


revision: str = "f8c3a1e6d2b4"
down_revision: Union[str, Sequence[str], None] = "c3e9f2a7b5d1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE public.trail_winter_photos
            ADD COLUMN caption text
            CONSTRAINT trail_winter_photos_caption_check CHECK (caption IS NULL OR length(caption) BETWEEN 1 AND 120)
        """
    )
    op.execute("ALTER TABLE public.trail_route_maps ADD COLUMN has_winter boolean NOT NULL DEFAULT false")


def downgrade() -> None:
    op.execute("ALTER TABLE public.trail_route_maps DROP COLUMN has_winter")
    op.execute("ALTER TABLE public.trail_winter_photos DROP COLUMN caption")
