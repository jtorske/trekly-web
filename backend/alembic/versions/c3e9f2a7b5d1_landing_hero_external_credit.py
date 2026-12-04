"""landing hero: photos uploaded from another source (Pexels, Unsplash, ...)

landing_hero_images.source gains 'external': an admin upload of someone
else's photo, credited "Photo: <author> on <site>" with the site taken from
source_url. It must link its source page; the licence link is optional
(an "Other" licence may have none). Commons / Openverse rows still need both.

Revision ID: c3e9f2a7b5d1
Revises: b7e2c4a9f1d3
Create Date: 2026-12-04 10:00:00.000000

"""
from typing import Sequence, Union

from alembic import op


revision: str = "c3e9f2a7b5d1"
down_revision: Union[str, Sequence[str], None] = "b7e2c4a9f1d3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

TABLE = "public.landing_hero_images"


def _constraints(sources: str, credit: str) -> None:
    op.execute(f"ALTER TABLE {TABLE} DROP CONSTRAINT landing_hero_images_credit_check")
    op.execute(f"ALTER TABLE {TABLE} DROP CONSTRAINT landing_hero_images_source_check")
    op.execute(f"ALTER TABLE {TABLE} ADD CONSTRAINT landing_hero_images_source_check CHECK (source IN ({sources}))")
    op.execute(f"ALTER TABLE {TABLE} ADD CONSTRAINT landing_hero_images_credit_check CHECK ({credit})")


def upgrade() -> None:
    _constraints(
        "'commons', 'openverse', 'owner', 'external'",
        "source = 'owner'"
        " OR (source = 'external' AND source_url IS NOT NULL)"
        " OR (license_url IS NOT NULL AND source_url IS NOT NULL)",
    )


def downgrade() -> None:
    # External photos become the owner's uploads again (their credit columns are kept).
    op.execute(f"UPDATE {TABLE} SET source = 'owner' WHERE source = 'external'")
    _constraints(
        "'commons', 'openverse', 'owner'",
        "source = 'owner' OR (license_url IS NOT NULL AND source_url IS NOT NULL)",
    )
