"""Trekly Guide plans (migration c7e1f4a9b3d2): goal plans with weekly steps,
and trip plans. Owner-only: the API is the only writer, and clients can
read just their own rows (never the share token hash). Private unless the
owner creates a trip plan's share link.
"""

import uuid

from sqlalchemy import (
    CheckConstraint, Column, Date, DateTime, ForeignKey, Integer, Numeric, SmallInteger, Text, Time, Uuid,
)
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func

from app.database import Base

PLAN_TYPES = ("goal", "trip")
PLAN_STATUSES = ("active", "completed", "abandoned")
STEP_STATUSES = ("upcoming", "done", "skipped", "swapped")
STEP_KINDS = ("build", "recovery", "easy", "back_to_back", "overnight", "goal")
MAX_PARTY = 200
MAX_STEP_NOTE = 300


class GuidePlan(Base):
    __tablename__ = "guide_plans"
    __table_args__ = (
        CheckConstraint("type in ('goal', 'trip')", name="guide_plans_type_check"),
        CheckConstraint("status in ('active', 'completed', 'abandoned')", name="guide_plans_status_check"),
        CheckConstraint("hikes_per_week between 1 and 3", name="guide_plans_hikes_per_week_check"),
        CheckConstraint(f"party is null or length(party) <= {MAX_PARTY}", name="guide_plans_party_check"),
        CheckConstraint("share_token_hash is null or share_expires_at is not null", name="guide_plans_share_check"),
    )

    id = Column(Uuid, primary_key=True, default=uuid.uuid4)
    # Same value as auth.users.id; the FK (cascade) is in the migration.
    user_id = Column(Uuid, nullable=False, index=True)
    type = Column(Text, nullable=False)
    goal_trail_id = Column(Uuid, ForeignKey("trails.id", ondelete="RESTRICT"), nullable=False)
    # Goal: the day of the goal hike. Trip: the trip date.
    target_date = Column(Date, nullable=False)
    status = Column(Text, nullable=False, default="active", server_default="active")
    hikes_per_week = Column(SmallInteger, nullable=False, default=1, server_default="1")
    # Trip plans: the planned start and return (local time at the trailhead), who's going.
    start_time = Column(Time)
    return_time = Column(Time)
    party = Column(Text)
    # "Share trip plan": sha256 of the link's token (the token itself is never stored).
    share_token_hash = Column(Text, unique=True)
    share_expires_at = Column(DateTime(timezone=True))
    share_revoked_at = Column(DateTime(timezone=True))
    completed_at = Column(DateTime(timezone=True))
    # When they answered "Share it to Activity?" after finishing a goal plan.
    share_offer_answered_at = Column(DateTime(timezone=True))
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)

    goal_trail = relationship("Trail")
    steps = relationship("GuidePlanStep", back_populates="plan", cascade="all, delete-orphan",
                         order_by="(GuidePlanStep.planned_date, GuidePlanStep.created_at)")


class GuidePlanStep(Base):
    __tablename__ = "guide_plan_steps"
    __table_args__ = (
        CheckConstraint("week_index between 0 and 60", name="guide_plan_steps_week_check"),
        CheckConstraint("status in ('upcoming', 'done', 'skipped', 'swapped')", name="guide_plan_steps_status_check"),
        CheckConstraint(
            "kind in ('build', 'recovery', 'easy', 'back_to_back', 'overnight', 'goal')",
            name="guide_plan_steps_kind_check",
        ),
        CheckConstraint(f"notes is null or length(notes) <= {MAX_STEP_NOTE}", name="guide_plan_steps_notes_check"),
    )

    id = Column(Uuid, primary_key=True, default=uuid.uuid4)
    plan_id = Column(Uuid, ForeignKey("guide_plans.id", ondelete="CASCADE"), nullable=False, index=True)
    week_index = Column(SmallInteger, nullable=False)
    trail_id = Column(Uuid, ForeignKey("trails.id", ondelete="RESTRICT"), nullable=False)
    planned_date = Column(Date, nullable=False)
    status = Column(Text, nullable=False, default="upcoming", server_default="upcoming")
    kind = Column(Text, nullable=False)
    target_km = Column(Numeric(5, 1))
    target_gain_m = Column(Integer)
    notes = Column(Text)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)

    plan = relationship("GuidePlan", back_populates="steps")
    trail = relationship("Trail")
