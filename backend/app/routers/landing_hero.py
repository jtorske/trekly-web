"""The landing hero rotation: a public read for the landing page, and the admin's editor.

GET /api/landing-hero is public: both seasons' active photos (each season's
own plus the 'all' ones, in order, at most MAX_PER_SEASON) and settings, so
the landing page needs one request whatever the season. Everything under
/api/admin/landing-hero needs an admin (app/admin_access.py), and every
change is written to admin_audit_log in the same transaction.

Candidates are looked up on the server: winter-queue candidates by id from
trail_photo_candidates, search results re-read from Commons / Openverse by
id. A client never supplies an image URL, author or licence for those; only
an upload from another source (and the admin's credit edits) name them.
"""

import logging
from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app import landing_hero as hero
from app.admin_access import audit, require_admin
from app.auth import CurrentUser
from app.database import get_db
from app.models.account import Profile
from app.models.landing_hero import HERO_SEASONS, LandingHeroImage, LandingHeroSettings
from app.models.trail import Trail
from app.models.trail_photo import TrailPhotoCandidates, TrailPhotoReview
from app.routers.trails import route_trailhead
from app.schemas.trail import TrailheadOut
from app.routers.admin_trail_photos import get_image_fetcher
from app.trail_photos import (
    MAX_SOURCE_BYTES,
    PhotoError,
    PhotoStorage,
    SourceBusy,
    StorageError,
    public_photo_url,
    storage_from_env,
)

router = APIRouter(prefix="/api/landing-hero", tags=["landing hero"])
admin_router = APIRouter(prefix="/api/admin/landing-hero", tags=["landing hero admin"])
log = logging.getLogger(__name__)

UPLOAD_TYPES = {"image/jpeg", "image/png", "image/webp"}
HeroSeason = Literal["winter", "summer"]
ImageSeason = Literal["winter", "summer", "all"]


# ---------------------------------------------------------------- schemas

class SettingsOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    interval_ms: int = 7000
    transition: str = "crossfade"
    transition_ms: int = 1000
    rotate: bool = True


class RenditionOut(BaseModel):
    w: int
    h: int
    webp: str
    avif: str | None


class SourcesOut(BaseModel):
    """Every file of a photo, for the landing page's <picture>: the photo as
    shot for wide screens, a 9:16 crop around the focal point for portrait ones."""
    landscape: list[RenditionOut]
    portrait: list[RenditionOut]
    # The focal point inside the portrait crop (percent): its object-position.
    portrait_x: float
    portrait_y: float


class HeroTrailOut(BaseModel):
    """The photo's linked trail, for the landing page's trail card: its
    facts, and where to read today's weather (the browser asks Open-Meteo)."""
    id: UUID
    slug: str
    name: str
    park_name: str | None
    terrain: str
    distance_km: float | None
    route_type: str | None
    typical_duration_nights: int | None
    winter_activities: list[str]
    winter_route_ends: str | None
    latitude: float | None
    longitude: float | None
    max_elevation_m: int | None
    trailhead: TrailheadOut | None


def _trail_out(trail: Trail | None) -> HeroTrailOut | None:
    # A retired trail has no page to link to: the card falls back to the credit.
    if trail is None or trail.retired_at is not None:
        return None
    num = lambda v: float(v) if v is not None else None  # noqa: E731
    return HeroTrailOut(
        id=trail.id, slug=trail.slug, name=trail.name, park_name=trail.park_name,
        terrain=trail.terrain_difficulty, distance_km=num(trail.distance_km), route_type=trail.route_type,
        typical_duration_nights=trail.typical_duration_nights,
        winter_activities=list(trail.winter_activities or []), winter_route_ends=trail.winter_route_ends,
        latitude=num(trail.latitude), longitude=num(trail.longitude), max_elevation_m=trail.max_elevation_m,
        trailhead=route_trailhead(trail),
    )


