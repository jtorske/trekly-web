"""The landing page's hero rotation: photos and per-season settings.

Rows are written only by the API after the admin check
(app/routers/admin_landing_hero.py); clients may read active photos and the
settings (migrations b7e2c4a9f1d3, c3e9f2a7b5d1, d1f7b3a9c5e2, e2a8c4f6b1d9). Renditions live in the
public trail-photos bucket under landing/; originals in the private
landing-originals bucket (app/landing_hero.py).
"""

import uuid

from sqlalchemy import JSON, Boolean, CheckConstraint, Column, DateTime, Float, ForeignKey, Index, Integer, Text, Uuid
from sqlalchemy.orm import relationship
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.sql import func

from app.database import Base

HERO_SEASONS = ("winter", "summer")
# 'all' photos show in both seasons.
IMAGE_SEASONS = (*HERO_SEASONS, "all")
# "external": an admin upload of someone else's photo (Pexels, Unsplash, ...).
IMAGE_SOURCES = ("commons", "openverse", "owner", "external")


class LandingHeroImage(Base):
    __tablename__ = "landing_hero_images"
    __table_args__ = (
        CheckConstraint("season in ('winter','summer','all')", name="landing_hero_images_season_check"),
        CheckConstraint("source in ('commons','openverse','owner','external')", name="landing_hero_images_source_check"),
        CheckConstraint("focal_x between 0 and 100", name="landing_hero_images_focal_x_check"),
        CheckConstraint("focal_y between 0 and 100", name="landing_hero_images_focal_y_check"),
        CheckConstraint(
            "source = 'owner' or (source = 'external' and source_url is not null)"
            " or (license_url is not null and source_url is not null)",
            name="landing_hero_images_credit_check",
        ),
        CheckConstraint("not active or length(trim(alt_text)) > 0", name="landing_hero_images_active_alt_check"),
        CheckConstraint("text_side in ('left','right')", name="landing_hero_images_text_side_check"),
        Index("landing_hero_images_trail_id_idx", "trail_id"),
    )

    id = Column(Uuid, primary_key=True, default=uuid.uuid4)
    season = Column(Text, nullable=False)
    # WebP files for previews and older clients: landing/{uuid}-l1600.webp, -l1080, -l640
    # (rows made before d1f7b3a9c5e2: landing/{uuid}-full.webp (1920 px), -medium, -small).
    full_path = Column(Text, nullable=False)
    medium_path = Column(Text, nullable=False)
    small_path = Column(Text, nullable=False)
    # Every AVIF / WebP file: {"landscape": [{"w", "h", "avif", "webp"}, ...],
    # "portrait": [...], "portrait_position": [x, y]} (app.landing_hero.manifest).
    # None for rows made before d1f7b3a9c5e2 that haven't been regenerated.
    renditions = Column(JSON().with_variant(JSONB(), "postgresql"))
    # The photo as received, in the private landing-originals bucket: {uuid}.jpg / .png / .webp.
    original_path = Column(Text)
    # The original's size.
    width = Column(Integer, nullable=False)
    height = Column(Integer, nullable=False)
    # Percent across / down: the CSS object-position, so phones crop around it.
    focal_x = Column(Float, nullable=False, default=50.0, server_default="50")
    focal_y = Column(Float, nullable=False, default=50.0, server_default="50")
    # Where it is, shown subtly: "Emerald Lake, Yoho".
    title = Column(Text)
    author = Column(Text, nullable=False)
    license = Column(Text, nullable=False)
    license_url = Column(Text)
    source_url = Column(Text)
    source = Column(Text, nullable=False)
    alt_text = Column(Text, nullable=False, default="", server_default="")
    # The trail the photo shows (optional): the landing page's trail card
    # links to it. Unlinked if the trail row ever goes.
    trail_id = Column(Uuid, ForeignKey("trails.id", ondelete="SET NULL"))
    trail = relationship("Trail", lazy="selectin", viewonly=True)
    # Which side of the photo the headline sits on (desktop): over the darker half.
    text_side = Column(Text, nullable=False, default="left", server_default="left")
    sort_order = Column(Integer, nullable=False, default=0, server_default="0")
    active = Column(Boolean, nullable=False, default=False, server_default="false")
    created_by = Column(Uuid, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class LandingHeroSettings(Base):
    __tablename__ = "landing_hero_settings"
    __table_args__ = (
        CheckConstraint("season in ('winter','summer')", name="landing_hero_settings_season_check"),
        CheckConstraint("interval_ms between 3000 and 30000", name="landing_hero_settings_interval_check"),
        CheckConstraint("transition in ('crossfade')", name="landing_hero_settings_transition_check"),
        CheckConstraint("transition_ms between 200 and 3000", name="landing_hero_settings_transition_ms_check"),
    )

    season = Column(Text, primary_key=True)
    interval_ms = Column(Integer, nullable=False, default=7000, server_default="7000")
    transition = Column(Text, nullable=False, default="crossfade", server_default="crossfade")
    transition_ms = Column(Integer, nullable=False, default=1000, server_default="1000")
    rotate = Column(Boolean, nullable=False, default=True, server_default="true")
    updated_by = Column(Uuid)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
