"""The signed-in user's profile, saved trails and account lifecycle.

Identity always comes from the verified access token. Saved trails are
bookmarks — they are not trips, packing lists or completed hikes.
"""

import logging
import re
from datetime import datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Response, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import delete, func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from app.account_emails import account_deleted_email
from app.admin_access import is_admin
from app import follows
from app.auth import CurrentUser, get_current_user
from app.database import get_db
from app.notify import EmailSender, get_account_email_sender
from app.models.comment import ActivityComment
from app.models.guide_chat import GuideChatUsage
from app.models.guide_plan import GuidePlan, GuidePlanStep
from app.models.account import Profile, SavedTrail
from app.models.availability import AvailabilityAlert
from app.models.hike_log import HikeLog
from app.models.nudge import NudgeDismissal
from app.models.preferences import ProfilePreferences
from app.models.privacy import ProfileModeration, ProfileReport, ProfileSettings
from app.models.setup import GearSetup
from app.models.social import Follow, Notification, NotificationPreferences
from app.models.trail import Trail
from app.models.user_gear import UserGearItem
from app.models.visit_streak import VisitStreak
from app.moderation import (
    Services, content_removed, ensure_can_add_photo, ensure_can_publish, get_moderation_services,
    record_screening, restriction, review_state, run_screening, unchanged, withheld_items,
)
from app.moderation_config import APPEAL_EMAIL
from app.models.moderation import AccountRestriction, ModerationItem
from app.privacy import visibility
from app.provinces import HomeProvince
from app.usernames import RESERVED_MESSAGE, REQUIRED_MESSAGE, TAKEN_MESSAGE, is_taken, normalize, rule_problem
from app.schemas.trail import TrailListItemOut

router = APIRouter(prefix="/api/me", tags=["account"])

# Matches what the client uploads after cropping/re-encoding (see migration 9a769eeb0dae).
AVATAR_NAME = re.compile(r"^[0-9a-f-]{36}\.(?:webp|jpg)$")
DELETE_CONFIRMATION = "delete my account"


UnitSystem = Literal["metric", "imperial"]


class ProfileCounts(BaseModel):
    saved_trails: int
    gear_items: int
    followers: int = 0
    following: int = 0
    # Waiting for their approval (private profiles).
    follow_requests: int = 0


class ProfileOut(BaseModel):
    id: UUID
    email: str | None
    display_name: str | None
    username: str | None
    bio: str | None
    home_region: str | None
    home_province: HomeProvince | None
    avatar_path: str | None
    units: UnitSystem | None
    member_since: datetime | None
    counts: ProfileCounts
    # "public" once the profile has a username and isn't set to private.
    visibility: Literal["public", "private"]
    # In ADMIN_USER_IDS: the app shows an Admin link. Only a hint for the UI;
    # every admin route checks again (app/admin_access.py).
    is_admin: bool
    # The /welcome setup flow still has to run: no username yet, or never
    # finished or skipped. Owner-only, like everything on this route.
    onboarding_pending: bool
    # Their bio or profile photo is held for review ("pending") or was
    # removed by a moderator ("hidden"); others don't see it (app/moderation.py).
    review: Literal["pending", "hidden"] | None = None
    review_parts: list[Literal["bio", "avatar"]] = []


def _clean(value):
    if isinstance(value, str):
        value = " ".join(value.split())
        return value or None
    return value


class ProfileUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    display_name: str | None = Field(default=None, max_length=60)
    username: str | None = Field(default=None, max_length=30)
    bio: str | None = Field(default=None, max_length=280)
    home_region: str | None = Field(default=None, max_length=80)
    # None is "Prefer not to say".
    home_province: HomeProvince | None = None
    avatar_path: str | None = Field(default=None, max_length=200)
    units: UnitSystem | None = None

    _clean_fields = field_validator("display_name", "home_region", mode="before")(_clean)

    @field_validator("bio", mode="before")
    @classmethod
    def _clean_bio(cls, value):
        if isinstance(value, str):
            value = value.strip()
            return value or None
        return value

    @field_validator("username", mode="before")
    @classmethod
    def _clean_username(cls, value):
        # Every account keeps a username once it has one; it can change, not go away.
        if value is None or (isinstance(value, str) and not value.strip()):
            raise ValueError(REQUIRED_MESSAGE)
        if isinstance(value, str):
            value = normalize(value)
            problem = rule_problem(value)
            if problem:
                raise ValueError(problem)
        return value