class ImageOut(BaseModel):
    id: UUID
    url: str
    medium_url: str
    small_url: str
    width: int
    height: int
    focal_x: float
    focal_y: float
    title: str | None
    author: str
    license: str
    license_url: str | None
    source_url: str | None
    # 'external' credits read "Photo: <author> on <site of source_url>".
    source: str
    alt: str
    # None for photos made before the AVIF renditions (url etc. still work).
    sources: SourcesOut | None = None
    # The trail it shows, when the admin linked one (and it isn't retired).
    trail: HeroTrailOut | None = None
    # The side the headline sits on (desktop).
    text_side: str = "left"


class AdminImageOut(ImageOut):
    # Kept even when the trail is retired, so the editor can show and clear it.
    trail_id: UUID | None = None
    season: str
    active: bool
    sort_order: int
    created_at: datetime | None


class SeasonSetOut(BaseModel):
    settings: SettingsOut
    images: list[ImageOut]


class PublicHeroOut(BaseModel):
    winter: SeasonSetOut
    summer: SeasonSetOut


class AdminHeroOut(BaseModel):
    images: list[AdminImageOut]
    settings: dict[str, SettingsOut]
    max_per_season: int = hero.MAX_PER_SEASON


def _sources(renditions: dict | None) -> SourcesOut | None:
    if not renditions or not renditions.get("landscape"):
        return None

    def out(entries):
        return [RenditionOut(w=e["w"], h=e["h"], webp=public_photo_url(e["webp"]),
                             avif=public_photo_url(e["avif"]) if e.get("avif") else None) for e in entries]
    x, y = (renditions.get("portrait_position") or [50.0, 50.0])[:2]
    return SourcesOut(landscape=out(renditions["landscape"]), portrait=out(renditions.get("portrait") or []),
                      portrait_x=x, portrait_y=y)


def _image_fields(row: LandingHeroImage) -> dict:
    return dict(
        id=row.id, url=public_photo_url(row.full_path), medium_url=public_photo_url(row.medium_path),
        small_url=public_photo_url(row.small_path), width=row.width, height=row.height,
        focal_x=row.focal_x, focal_y=row.focal_y, title=row.title, author=row.author, license=row.license,
        license_url=row.license_url, source_url=row.source_url, source=row.source, alt=row.alt_text,
        sources=_sources(row.renditions), trail=_trail_out(row.trail), text_side=row.text_side or "left",
    )


def _admin_image(row: LandingHeroImage) -> AdminImageOut:
    return AdminImageOut(**_image_fields(row), trail_id=row.trail_id, season=row.season, active=row.active,
                         sort_order=row.sort_order, created_at=row.created_at)


def _ordered(query):
    return query.order_by(LandingHeroImage.sort_order, LandingHeroImage.created_at, LandingHeroImage.id)


def _settings(db: Session) -> dict[str, SettingsOut]:
    rows = {row.season: row for row in db.query(LandingHeroSettings).all()}
    return {s: SettingsOut.model_validate(rows[s]) if s in rows else SettingsOut() for s in HERO_SEASONS}


def in_season(season: str):
    """Rows shown in a season's rotation: its own and the 'all' ones."""
    return or_(LandingHeroImage.season == season, LandingHeroImage.season == "all")


# ---------------------------------------------------------------- public

@router.get("", response_model=PublicHeroOut)
def public_sets(response: Response, db: Session = Depends(get_db)):
    """Both seasons' active photos and settings. The landing page picks the
    set from the season helper; an empty set means "use the built-in hero"."""
    settings = _settings(db)
    sets = {}
    for season in HERO_SEASONS:
        rows = _ordered(db.query(LandingHeroImage).filter(in_season(season), LandingHeroImage.active.is_(True)))
        images = [ImageOut(**_image_fields(r)) for r in rows.limit(hero.MAX_PER_SEASON).all()]
        sets[season] = SeasonSetOut(settings=settings[season], images=images)
    # Admin changes show within a minute even without the on-save revalidation.
    response.headers["Cache-Control"] = "public, max-age=60"
    return PublicHeroOut(**sets)


# ---------------------------------------------------------------- admin helpers

