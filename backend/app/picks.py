""""Trekly picks": suggestions mixed into a quiet Activity feed.

While real hikers have shared fewer than SPARSE_BELOW posts in the last
week, the feed shows a few picks between posts, styled as picks, never as
anyone's post: a trending trail, a trail that just got a photo, and a
seasonal suggestion. Once real activity passes the threshold, `sparse` is
False and the page stops showing them. Demo and official accounts' posts
don't count towards it (app/account_labels.py).

Every pick is made from catalogue data alone; none says anything about
who did what.
"""

from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Literal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.account_labels import real_user
from app.activity import visible_where, _joined
from app.models.activity import ActivityPost
from app.models.preferences import ProfilePreferences
from app.models.trail import Trail
from app.models.trail_photo import TrailPhoto
from app.models.trail_seasonal_condition import TrailSeasonalCondition
from app.season import by_date, pick_season
from app.trail_winter import HAS_WINTER_ACTIVITY, WINTER_ONLY, activities_phrase

SPARSE_BELOW = 10
SPARSE_DAYS = 7
NEW_PHOTO_DAYS = 30

PickKind = Literal["trending", "new_photos", "seasonal"]

SEASON_TEXT = {
    "spring": ("A spring pick", "Snow lingers up high in spring. This trail is one of the first to warm up."),
    "summer": ("A summer pick", "Long days and open passes: a good one for the height of summer."),
    "fall": ("A fall pick", "Cool air and changing colours. This trail holds its warmth into the fall."),
}


@dataclass(frozen=True)
class Pick:
    kind: PickKind
    title: str
    text: str
    trail: Trail


def real_posts_this_week(db: Session, today: date) -> int:
    since = datetime.now(timezone.utc) - timedelta(days=SPARSE_DAYS)
    query = _joined().where(visible_where(today), ActivityPost.created_at >= since, real_user(ActivityPost.user_id))
    return db.scalar(select(func.count()).select_from(query.with_only_columns(ActivityPost.id).subquery())) or 0


def viewer_season(db: Session, today: date, asked: str | None = None, viewer_id=None) -> str:
    """Summer or winter for featured slots: the page's own mode when it says
    (Explore's toggle), else the reader's saved choice, else the date."""
    if asked in ("summer", "winter"):
        return asked
    if viewer_id is not None:
        row = db.get(ProfilePreferences, viewer_id)
        if row is not None and row.season_mode in ("summer", "winter"):
            return row.season_mode
    return by_date(today)


def in_season_where(season: str):
    """Featured and popular slots in winter show winter-listed trails only;
    in summer, nothing winter-only."""
    return HAS_WINTER_ACTIVITY if season == "winter" else ~WINTER_ONLY


def winter_pick_text(trail: Trail) -> str:
    """Says what the park lists it for, never that it's safe."""
    return (f"Listed for {activities_phrase(trail.winter_activities)} in winter. "
            "Check conditions and the avalanche forecast before you go.")


def _seasonal(db: Session, today: date, live, skip: set, mode: str | None = None) -> tuple[Trail, str, str] | None:
    """(trail, title, text) for this week's seasonal pick, from app/season.py.

    Winter: one of the trails recommended in winter, a different one each week.
    Spring, summer and fall: the warmest trails that season. Early November
    has no pick (no fall picks once the snow comes)."""
    season = pick_season(today)
    # Someone who chose the other mode gets that mode's pick.
    if mode == "winter":
        season = "winter"
    elif mode == "summer" and season == "winter":
        season = None
    week = today.isocalendar().week
    if season is None:
        return None
    if season == "winter":
        trails = [t for t in db.scalars(
            select(Trail).where(*live, HAS_WINTER_ACTIVITY).order_by(Trail.popularity_rank, Trail.name)
        ).all() if t.id not in skip]
        if not trails:
            return None
        trail = trails[week % len(trails)]
        return trail, "A winter pick", winter_pick_text(trail)
    trails = db.scalars(
        select(Trail)
        .join(TrailSeasonalCondition, TrailSeasonalCondition.trail_id == Trail.id)
        .where(*live, ~WINTER_ONLY, TrailSeasonalCondition.season == season)
        .order_by(TrailSeasonalCondition.avg_high_c.desc(), Trail.popularity_rank, Trail.name)
        .limit(6)
    ).all()
    trails = [t for t in trails if t.id not in skip]
    if not trails:
        return None
    title, text = SEASON_TEXT[season]
    return trails[week % len(trails)], title, text


def picks(db: Session, today: date, trending: list, live, season: str | None = None) -> list[Pick]:
    """Up to three picks, each a different trail. `trending` is the list from
    GET /api/activity/trending (real hikers only, already for `season`), `live`
    the catalogue filter. `season` (summer / winter, default by date) keeps
    every pick in season: no summer trail is promoted in winter."""
    season = season or by_date(today)
    out: list[Pick] = []
    used: set = set()
    if trending:
        top = trending[0]
        trail = db.get(Trail, top.trail.id)
        if trail is not None:
            out.append(Pick(
                kind="trending",
                title="Trending this week" if top.this_week else "Popular on Trekly",
                text="Hikers have been logging and saving this one." if top.this_week
                else "One of the most-hiked trails in the catalogue.",
                trail=trail,
            ))
            used.add(trail.id)

    since = datetime.now(timezone.utc) - timedelta(days=NEW_PHOTO_DAYS)
    photo_trail = db.scalars(
        select(Trail).join(TrailPhoto, TrailPhoto.trail_id == Trail.id)
        .where(*live, TrailPhoto.created_at >= since, Trail.id.not_in(used) if used else True,
               in_season_where(season))
        .order_by(TrailPhoto.created_at.desc())
        .limit(1)
    ).first()
    if photo_trail is not None:
        out.append(Pick(kind="new_photos", title="New photos",
                        text="A fresh photo just went up for this trail.", trail=photo_trail))
        used.add(photo_trail.id)

    seasonal = _seasonal(db, today, live, used, season)
    if seasonal is not None:
        trail, title, text = seasonal
        out.append(Pick(kind="seasonal", title=title, text=text, trail=trail))
    return out