class SavedTrailOut(BaseModel):
    trail: TrailListItemOut
    saved_at: datetime


class DeleteAccountIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    confirm: str


def _is_postgres(db: Session) -> bool:
    return db.get_bind().dialect.name == "postgresql"


def _ensure_profile(db: Session, user_id: UUID) -> Profile:
    """The signup trigger creates profiles; this self-heals any that are missing."""
    profile = db.get(Profile, user_id)
    if profile is not None:
        return profile
    profile = Profile(id=user_id)
    db.add(profile)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()  # created concurrently by the trigger or another request
    return db.get(Profile, user_id)


def _profile_out(db: Session, user: CurrentUser, profile: Profile) -> ProfileOut:
    member_since = None
    if _is_postgres(db):
        member_since = db.scalar(
            text("select created_at from auth.users where id = :id"), {"id": user.id}
        )
    counts = ProfileCounts(
        saved_trails=db.scalar(
            select(func.count()).select_from(SavedTrail).where(SavedTrail.user_id == user.id)
        )
        or 0,
        gear_items=db.scalar(
            select(func.count()).select_from(UserGearItem).where(UserGearItem.user_id == user.id)
        )
        or 0,
        followers=follows.follower_count(db, user.id),
        following=follows.following_count(db, user.id),
        follow_requests=follows.request_count(db, user.id),
    )
    held = withheld_items(db, ("bio", "avatar", "profile"), [profile.id])
    bio_item, avatar_item, profile_item = (held.get((kind, profile.id)) for kind in ("bio", "avatar", "profile"))
    bio, avatar, parts = profile.bio, profile.avatar_path, []
    if bio is None and (bio_item or (profile_item and profile_item.text)):
        bio = (bio_item or profile_item).text
        parts.append("bio")
    if avatar is None and (avatar_item or (profile_item and profile_item.photo_path)):
        avatar = (avatar_item or profile_item).photo_path
        parts.append("avatar")
    return ProfileOut(
        id=profile.id,
        email=user.email,
        display_name=profile.display_name,
        username=profile.username,
        bio=bio,
        home_region=profile.home_region,
        home_province=profile.home_province,
        avatar_path=avatar,
        review=review_state(bio_item, avatar_item, profile_item),
        review_parts=parts,
        units=profile.units,
        member_since=member_since or profile.created_at,
        counts=counts,
        visibility="public" if visibility(db, profile).public else "private",
        is_admin=is_admin(user.id),
        onboarding_pending=_onboarding_pending(db, profile),
    )


def _onboarding_pending(db: Session, profile: Profile) -> bool:
    if not profile.username:
        return True
    row = db.get(ProfilePreferences, profile.id)
    return row is None or row.onboarding_status is None