def get_hero_storage(_admin: CurrentUser = Depends(require_admin)) -> PhotoStorage:
    storage = storage_from_env()
    if storage is None:
        raise HTTPException(status_code=503,
                            detail="Photo storage isn't configured on the server (SUPABASE_SERVICE_ROLE_KEY).")
    return storage


def get_originals_storage(_admin: CurrentUser = Depends(require_admin)) -> PhotoStorage:
    """The private bucket that keeps each photo as received."""
    storage = storage_from_env(hero.ORIGINALS_BUCKET)
    if storage is None:
        raise HTTPException(status_code=503,
                            detail="Photo storage isn't configured on the server (SUPABASE_SERVICE_ROLE_KEY).")
    return storage


def get_http_get():
    return hero.http_get


def _image_or_404(db: Session, image_id: UUID) -> LandingHeroImage:
    row = db.get(LandingHeroImage, image_id)
    if row is None:
        raise HTTPException(status_code=404, detail="That photo isn't in the rotation.")
    return row


def _check_room(db: Session, season: str, exclude: UUID | None = None) -> None:
    """At most MAX_PER_SEASON photos in each season a photo would show in."""
    for shown in (HERO_SEASONS if season == "all" else (season,)):
        query = db.query(LandingHeroImage).filter(in_season(shown))
        if exclude is not None:
            query = query.filter(LandingHeroImage.id != exclude)
        if query.count() >= hero.MAX_PER_SEASON:
            raise HTTPException(
                status_code=409,
                detail=f"The {shown} rotation already has {hero.MAX_PER_SEASON} photos. Remove one first.",
            )


def _next_order(db: Session, season: str) -> int:
    last = (db.query(LandingHeroImage.sort_order).filter(in_season(season))
            .order_by(LandingHeroImage.sort_order.desc()).first())
    return (last[0] + 1) if last else 0


def _delete_quietly(storage: PhotoStorage, paths: list[str]) -> None:
    try:
        storage.delete(paths)
    except StorageError as error:
        log.warning("Couldn't delete landing hero files %s: %s", paths, error)


def upload_photo_files(storage: PhotoStorage, originals: PhotoStorage, stem: str, original: bytes,
                       made: hero.HeroRenditions) -> tuple[list[str], str]:
    """Upload the original and every rendition; on a failure, remove what was
    uploaded and raise StorageError. Returns (rendition paths, original path)."""
    ext, original_type = hero.original_kind(original)
    original_path = f"{stem}.{ext}"
    done: list[str] = []
    try:
        originals.upload(original_path, original, content_type=original_type)
        for path, data, content_type in hero.rendition_files(stem, made.landscape + made.portrait):
            storage.upload(path, data, content_type=content_type)
            done.append(path)
    except StorageError:
        _delete_quietly(storage, done)
        _delete_quietly(originals, [original_path])
        raise
    return done, original_path


def _store(db: Session, storage: PhotoStorage, originals: PhotoStorage, admin: CurrentUser, season: str,
           original: bytes, made: hero.HeroRenditions, credit: dict, origin: dict) -> LandingHeroImage:
    """Upload the original and renditions, add the row (inactive until it has alt text) and audit it."""
    _check_room(db, season)
    stem = hero.new_stem()
    try:
        paths, original_path = upload_photo_files(storage, originals, stem, original, made)
    except StorageError as error:
        raise HTTPException(status_code=502, detail="Couldn't upload the photo to storage. Try again.") from error
    full, medium, small = hero.legacy_paths(stem, made)
    row = LandingHeroImage(
        season=season, full_path=full, medium_path=medium, small_path=small,
        renditions=hero.manifest(stem, made), original_path=original_path,
        width=made.width, height=made.height, focal_x=50.0, focal_y=50.0,
        alt_text="", active=False, sort_order=_next_order(db, season), created_by=admin.id, **credit,
    )
    db.add(row)
    db.flush()
    audit(db, admin, "landing_hero_add", image_id=str(row.id), season=season, author=row.author, **origin)
    try:
        db.commit()
    except Exception:
        db.rollback()
        _delete_quietly(storage, paths)
        _delete_quietly(originals, [original_path])
        raise
    db.refresh(row)
    return row


