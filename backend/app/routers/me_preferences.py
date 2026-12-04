"""The signed-in user's private trail preferences, /welcome progress, and the
trail picks those answers drive.

Owner-only: there is no route that shows these to anyone else, and the public
profile (app/routers/public_profiles.py) never reads this table.
"""

from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth import CurrentUser, get_current_user
from app.database import get_db
from app.models.account import Profile, SavedTrail
from app.models.preferences import ProfilePreferences
from app.models.privacy import ProfileSettings
from app.models.trail import Trail
from app import season as season_rules
from app.schemas.trail import SeasonMode
from app.preferences import (
    ONBOARDING_STEPS,
    REGION_SLUGS,
    Preferences,
    recommend,
)
from app.schemas.trail import TrailListItemOut

router = APIRouter(prefix="/api/me", tags=["preferences"])

HikingStyle = Literal["day", "overnight", "both"]
Experience = Literal["new", "few_seasons", "seasoned"]
OnboardingStep = Literal[ONBOARDING_STEPS]  # type: ignore[valid-type]
OnboardingOutcome = Literal["completed", "skipped"]


class OnboardingOut(BaseModel):
    step: str | None
    status: OnboardingOutcome | None
    finished_at: datetime | None


class PreferencesOut(BaseModel):
    hiking_style: HikingStyle | None
    experience: Experience | None
    favourite_regions: list[str]
    onboarding: OnboardingOut
    # Explore's Summer / Winter choice; null follows the season.
    season_mode: SeasonMode | None = None


def _unique_in(allowed: tuple[str, ...], label: str):
    def check(values: list[str] | None) -> list[str] | None:
        if values is None:
            return None
        unknown = [value for value in values if value not in allowed]
        if unknown:
            raise ValueError(f"Unknown {label}: {', '.join(unknown)}")
        # Keep the order they were picked in, once each.
        return list(dict.fromkeys(values))

    return check


class PreferencesUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    hiking_style: HikingStyle | None = None
    experience: Experience | None = None
    favourite_regions: list[str] | None = Field(default=None, max_length=len(REGION_SLUGS))
    onboarding_step: OnboardingStep | None = None
    # Finishing or "Skip for now". Once set it stays: the flow shows once.
    # Either needs an experience level and the profile visibility chosen
    # first (see update_preferences).
    onboarding_status: OnboardingOutcome | None = None
    # Explore's toggle; null goes back to following the season.
    season_mode: SeasonMode | None = None

    _check_regions = field_validator("favourite_regions")(_unique_in(REGION_SLUGS, "region"))

    @field_validator("onboarding_status", mode="before")
    @classmethod
    def _no_reopening(cls, value):
        if value is None:
            raise ValueError("The setup flow can be finished or skipped, not reopened.")
        return value


def get_preferences_row(db: Session, user_id: UUID) -> ProfilePreferences | None:
    return db.get(ProfilePreferences, user_id)


def _ensure_row(db: Session, user_id: UUID) -> ProfilePreferences:
    row = db.get(ProfilePreferences, user_id)
    if row is not None:
        return row
    db.add(ProfilePreferences(user_id=user_id, favourite_regions=[]))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()  # created by a concurrent request
    return db.get(ProfilePreferences, user_id)


def preferences_out(row: ProfilePreferences | None) -> PreferencesOut:
    if row is None:
        return PreferencesOut(
            hiking_style=None,
            experience=None,
            favourite_regions=[],
            onboarding=OnboardingOut(step=None, status=None, finished_at=None),
            season_mode=None,
        )
    return PreferencesOut(
        hiking_style=row.hiking_style,
        experience=row.experience,
        favourite_regions=list(row.favourite_regions or []),
        onboarding=OnboardingOut(
            step=row.onboarding_step, status=row.onboarding_status, finished_at=row.onboarding_finished_at
        ),
        season_mode=row.season_mode,
    )


@router.get("/preferences", response_model=PreferencesOut)
def get_preferences(user: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    return preferences_out(get_preferences_row(db, user.id))


@router.patch("/preferences", response_model=PreferencesOut)
def update_preferences(
    payload: PreferencesUpdate,
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    data = payload.model_dump(exclude_unset=True)
    status = data.pop("onboarding_status", None)
    current = get_preferences_row(db, user.id)
    if status and (current is None or current.onboarding_status is None):
        # Everyone says how much trail time they have: it's what the trail
        # picks lean on most. Only checked while the flow is open, so people
        # who finished or skipped before it was required aren't held to it.
        experience = data["experience"] if "experience" in data else (current.experience if current else None)
        if experience is None:
            raise HTTPException(
                status_code=409,
                detail="Choose how much trail time you have before finishing.",
            )
    if status:
        # Everyone chooses Public or Private: finishing the flow, or leaving it
        # with "Skip for now", needs that answer (it's the last question).
        settings = db.get(ProfileSettings, user.id)
        if settings is None or settings.visibility_chosen_at is None:
            raise HTTPException(
                status_code=409,
                detail="Choose whether your profile is public or private before finishing.",
            )
    row = _ensure_row(db, user.id)
    for field, value in data.items():
        setattr(row, field, value)
    if status and row.onboarding_status is None:
        row.onboarding_status = status
        row.onboarding_finished_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(row)
    return preferences_out(row)


@router.get("/recommendations", response_model=list[TrailListItemOut])
def get_recommendations(
    limit: int = Query(default=5, ge=1, le=12),
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Trails picked for this person from their answers and home province,
    leaving out ones they've already saved."""
    row = get_preferences_row(db, user.id)
    profile = db.get(Profile, user.id)
    prefs = Preferences(
        hiking_style=row.hiking_style if row else None,
        experience=row.experience if row else None,
        favourite_regions=tuple(row.favourite_regions or ()) if row else (),
        home_province=profile.home_province if profile else None,
        # Their own Summer / Winter choice, else the season.
        season=(row.season_mode if row and row.season_mode else season_rules.season_for(season_rules.today())),
    )
    saved = select(SavedTrail.trail_id).where(SavedTrail.user_id == user.id)
    trails = db.scalars(select(Trail).where(Trail.retired_at.is_(None), Trail.id.not_in(saved))).all()
    return [TrailListItemOut.model_validate(trail) for trail in recommend(trails, prefs, limit)]