@router.get("/profile", response_model=ProfileOut)
def get_profile(user: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    return _profile_out(db, user, _ensure_profile(db, user.id))


@router.patch("/profile", response_model=ProfileOut)
def update_profile(
    payload: ProfileUpdate,
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
    services: Services = Depends(get_moderation_services),
):
    profile = _ensure_profile(db, user.id)
    data = payload.model_dump(exclude_unset=True)
    if data.get("avatar_path") is not None:
        folder, _, name = data["avatar_path"].partition("/")
        if folder != str(user.id) or not AVATAR_NAME.match(name):
            raise HTTPException(status_code=422, detail="Avatars must be uploaded to your own folder.")
    _moderate_profile(db, services, user.id, profile, data)
    if data.get("username") and is_taken(db, data["username"], by_other_than=user.id):
        raise HTTPException(status_code=409, detail=TAKEN_MESSAGE)
    for field, value in data.items():
        setattr(profile, field, value)
    try:
        db.commit()
    except IntegrityError as error:
        db.rollback()
        # The database's reserved-name trigger, or a lost race for the same username.
        if "username_reserved" in str(error.orig):
            raise HTTPException(status_code=422, detail=RESERVED_MESSAGE) from error
        raise HTTPException(status_code=409, detail=TAKEN_MESSAGE) from error
    services.run_after_commit()
    db.refresh(profile)
    return _profile_out(db, user, profile)


# (moderation kind, column, item attribute) for the profile's screened fields.
PROFILE_SCREENED = (("bio", "bio", "text"), ("avatar", "avatar_path", "photo_path"))


def _moderate_profile(db: Session, services: Services, user_id: UUID, profile: Profile, data: dict) -> None:
    """Screens a new bio or profile photo. Held ones are taken out of `data`,
    so their column stays empty while they wait; re-sending the held value
    changes nothing."""
    if not any(column in data for _, column, _ in PROFILE_SCREENED):
        return
    held = withheld_items(db, ("bio", "avatar", "profile"), [profile.id])
    for kind, column, attribute in PROFILE_SCREENED:
        if column not in data:
            continue
        new, current = data[column], getattr(profile, column)
        own, whole = held.get((kind, profile.id)), held.get(("profile", profile.id))
        if new == current or unchanged(own, new, attribute) or unchanged(whole, new, attribute):
            data.pop(column)
            continue
        ensure_can_publish(db, user_id)
        if new is None:
            content_removed(db, kind, profile.id)
            continue
        if kind == "avatar":
            ensure_can_add_photo(db, user_id)
        verdict = run_screening(services, kind, new if attribute == "text" else None,
                                new if attribute == "photo_path" else None)
        outcome = record_screening(db, services, verdict, kind=kind, target_id=profile.id, author_id=user_id,
                                   **{attribute: new})
        if not outcome.publish:
            data[column] = None


@router.get("/saved-trails", response_model=list[SavedTrailOut])
def list_saved_trails(user: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.scalars(
        select(SavedTrail)
        .where(SavedTrail.user_id == user.id)
        .options(joinedload(SavedTrail.trail))
        .order_by(SavedTrail.created_at.desc())
    ).all()
    return [
        SavedTrailOut(trail=TrailListItemOut.model_validate(row.trail), saved_at=row.created_at)
        for row in rows
    ]


@router.put("/saved-trails/{trail_id}", response_model=SavedTrailOut)
def save_trail(
    trail_id: UUID,
    response: Response,
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Idempotent: saving an already-saved trail returns 200 with the existing bookmark."""
    trail = db.get(Trail, trail_id)
    if trail is None:
        raise HTTPException(status_code=404, detail="Trail not found")
    existing = db.get(SavedTrail, (user.id, trail_id))
    if existing is None:
        existing = SavedTrail(user_id=user.id, trail_id=trail_id)
        db.add(existing)
        try:
            db.commit()
            response.status_code = status.HTTP_201_CREATED
        except IntegrityError:
            db.rollback()  # a concurrent duplicate request saved it first
        existing = db.get(SavedTrail, (user.id, trail_id))
    return SavedTrailOut(trail=TrailListItemOut.model_validate(trail), saved_at=existing.created_at)


@router.delete("/saved-trails/{trail_id}", status_code=status.HTTP_204_NO_CONTENT)
def unsave_trail(
    trail_id: UUID,
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Idempotent: removing a trail that isn't saved still returns 204."""
    db.execute(
        delete(SavedTrail).where(SavedTrail.user_id == user.id, SavedTrail.trail_id == trail_id)
    )
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("", status_code=status.HTTP_204_NO_CONTENT)
def delete_account(
    payload: DeleteAccountIn,
    background: BackgroundTasks,
    user: CurrentUser = Depends(get_current_user),
    db: Session = Depends(get_db),
    sender: EmailSender = Depends(get_account_email_sender),
):
    """Permanently delete the account and everything it owns.

    Removes the user's gear inventory, saved trails, journal and profile, then the
    Supabase auth user itself. Uploaded photos are removed by the client
    through the Storage API beforehand (Storage files can't be deleted from
    SQL without orphaning the underlying objects). Shared catalogue data is
    never touched.

    Once it has committed, the "account deleted" email goes to the address
    the account had, read before the auth user is removed. A failed send is
    logged and never undoes or fails the deletion.
    """
    if payload.confirm.strip().lower() != DELETE_CONFIRMATION:
        raise HTTPException(
            status_code=422, detail=f'Type "{DELETE_CONFIRMATION}" to confirm.'
        )
    # A locked account's data is kept for the authorities (app/moderation.py).
    if restriction(db, user.id) == "locked":
        raise HTTPException(status_code=403, detail=f"This account is locked. Contact {APPEAL_EMAIL}.")
    for setup in db.scalars(select(GearSetup).where(GearSetup.user_id == user.id)):
        db.delete(setup)
    db.flush()
    db.execute(delete(UserGearItem).where(UserGearItem.user_id == user.id))
    db.execute(delete(SavedTrail).where(SavedTrail.user_id == user.id))
    db.execute(delete(GuideChatUsage).where(GuideChatUsage.user_id == user.id))
    plan_ids = select(GuidePlan.id).where(GuidePlan.user_id == user.id)
    db.execute(delete(GuidePlanStep).where(GuidePlanStep.plan_id.in_(plan_ids)))
    db.execute(delete(GuidePlan).where(GuidePlan.user_id == user.id))
    # Their comments (and the replies under them); auth.users' cascade does it
    # too, but not every database has that foreign key.
    db.execute(delete(ActivityComment).where(ActivityComment.user_id == user.id))
    db.execute(delete(HikeLog).where(HikeLog.user_id == user.id))
    db.execute(delete(ProfileReport).where(
        (ProfileReport.reporter_id == user.id) | (ProfileReport.profile_id == user.id)
    ))
    # Follows both ways, and requests sent or received; notifications to and from them.
    db.execute(delete(Follow).where((Follow.follower_id == user.id) | (Follow.followee_id == user.id)))
    db.execute(delete(Notification).where((Notification.user_id == user.id) | (Notification.actor_id == user.id)))
    db.execute(delete(NotificationPreferences).where(NotificationPreferences.user_id == user.id))
    db.execute(delete(ProfileModeration).where(ProfileModeration.user_id == user.id))
    # Moderation records go too, except child-safety evidence, which the law says to keep.
    db.execute(delete(ModerationItem).where(ModerationItem.author_id == user.id, ModerationItem.child_safety.is_(False)))
    db.execute(delete(AccountRestriction).where(AccountRestriction.user_id == user.id))
    db.execute(delete(ProfileSettings).where(ProfileSettings.user_id == user.id))
    db.execute(delete(VisitStreak).where(VisitStreak.user_id == user.id))
    db.execute(delete(NudgeDismissal).where(NudgeDismissal.user_id == user.id))
    db.execute(delete(ProfilePreferences).where(ProfilePreferences.user_id == user.id))
    # Alerts cascade with auth.users on Postgres; not every database has that key.
    db.execute(delete(AvailabilityAlert).where(AvailabilityAlert.user_id == user.id))
    db.execute(delete(Profile).where(Profile.id == user.id))
    address = user.email
    if _is_postgres(db):
        # The account's current address (the token's can be from before an email change).
        address = db.scalar(text("select email from auth.users where id = :id"), {"id": user.id}) or address
        db.execute(text("delete from auth.users where id = :id"), {"id": user.id})
    db.commit()
    if address:
        background.add_task(_send_deleted_email, sender, address)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


logger = logging.getLogger(__name__)


def _send_deleted_email(sender: EmailSender, address: str) -> None:
    try:
        sender.send(account_deleted_email(address))
    except Exception as error:  # noqa: BLE001  (runs after the response; the account is already gone)
        # The type only: a provider's error text can repeat the address.
        logger.warning("account deleted email failed (%s)", type(error).__name__)