def _renditions_or_error(candidate: dict, fetch) -> tuple[bytes, hero.HeroRenditions]:
    try:
        return hero.fetch_original(candidate, fetch)
    except SourceBusy as busy:
        raise HTTPException(status_code=503, detail=f"{busy} Nothing was added.",
                            headers={"Retry-After": str(busy.retry_after)}) from None
    except PhotoError as error:
        raise HTTPException(status_code=422, detail=str(error)) from None


# ---------------------------------------------------------------- admin: read

@admin_router.get("", response_model=AdminHeroOut)
def admin_sets(_admin: CurrentUser = Depends(require_admin), db: Session = Depends(get_db)):
    rows = _ordered(db.query(LandingHeroImage)).all()
    return AdminHeroOut(images=[_admin_image(r) for r in rows], settings=_settings(db))


class QueueCandidateOut(BaseModel):
    id: str
    source: str
    origin: str | None = None
    title: str
    preview_url: str | None
    width: int
    height: int
    author: str
    license: str
    license_url: str | None
    source_url: str | None
    problem: str | None
    approved: bool = False


class QueueTrailOut(BaseModel):
    trail_id: UUID
    trail_name: str
    decision: str | None
    candidates: list[QueueCandidateOut]


@admin_router.get("/winter-queue", response_model=list[QueueTrailOut])
def winter_queue(_admin: CurrentUser = Depends(require_admin), db: Session = Depends(get_db)):
    """The winter photo candidates (find_trail_photos.py --winter), for trails
    whose winter photo is approved (that candidate only) or not yet decided.
    Rejected trails are left out."""
    reviews = {r.trail_id: r for r in db.query(TrailPhotoReview).filter(TrailPhotoReview.season == "winter")}
    rows = (db.query(TrailPhotoCandidates, Trail.name)
            .join(Trail, Trail.id == TrailPhotoCandidates.trail_id)
            .filter(TrailPhotoCandidates.season == "winter")
            .order_by(Trail.popularity_rank, Trail.name).all())
    out = []
    for entry, name in rows:
        review = reviews.get(entry.trail_id)
        if review is not None and review.decision != "approved":
            continue
        candidates = entry.candidates or []
        if review is not None:
            candidates = [c for c in candidates if c.get("id") == review.candidate_id]
        if not candidates:
            continue
        out.append(QueueTrailOut(
            trail_id=entry.trail_id, trail_name=name, decision=review.decision if review else None,
            candidates=[QueueCandidateOut(**hero.candidate_out(c, approved=review is not None)) for c in candidates],
        ))
    return out


class SearchOut(BaseModel):
    results: list[QueueCandidateOut]
    hidden: int


@admin_router.get("/search", response_model=SearchOut)
def search_photos(
    q: str = Query(min_length=2, max_length=100),
    source: Literal["commons", "openverse"] = "commons",
    _admin: CurrentUser = Depends(require_admin),
    get=Depends(get_http_get),
):
    """Wikimedia Commons or Openverse, keeping only CC0 / CC BY / CC BY-SA
    landscape photos at least MIN_WIDTH wide with an author to credit."""
    try:
        results, hidden = hero.search(q.strip(), source, get)
    except hero.SearchError as error:
        raise HTTPException(status_code=502, detail=str(error)) from None
    return SearchOut(results=[QueueCandidateOut(**hero.candidate_out(c)) for c in results], hidden=hidden)


# ---------------------------------------------------------------- admin: add

class AddIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    season: ImageSeason
    origin: Literal["queue", "search"]
    candidate_id: str = Field(min_length=1, max_length=120)
    # Winter-queue candidates are looked up under their trail.
    trail_id: UUID | None = None


