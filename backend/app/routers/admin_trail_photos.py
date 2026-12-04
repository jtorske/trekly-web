"""Trail photo review: pick a candidate, reject them all, or upload your own.

Every route requires a signed-in admin (app/admin_access.py: ADMIN_USER_IDS,
or the older PHOTO_ADMIN_USER_IDS). The check runs here on the backend for
every request; the frontend only hides the page. Candidates come from the
trail_photo_candidates table (loaded by scripts/load_photo_candidates.py) and
are looked up by id on the server, so a client can't supply its own image
URL, photographer or license.

Publishing resizes to WebP (app/trail_photos.py), uploads under new names,
then swaps the trail's photo row; the old files are deleted only after the
new row is committed, so a trail is never left pointing at missing files.

Each trail has two photo slots, picked with `?season=`: "summer" (the
default: the trail's normal photo, trail_photos) and "winter" (a snow photo
for winter-listed trails only, trail_winter_photos, shown in winter mode).
Candidates and review decisions are kept per slot.
"""

import logging
from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from app.auth import CurrentUser
from app.admin_access import require_admin
from app.config import TRAIL_CATALOG_COUNTRIES, TRAIL_CATALOG_LIMIT
from app.database import get_db
from app.models.account import Profile
from app.models.trail import Trail
from app.models.trail_photo import PHOTO_MODELS, SCOPE_BY_CONFIDENCE, TrailPhotoCandidates, TrailPhotoReview
from app.schemas.trail import TrailListItemOut, TrailPhotoOut
from app.trail_photos import (
    MAX_SOURCE_BYTES,
    PhotoError,
    PhotoStorage,
    ProcessedPhoto,
    SourceBusy,
    StorageError,
    fetch_image,
    fetch_urls,
    medium_path_for,
    new_paths,
    process_image,
    storage_from_env,
)

router = APIRouter(prefix="/api/admin/trail-photos", tags=["trail photo admin"])
log = logging.getLogger(__name__)

UPLOAD_TYPES = {"image/jpeg", "image/png", "image/webp"}

PhotoSeason = Literal["summer", "winter"]
# ?season=winter works on the winter slot; leaving it out keeps the normal photo.
SeasonParam = Query("summer", description="'summer' (the normal photo) or 'winter' (the winter slot)")


# ---------------------------------------------------------------- dependencies

# The admin area's single check; kept under this name for the routes below.
require_photo_admin = require_admin


def get_photo_storage(_admin: CurrentUser = Depends(require_photo_admin)) -> PhotoStorage:
    storage = storage_from_env()
    if storage is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Photo storage isn't configured on the server (SUPABASE_SERVICE_ROLE_KEY).",
        )
    return storage


def get_image_fetcher():
    return fetch_image


# ---------------------------------------------------------------- candidates

class CandidateOut(BaseModel):
    id: str
    source: str
    origin: str | None = None
    confidence: str
    title: str
    preview_url: str
    image_url: str
    width: int
    height: int
    photographer: str
    license: str
    license_url: str | None = None
    source_url: str
    distance_m: int | None = None
    # What distance_m is measured from: the stored route, or (older searches
    # and trails without a route) the trailhead / catalogue point.
    distance_from: str = "trailhead"
    # Why it got its confidence: "Names Brazeau Lake", "0.4 km from the route".
    match: str | None = None
    # Below the 1600px search minimum: found by the 1024px fallback.
    low_res: bool = False


class ReviewOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    decision: str
    candidate_id: str | None = None
    reviewed_at: datetime | None = None


class ReviewTrailOut(BaseModel):
    trail: TrailListItemOut
    # Which slot this entry reviews: the normal photo, or the winter photo.
    season: PhotoSeason = "summer"
    # The slot's current photo (trail.photo for summer, the winter photo for winter).
    current_photo: TrailPhotoOut | None = None
    destination: str | None = None
    best_confidence: str | None = None
    # What the page selects first: a high/medium candidate, else none (topo).
    default_choice: str | None = None
    candidates: list[CandidateOut] = []
    # When these candidates were loaded; newer than review.reviewed_at means
    # a fresh search the reviewer hasn't seen ("To review" on the page).
    candidates_loaded_at: datetime | None = None
    review: ReviewOut | None = None


class ApproveIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    candidate_id: str = Field(min_length=1, max_length=120)


def is_winter_listed(trail: Trail) -> bool:
    """Only trails listed for winter use (app/trail_winter.py) get a winter photo."""
    return bool(trail.winter_activities)


def _trail_or_404(db: Session, trail_id: UUID, season: PhotoSeason = "summer") -> Trail:
    trail = db.get(Trail, trail_id)
    if trail is None:
        raise HTTPException(status_code=404, detail="Trail not found")
    if season == "winter" and not is_winter_listed(trail):
        raise HTTPException(status_code=422, detail="Only trails listed for winter use get a winter photo.")
    return trail


def _candidate(db: Session, trail: Trail, candidate_id: str, season: PhotoSeason = "summer") -> dict:
    entry = db.get(TrailPhotoCandidates, (trail.id, season))
    for candidate in entry.candidates if entry else []:
        if candidate["id"] == candidate_id:
            return candidate
    raise HTTPException(status_code=404, detail="No candidate with that id for this trail.")


# ---------------------------------------------------------------- publishing

def _record_review(db: Session, trail_id: UUID, decision: str, candidate_id: str | None, admin: CurrentUser,
                   season: PhotoSeason = "summer"):
    review = db.get(TrailPhotoReview, (trail_id, season)) or TrailPhotoReview(trail_id=trail_id, season=season)
    review.decision, review.candidate_id, review.reviewed_by = decision, candidate_id, admin.id
    # The column default covers only the first decision; a later one must move
    # it too, or a re-reviewed trail would look unseen next to newer candidates.
    review.reviewed_at = datetime.now(timezone.utc)
    db.add(review)


def _delete_quietly(storage: PhotoStorage, paths: list[str]) -> None:
    try:
        storage.delete(paths)
    except StorageError as error:
        # The message carries only the HTTP status (see PhotoStorage).
        log.warning("Couldn't delete replaced trail photo files %s: %s", paths, error)


def _publish(db: Session, storage: PhotoStorage, trail: Trail, photo: ProcessedPhoto, credit: dict,
             decision: str, admin: CurrentUser, season: PhotoSeason = "summer"):
    hero_path, thumb_path = new_paths(trail.id)
    medium_path = medium_path_for(hero_path) if photo.medium else None
    new_files = [path for path in (hero_path, thumb_path, medium_path) if path]
    try:
        storage.upload(hero_path, photo.hero)
        storage.upload(thumb_path, photo.thumb)
        if medium_path:
            storage.upload(medium_path, photo.medium)
    except StorageError as error:
        _delete_quietly(storage, new_files)
        raise HTTPException(status_code=502, detail="Couldn't upload the photo to storage. Try again.") from error

    model = PHOTO_MODELS[season]
    row = db.get(model, trail.id)
    old_paths = [path for path in (row.hero_path, row.thumb_path, row.medium_path) if path] if row else []
    row = row or model(trail_id=trail.id)
    for key, value in credit.items():
        setattr(row, key, value)
    row.hero_path, row.thumb_path, row.medium_path = hero_path, thumb_path, medium_path
    row.hero_width, row.hero_height = photo.hero_width, photo.hero_height
    row.approved_by = admin.id
    db.add(row)
    _record_review(db, trail.id, decision, credit.get("candidate_id"), admin, season)
    try:
        db.commit()
    except Exception:
        db.rollback()
        _delete_quietly(storage, new_files)
        raise
    _delete_quietly(storage, old_paths)
    db.refresh(row)
    return row


def _remove_photo(db: Session, storage: PhotoStorage, trail_id: UUID, season: PhotoSeason = "summer") -> None:
    row = db.get(PHOTO_MODELS[season], trail_id)
    if row is None:
        return
    paths = [path for path in (row.hero_path, row.thumb_path, row.medium_path) if path]
    db.delete(row)
    db.flush()
    # Deleted once the caller commits; a failed delete only leaves unreferenced files.
    db.info.setdefault("delete_after_commit", []).extend(paths)


def _commit_removals(db: Session, storage: PhotoStorage) -> None:
    db.commit()
    _delete_quietly(storage, db.info.pop("delete_after_commit", []))


# ---------------------------------------------------------------- routes

@router.get("/me")
def whoami(_admin: CurrentUser = Depends(require_photo_admin)):
    """200 for photo admins (the page uses it to decide whether to render)."""
    return {"admin": True}


@router.get("", response_model=list[ReviewTrailOut])
def review_list(_admin: CurrentUser = Depends(require_photo_admin), db: Session = Depends(get_db)):
    trails = (
        db.query(Trail)
        .filter(
            Trail.retired_at.is_(None),
            Trail.country_code.in_(TRAIL_CATALOG_COUNTRIES),
            Trail.popularity_rank.is_not(None),
            Trail.popularity_rank <= TRAIL_CATALOG_LIMIT,
        )
        .order_by(Trail.popularity_rank, Trail.name)
        .all()
    )
    reviews = {(r.trail_id, r.season): r for r in db.query(TrailPhotoReview).all()}
    found = {(r.trail_id, r.season): r for r in db.query(TrailPhotoCandidates).all()}
    out = []
    for trail in trails:
        # Every trail has the normal slot; winter-listed trails a winter one too.
        slots = [("summer", trail.photo)] + ([("winter", trail.winter_photo)] if is_winter_listed(trail) else [])
        for season, current in slots:
            entry = found.get((trail.id, season))
            review = reviews.get((trail.id, season))
            out.append(ReviewTrailOut(
                trail=TrailListItemOut.model_validate(trail),
                season=season,
                current_photo=TrailPhotoOut.model_validate(current) if current is not None else None,
                destination=entry.destination if entry else None,
                best_confidence=entry.best_confidence if entry else None,
                default_choice=entry.default_choice if entry else None,
                candidates=[CandidateOut.model_validate(c) for c in (entry.candidates if entry else [])],
                candidates_loaded_at=entry.loaded_at if entry else None,
                review=ReviewOut.model_validate(review) if review else None,
            ))
    return out