@admin_router.post("/images", response_model=AdminImageOut, status_code=status.HTTP_201_CREATED)
def add_image(
    body: AddIn,
    admin: CurrentUser = Depends(require_admin),
    storage: PhotoStorage = Depends(get_hero_storage),
    originals: PhotoStorage = Depends(get_originals_storage),
    fetch=Depends(get_image_fetcher),
    get=Depends(get_http_get),
    db: Session = Depends(get_db),
):
    if body.origin == "queue":
        entry = db.get(TrailPhotoCandidates, (body.trail_id, "winter")) if body.trail_id else None
        candidate = next((c for c in (entry.candidates if entry else []) if c.get("id") == body.candidate_id), None)
    else:
        try:
            candidate = hero.lookup(body.candidate_id, get)
        except hero.SearchError as error:
            raise HTTPException(status_code=502, detail=str(error)) from None
    if candidate is None:
        raise HTTPException(status_code=404, detail="That photo wasn't found at its source.")
    issue = hero.problem(candidate)
    if issue:
        raise HTTPException(status_code=422, detail=issue)
    _check_room(db, body.season)
    original, made = _renditions_or_error(candidate, fetch)
    origin = {"origin": body.origin, "candidate_id": body.candidate_id,
              "trail_id": str(body.trail_id) if body.trail_id else None}
    return _admin_image(_store(db, storage, originals, admin, body.season, original, made,
                               hero.credit_from(candidate), origin))


@admin_router.put("/upload", response_model=AdminImageOut, status_code=status.HTTP_201_CREATED)
async def upload_image(
    request: Request,
    season: ImageSeason = Query(),
    license: Literal["all-rights-reserved", "cc-by-4.0", "cc-by-sa-4.0", "cc0"] = Query("all-rights-reserved"),
    credit: Literal["own", "external"] = Query("own"),
    author: str | None = Query(None, max_length=200),
    license_name: str | None = Query(None, max_length=80),
    license_url: str | None = Query(None, max_length=hero.MAX_URL),
    source_url: str | None = Query(None, max_length=hero.MAX_URL),
    title: str | None = Query(None, max_length=120),
    admin: CurrentUser = Depends(require_admin),
    storage: PhotoStorage = Depends(get_hero_storage),
    originals: PhotoStorage = Depends(get_originals_storage),
    db: Session = Depends(get_db),
):
    """A photo as the raw request body (JPEG, PNG or WebP).

    credit=own (the default): your own photo, credited to your profile's
    display name: all rights reserved, or a licence you pick.
    credit=external: someone else's photo (Pexels, Unsplash, ...), credited
    to author on the site of source_url, under license_name / license_url."""
    if credit == "external":
        try:
            external = {"source": "external", "author": (author or "").strip(),
                        "license": (license_name or "").strip(),
                        "license_url": hero.credit_url(license_url), "source_url": hero.credit_url(source_url)}
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from None
        issue = hero.credit_problem(**external)
        if issue:
            raise HTTPException(status_code=422, detail=issue)
    place = (title or "").strip() or None
    content_type = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    if content_type not in UPLOAD_TYPES:
        raise HTTPException(status_code=415, detail="Use a JPEG, PNG or WebP image.")
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > MAX_SOURCE_BYTES:
            raise HTTPException(status_code=413, detail="That image is over 40 MB.")

    original = bytes(data)
    del data

    def work():
        if credit == "external":
            row_credit = external
        else:
            profile = db.get(Profile, admin.id)
            name = (profile.display_name or profile.username) if profile else None
            if not name:
                raise HTTPException(status_code=400,
                                    detail="Add a display name to your profile first; it's the photo credit.")
            label, url = hero.OWNER_LICENSES[license]
            row_credit = {"source": "owner", "author": name[:200], "license": label, "license_url": url,
                          "source_url": None}
        _check_room(db, season)
        try:
            made = hero.make_renditions(original, min_width=hero.MIN_WIDTH)
        except PhotoError as error:
            raise HTTPException(status_code=422, detail=str(error)) from None
        row_credit["title"] = place
        return _admin_image(_store(db, storage, originals, admin, season, original, made, row_credit,
                                   {"origin": "upload", "credit": credit}))

    return await run_in_threadpool(work)


# ---------------------------------------------------------------- admin: edit

class UpdateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    alt_text: str | None = Field(None, max_length=300)
    title: str | None = Field(None, max_length=120)
    focal_x: float | None = Field(None, ge=0, le=100)
    focal_y: float | None = Field(None, ge=0, le=100)
    active: bool | None = None
    season: ImageSeason | None = None
    # The credit. source switches only between "owner" (my own photo) and
    # "external" (another source), and only for uploads.
    source: Literal["owner", "external"] | None = None
    author: str | None = Field(None, max_length=200)
    license: str | None = Field(None, max_length=80)
    license_url: str | None = Field(None, max_length=hero.MAX_URL)
    source_url: str | None = Field(None, max_length=hero.MAX_URL)
    # The trail the photo shows; null unlinks it.
    trail_id: UUID | None = None
    text_side: Literal["left", "right"] | None = None


CREDIT_FIELDS = ("source", "author", "license", "license_url", "source_url")


@admin_router.patch("/images/{image_id}", response_model=AdminImageOut)
def update_image(image_id: UUID, body: UpdateIn, admin: CurrentUser = Depends(require_admin),
                 storage: PhotoStorage = Depends(get_hero_storage),
                 originals: PhotoStorage = Depends(get_originals_storage),
                 db: Session = Depends(get_db)):
    """Alt text, place, focal point, season, on/off and the credit. A new
    focal point re-cuts the portrait crops from the original."""
    row = _image_or_404(db, image_id)
    changes = body.model_dump(exclude_unset=True)
    if "alt_text" in changes:
        changes["alt_text"] = (changes["alt_text"] or "").strip()
    if "title" in changes:
        changes["title"] = (changes["title"] or "").strip() or None
    for key in ("author", "license"):
        if key in changes:
            changes[key] = (changes[key] or "").strip()
    try:
        for key in ("license_url", "source_url"):
            if key in changes:
                changes[key] = hero.credit_url(changes[key])
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from None
    if changes.get("source") not in (None, row.source) and row.source not in ("owner", "external"):
        raise HTTPException(status_code=422, detail="Only uploaded photos can switch between your own and another source.")
    if any(key in changes for key in CREDIT_FIELDS):
        credit = {key: changes.get(key, getattr(row, key)) for key in CREDIT_FIELDS}
        issue = hero.credit_problem(**credit)
        if issue:
            raise HTTPException(status_code=422, detail=issue)
    alt = changes.get("alt_text", row.alt_text)
    if changes.get("active", row.active) and not alt.strip():
        raise HTTPException(status_code=422, detail="Add alt text before turning this photo on.")
    if changes.get("season") not in (None, row.season):
        _check_room(db, changes["season"], exclude=row.id)
    if "text_side" in changes and changes["text_side"] is None:
        raise HTTPException(status_code=422, detail="The text side is left or right.")
    if changes.get("trail_id") is not None:
        linked = db.get(Trail, changes["trail_id"])
        if linked is None or linked.retired_at is not None:
            raise HTTPException(status_code=422, detail="That trail isn't in the catalogue.")
    before = {key: getattr(row, key) for key in changes}
    for key, value in changes.items():
        setattr(row, key, value)
    changed = {k: (str(v) if isinstance(v, UUID) else v) for k, v in changes.items() if before[k] != v}
    old_portraits: list[str] = []
    new_portraits: list[str] = []
    if ({"focal_x", "focal_y"} & changed.keys()) and row.original_path and row.renditions:
        old_portraits, new_portraits = _recut_portraits(row, storage, originals)
    if changed:
        audit(db, admin, "landing_hero_update", image_id=str(row.id), changes=changed)
        try:
            db.commit()
        except Exception:
            db.rollback()
            _delete_quietly(storage, new_portraits)
            raise
        db.refresh(row)
    # Old files go only after the row points at the new ones.
    if old_portraits:
        _delete_quietly(storage, old_portraits)
    return _admin_image(row)