@router.post("/{trail_id}/approve", response_model=TrailPhotoOut)
def approve(
    trail_id: UUID,
    body: ApproveIn,
    season: PhotoSeason = SeasonParam,
    admin: CurrentUser = Depends(require_photo_admin),
    storage: PhotoStorage = Depends(get_photo_storage),
    fetch=Depends(get_image_fetcher),
    db: Session = Depends(get_db),
):
    trail = _trail_or_404(db, trail_id, season)
    candidate = _candidate(db, trail, body.candidate_id, season)
    photo, problem = None, None
    for url in fetch_urls(candidate):
        try:
            photo = process_image(fetch(url))
            break
        except SourceBusy as busy:
            raise HTTPException(
                status_code=503, detail=f"{busy} Nothing was changed.",
                headers={"Retry-After": str(busy.retry_after)},
            ) from None
        except PhotoError as error:
            problem = error  # try the next URL (the original after a thumbnail)
    if photo is None:
        raise HTTPException(status_code=422, detail=str(problem))
    credit = {
        "source": candidate["source"],
        "origin": candidate.get("origin"),
        "candidate_id": candidate["id"],
        "photographer": candidate["photographer"][:200],
        "license": candidate["license"][:80],
        "license_url": candidate.get("license_url"),
        "source_url": candidate["source_url"],
        # A park-level candidate is credited as a photo of the park.
        "scope": SCOPE_BY_CONFIDENCE.get(candidate.get("confidence"), "park"),
    }
    if season == "winter":
        # What it shows when it isn't the trail itself ("Lake Louise in winter").
        credit["caption"] = (candidate.get("caption") or "").strip()[:120] or None
    return _publish(db, storage, trail, photo, credit, "approved", admin, season)


@router.post("/{trail_id}/reject", status_code=status.HTTP_204_NO_CONTENT)
def reject(
    trail_id: UUID,
    season: PhotoSeason = SeasonParam,
    admin: CurrentUser = Depends(require_photo_admin),
    storage: PhotoStorage = Depends(get_photo_storage),
    db: Session = Depends(get_db),
):
    """No candidate is good enough: the trail shows the topo fallback (for
    the winter slot: its normal photo). A photo you uploaded yourself is
    kept; remove it with DELETE /photo."""
    trail = _trail_or_404(db, trail_id, season)
    current = db.get(PHOTO_MODELS[season], trail.id)
    if current is not None and current.source != "owner":
        _remove_photo(db, storage, trail.id, season)
    _record_review(db, trail.id, "rejected", None, admin, season)
    _commit_removals(db, storage)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/{trail_id}/photo", status_code=status.HTTP_204_NO_CONTENT)
def remove_photo(
    trail_id: UUID,
    season: PhotoSeason = SeasonParam,
    _admin: CurrentUser = Depends(require_photo_admin),
    storage: PhotoStorage = Depends(get_photo_storage),
    db: Session = Depends(get_db),
):
    # No winter-listing check: a winter photo can always be taken down.
    _trail_or_404(db, trail_id)
    _remove_photo(db, storage, trail_id, season)
    db.query(TrailPhotoReview).filter(TrailPhotoReview.trail_id == trail_id,
                                      TrailPhotoReview.season == season).delete()
    _commit_removals(db, storage)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put("/{trail_id}/upload", response_model=TrailPhotoOut)
async def upload_own(
    trail_id: UUID,
    request: Request,
    season: PhotoSeason = SeasonParam,
    admin: CurrentUser = Depends(require_photo_admin),
    storage: PhotoStorage = Depends(get_photo_storage),
    db: Session = Depends(get_db),
):
    """Your own photo for any trail, as the raw request body (JPEG, PNG or
    WebP), credited to your profile's display name."""
    content_type = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    if content_type not in UPLOAD_TYPES:
        raise HTTPException(status_code=415, detail="Use a JPEG, PNG or WebP image.")
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > MAX_SOURCE_BYTES:
            raise HTTPException(status_code=413, detail="That image is over 40 MB.")

    def work():
        trail = _trail_or_404(db, trail_id, season)
        profile = db.get(Profile, admin.id)
        name = (profile.display_name or profile.username) if profile else None
        if not name:
            raise HTTPException(status_code=400, detail="Add a display name to your profile first; it's used for the photo credit.")
        try:
            photo = process_image(bytes(data))
        except PhotoError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        credit = {"source": "owner", "origin": None, "candidate_id": None, "photographer": name[:200],
                  "license": None, "license_url": None, "source_url": None, "scope": None}
        if season == "winter":
            credit["caption"] = None  # your own photo of the trail
        return _publish(db, storage, trail, photo, credit, "uploaded", admin, season)

    return await run_in_threadpool(work)