def _recut_portraits(row: LandingHeroImage, storage: PhotoStorage,
                     originals: PhotoStorage) -> tuple[list[str], list[str]]:
    """New portrait files for the row's focal point (new paths: the files are
    cached for a year). Returns (old paths, new paths); the row is updated."""
    try:
        original, _type = originals.download(row.original_path, limit=MAX_SOURCE_BYTES)
        image = hero.decode_hero(original, min_width=1)
        portraits, position = hero.make_portraits(image, row.focal_x, row.focal_y)
        stem = hero.new_stem()
        new = []
        for path, data, content_type in hero.rendition_files(stem, portraits):
            storage.upload(path, data, content_type=content_type)
            new.append(path)
    except StorageError as error:
        raise HTTPException(status_code=502, detail="Couldn't re-cut the phone crop. Try again.") from error
    except PhotoError as error:
        raise HTTPException(status_code=422, detail=str(error)) from None
    old = hero.manifest_paths({"portrait": row.renditions.get("portrait")})
    row.renditions = {**row.renditions, "portrait": [
        {"w": r.width, "h": r.height, "webp": hero.rendition_path(stem, r, "webp"),
         "avif": hero.rendition_path(stem, r, "avif") if r.avif is not None else None} for r in portraits
    ], "portrait_position": list(position)}
    return old, new


@admin_router.delete("/images/{image_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_image(image_id: UUID, admin: CurrentUser = Depends(require_admin),
                 storage: PhotoStorage = Depends(get_hero_storage),
                 originals: PhotoStorage = Depends(get_originals_storage), db: Session = Depends(get_db)):
    row = _image_or_404(db, image_id)
    paths = sorted({row.full_path, row.medium_path, row.small_path, *hero.manifest_paths(row.renditions)})
    original_path = row.original_path
    audit(db, admin, "landing_hero_remove", image_id=str(row.id), season=row.season, author=row.author,
          source_url=row.source_url)
    db.delete(row)
    db.commit()
    # Files go only after the row: the page never points at missing files.
    _delete_quietly(storage, paths)
    if original_path:
        _delete_quietly(originals, [original_path])
    return Response(status_code=status.HTTP_204_NO_CONTENT)


class OrderIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    season: HeroSeason
    ids: list[UUID] = Field(max_length=hero.MAX_PER_SEASON)


@admin_router.put("/order", response_model=list[AdminImageOut])
def reorder(body: OrderIn, admin: CurrentUser = Depends(require_admin), db: Session = Depends(get_db)):
    """The season tab's photos in their new order (all of them, each once)."""
    rows = {r.id: r for r in db.query(LandingHeroImage).filter(in_season(body.season))}
    if len(set(body.ids)) != len(body.ids) or set(body.ids) != set(rows):
        raise HTTPException(status_code=409, detail="The rotation changed in the meantime. Reload and try again.")
    for position, image_id in enumerate(body.ids):
        rows[image_id].sort_order = position
    audit(db, admin, "landing_hero_reorder", season=body.season, order=[str(i) for i in body.ids])
    db.commit()
    return [_admin_image(r) for r in _ordered(db.query(LandingHeroImage).filter(in_season(body.season))).all()]


class SettingsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    interval_ms: int = Field(ge=3000, le=30000)
    transition: Literal["crossfade"] = "crossfade"
    transition_ms: int = Field(1000, ge=200, le=3000)
    rotate: bool = True


@admin_router.put("/settings/{season}", response_model=SettingsOut)
def update_settings(season: HeroSeason, body: SettingsIn, admin: CurrentUser = Depends(require_admin),
                    db: Session = Depends(get_db)):
    row = db.get(LandingHeroSettings, season) or LandingHeroSettings(season=season)
    for key, value in body.model_dump().items():
        setattr(row, key, value)
    row.updated_by, row.updated_at = admin.id, datetime.now(timezone.utc)
    db.add(row)
    audit(db, admin, "landing_hero_settings", season=season, **body.model_dump())
    db.commit()
    return SettingsOut.model_validate(row)
