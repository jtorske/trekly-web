import math
from datetime import datetime
from typing import Literal
from functools import lru_cache
from urllib.parse import urlencode
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel
from sqlalchemy import case, func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.backcountry.alertable import alert_block
from app.backcountry.parks_canada import PROVIDER as PARKS_CANADA
from app.backcountry.watchable import TRAIL_IS_WATCHABLE, is_watchable, trail_alerts
from app.catalog.search import escape_like
from app.config import TRAIL_CATALOG_COUNTRIES, TRAIL_CATALOG_LIMIT
from app.database import get_db
from app.models.backcountry import BackcountrySite
from app.models.trail import Trail
from app.models.trail_campground import TrailBookingSystem, TrailCampground
from app.models.trail_seasonal_condition import TrailSeasonalCondition
from app.schemas.trail import (
    BoundsIn,
    CampgroundParkOut,
    NearIn,
    ParkFacetOut,
    ParkTypeFacetOut,
    ParkTypeFilter,
    SeasonMode,
    ProvinceFacetOut,
    SeasonalConditionOut,
    Terrain,
    TrailAlertsOut,
    TrailBookingLinkOut,
    TrailBookingOut,
    TrailCampgroundOut,
    TrailCampgroundsOut,
    TrailDetailOut,
    TrailFacetsOut,
    TrailheadOut,
    TrailPickItemOut,
    TrailNetworkOut,
    TrailRouteOut,
    TrailSearchIn,
    TrailSearchItemOut,
    TrailSearchOut,
    TripType,
    WinterActivity,
)
from app.trail_campgrounds import MAPPING_PATH, load_mapping
from app.route_lines import gpx as route_gpx
from app.trail_routes import access_note, route_for, validated_network, validated_route
from app.trail_winter import HAS_WINTER_ACTIVITY, SIMPLE_TERRAIN, WINTER_ONLY, winter_activity_is

router = APIRouter(prefix="/api/trails", tags=["trails"])

SEASON_ORDER = {"spring": 0, "summer": 1, "fall": 2, "winter": 3}


def live_trails():
    """Live catalogue only: configured countries, not retired, within the cap."""
    return (
        Trail.retired_at.is_(None),
        Trail.country_code.in_(TRAIL_CATALOG_COUNTRIES),
        Trail.popularity_rank.is_not(None),
        Trail.popularity_rank <= TRAIL_CATALOG_LIMIT,
    )


# Explore's three park-type options; "other" is regional parks and no park.
PARK_TYPE_BUCKET = case(
    (Trail.park_type == "national", "national"),
    (Trail.park_type == "provincial", "provincial"),
    else_="other",
)
PARK_TYPE_FILTERS: tuple[ParkTypeFilter, ...] = ("national", "provincial", "other")

def in_season(season: SeasonMode):
    """Trails that suit the season: in winter, the ones the parks list for
    winter; in summer, everything but winter-only roads and ski tracks."""
    return HAS_WINTER_ACTIVITY if season == "winter" else ~WINTER_ONLY


def season_order(season: SeasonMode | None) -> list:
    """Explore's order: trails that suit the season come first."""
    order = [Trail.popularity_rank, Trail.name]
    if season is not None:
        order.insert(0, case((in_season(season), 0), else_=1))
    return order

EARTH_RADIUS_KM = 6371.0


def distance_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle (haversine) distance."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(math.sqrt(a))


def distances_from(db: Session, near: NearIn) -> dict[UUID, float]:
    """Km from `near` to each live trail that has coordinates. The catalogue
    is capped at TRAIL_CATALOG_LIMIT rows, so this is one small read."""
    rows = db.execute(
        select(Trail.id, Trail.latitude, Trail.longitude).where(
            *live_trails(), Trail.latitude.is_not(None), Trail.longitude.is_not(None)
        )
    )
    return {
        trail_id: distance_km(near.lat, near.lng, float(lat), float(lng))
        for trail_id, lat, lng in rows
    }


def filter_conditions(
    q: str = "",
    terrain: Terrain | None = None,
    trip: TripType | None = None,
    provinces: list[str] = (),
    park_types: list[ParkTypeFilter] = (),
    parks: list[str] = (),
    within_ids: set[UUID] | None = None,
    bounds: BoundsIn | None = None,
    season: SeasonMode | None = None,
    winter_activities: list[WinterActivity] = (),
    simple_terrain: bool = False,
) -> dict[str, list]:
    """WHERE clauses keyed by filter, so a facet can leave out its own."""
    conditions: dict[str, list] = {}
    if q:
        # Escaped so "%" or "_" in the search box match literally, not everything.
        like = f"%{escape_like(q)}%"
        conditions["q"] = [or_(
            Trail.name.ilike(like, escape="\\"),
            Trail.region.ilike(like, escape="\\"),
            Trail.park_name.ilike(like, escape="\\"),
        )]
    if terrain:
        conditions["terrain"] = [Trail.terrain_difficulty == terrain]
    if trip == "overnight":
        conditions["trip"] = [Trail.typical_duration_nights >= 1]
    elif trip == "day":
        conditions["trip"] = [Trail.typical_duration_nights == 0]
    if provinces:
        conditions["province"] = [Trail.province_code.in_([p.upper() for p in provinces])]
    if park_types:
        options = [Trail.park_type == t for t in ("national", "provincial") if t in park_types]
        if "other" in park_types:
            options.append(or_(Trail.park_type.is_(None), Trail.park_type.in_(("regional", "none"))))
        conditions["park_type"] = [or_(*options)]
    if parks:
        conditions["park"] = [Trail.park_name.in_(parks)]
    if within_ids is not None:
        conditions["near"] = [Trail.id.in_(within_ids)]
    if bounds:
        longitude = (
            Trail.longitude.between(bounds.west, bounds.east)
            if bounds.west <= bounds.east
            else or_(Trail.longitude >= bounds.west, Trail.longitude <= bounds.east)
        )
        conditions["area"] = [Trail.latitude.between(bounds.south, bounds.north), longitude]
    if season == "summer":
        # Winter-only roads and ski tracks aren't summer hikes.
        conditions["season"] = [~WINTER_ONLY]
    if winter_activities:
        conditions["winter_activity"] = [or_(*(winter_activity_is(a) for a in winter_activities))]
    if simple_terrain:
        conditions["ates"] = list(SIMPLE_TERRAIN)
    return conditions


def with_alerts(item, alerts: TrailAlertsOut):
    """Copy a trail's alert facts onto its response item."""
    for field, value in alerts:
        setattr(item, field, value)
    return item


def where(conditions: dict[str, list], leave_out: str | None = None) -> list:
    return [*live_trails(), *(c for key, cs in conditions.items() if key != leave_out for c in cs)]


@router.get("", response_model=list[TrailPickItemOut])
def search_trails(
    q: str = "",
    terrain: Terrain | None = None,
    trip: TripType | None = None,
    province: list[str] = Query([]),
    park_type: list[ParkTypeFilter] = Query([]),
    park: list[str] = Query([]),
    watchable: bool | None = None,
    season: SeasonMode | None = None,
    winter_activity: list[WinterActivity] = Query([]),
    simple_terrain: bool = False,
    sort: Literal["popular", "watchable"] = "popular",
    # Past the catalogue's size it's the whole catalogue (the site's park and
    # province pages ask for all of it), not an error.
    limit: int = Query(10, ge=1),
    db: Session = Depends(get_db),
):
    """Live catalogue only (configured countries, not retired), most popular first.

    `trip=overnight` keeps backpacking trips (one or more typical nights);
    `trip=day` keeps day hikes. Trails with an unknown length match neither.
    `province`, `park_type` and `park` repeat to match any of their values.
    `watchable` keeps only trails an alert can (true) or can't (false) watch;
    `sort=watchable` puts the watchable ones first, then by popularity.
    `season=summer` leaves out winter-only trails; `season=winter` lists
    trails recommended in winter first. `winter_activity` repeats (any of);
    `simple_terrain` keeps winter trails in ATES simple terrain only.
    """
    conditions = filter_conditions(q, terrain, trip, province, park_type, park, season=season,
                                   winter_activities=winter_activity, simple_terrain=simple_terrain)
    if watchable is not None:
        conditions["watchable"] = [TRAIL_IS_WATCHABLE if watchable else ~TRAIL_IS_WATCHABLE]
    order = season_order(season)
    if sort == "watchable":
        order.insert(0, TRAIL_IS_WATCHABLE.desc())
    rows = db.scalars(
        select(Trail).where(*where(conditions)).order_by(*order).limit(min(limit, TRAIL_CATALOG_LIMIT))
    ).all()
    alerts = trail_alerts(db, (row.id for row in rows))
    return [with_alerts(TrailPickItemOut.model_validate(row), alerts[row.id]) for row in rows]


def trail_facets(db: Session, conditions: dict[str, list]) -> TrailFacetsOut:
    """Each option counted under every other filter. Options with no matches
    stay in the lists (count 0) so the page can grey them out."""
    def counts(column, leave_out):
        return dict(db.execute(
            select(column, func.count()).where(*where(conditions, leave_out)).group_by(column)
        ).all())

    province_counts = counts(Trail.province_code, "province")
    provinces = db.scalars(
        select(Trail.province_code).where(*live_trails(), Trail.province_code.is_not(None)).distinct()
    ).all()

    type_counts = counts(PARK_TYPE_BUCKET, "park_type")

    park_counts = counts(Trail.park_name, "park")
    parks: dict[str, ParkFacetOut] = {}
    for name, kind, province in db.execute(
        select(Trail.park_name, Trail.park_type, Trail.province_code)
        .where(*live_trails(), Trail.park_name.is_not(None))
        .distinct()
    ):
        park = parks.setdefault(
            name, ParkFacetOut(name=name, park_type=kind or "none", province_codes=[], count=park_counts.get(name, 0))
        )
        if province and province not in park.province_codes:
            park.province_codes.append(province)

    return TrailFacetsOut(
        provinces=[ProvinceFacetOut(code=code, count=province_counts.get(code, 0)) for code in sorted(provinces)],
        park_types=[ParkTypeFacetOut(type=kind, count=type_counts.get(kind, 0)) for kind in PARK_TYPE_FILTERS],
        parks=sorted(parks.values(), key=lambda p: p.name.casefold()),
    )


@router.post("/search", response_model=TrailSearchOut)
def search_trails_with_facets(body: TrailSearchIn, db: Session = Depends(get_db)):
    """Explore's search: the trails, the total, and the filter counts.

    A POST so `near` travels in the body: request URLs land in access logs,
    and the searcher's position is used for this response only, never stored
    or logged.
    """
    limit = min(body.limit, TRAIL_CATALOG_LIMIT)
    distances = distances_from(db, body.near) if body.near else {}
    within = None
    if body.near and body.near.radius_km is not None:
        within = {trail_id for trail_id, km in distances.items() if km <= body.near.radius_km}
    conditions = filter_conditions(
        body.q.strip(), body.terrain, body.trip, body.provinces, body.park_types, body.parks, within, body.bounds,
        winter_activities=body.winter_activities, simple_terrain=body.simple_terrain,
    )
    # The season is a filter: only trails that suit it, and a count of the
    # rest ("N more trails aren't recommended in winter"). `others` lists
    # the rest too, after them.
    others_total = 0
    if body.season is not None:
        others_total = db.scalar(
            select(func.count()).select_from(Trail).where(*where(conditions), ~in_season(body.season))
        )
        if not body.others:
            conditions["season"] = [in_season(body.season)]

    total = db.scalar(select(func.count()).select_from(Trail).where(*where(conditions)))
    rows = db.scalars(
        select(Trail).where(*where(conditions)).order_by(*season_order(body.season)).limit(limit)
    ).all()
    alerts = trail_alerts(db, (row.id for row in rows))
    trails = []
    for row in rows:
        item = TrailSearchItemOut.model_validate(row)
        km = distances.get(row.id)
        item.distance_away_km = round(km, 1) if km is not None else None
        trails.append(with_alerts(item, alerts[row.id]))
    return TrailSearchOut(trails=trails, total=total, others_total=others_total, facets=trail_facets(db, conditions))


class TrailSitemapEntryOut(BaseModel):
    slug: str
    # When the page last changed in a way worth recrawling: the trail row,
    # its ranking, or its photos / route map.
    updated_at: datetime | None


@router.get("/sitemap", response_model=list[TrailSitemapEntryOut])
def trail_sitemap(db: Session = Depends(get_db)):
    """Every live trail's slug for the sitemap. Retired trails still resolve
    but are left out, so search engines drop them over time."""
    rows = db.scalars(select(Trail).where(*live_trails()).order_by(Trail.popularity_rank)).all()
    entries = []
    for trail in rows:
        stamps = [trail.created_at, trail.popularity_updated_at]
        if trail.photo is not None:
            stamps.append(trail.photo.created_at)
        if trail.winter_photo is not None:
            stamps.append(trail.winter_photo.created_at)
        if trail.route_map is not None:
            stamps.append(trail.route_map.generated_at)
        stamps = [stamp for stamp in stamps if stamp is not None]
        entries.append(TrailSitemapEntryOut(slug=trail.slug, updated_at=max(stamps) if stamps else None))
    return entries


@router.get("/by-slug/{slug}", response_model=TrailDetailOut)
def get_trail_by_slug(slug: str, db: Session = Depends(get_db)):
    """The trail page's lookup: /trails/{slug}. Retired trails still resolve."""
    trail = db.scalar(select(Trail).where(Trail.slug == slug.lower()))
    if trail is None:
        raise HTTPException(status_code=404, detail="Trail not found")
    return trail_detail(db, trail)


@router.get("/{trail_id}", response_model=TrailDetailOut)
def get_trail(trail_id: UUID, db: Session = Depends(get_db)):
    trail = db.get(Trail, trail_id)
    if trail is None:
        raise HTTPException(status_code=404, detail="Trail not found")
    return trail_detail(db, trail)


def trail_detail(db: Session, trail: Trail) -> TrailDetailOut:
    conditions = (
        db.query(TrailSeasonalCondition)
        .filter(TrailSeasonalCondition.trail_id == trail.id)
        .all()
    )
    detail = with_alerts(TrailDetailOut.model_validate(trail), trail_alerts(db, [trail.id])[trail.id])
    detail.seasonal_conditions = [
        SeasonalConditionOut.model_validate(condition)
        for condition in sorted(conditions, key=lambda c: SEASON_ORDER.get(c.season, 99))
    ]
    detail.trailhead = route_trailhead(trail)
    return detail


def route_trailhead(trail: Trail) -> TrailheadOut | None:
    """The point the trailhead forecast uses, and its elevation.

    `forecast_point` keeps the start of the route the forecast used before
    validated routes (2026-11-25), so swapping or removing a map doesn't move
    the forecast; whether it should move to `trailhead_point` is still open."""
    entry = route_for(trail.name, trail.province_code) or {}
    start = entry["forecast_point"] if "forecast_point" in entry else (entry.get("route") or {}).get("trailhead")
    if not start or len(start) < 2 or start[0] is None or start[1] is None:
        return None
    elevation = start[2] if len(start) > 2 and start[2] is not None else None
    return TrailheadOut(
        latitude=start[0],
        longitude=start[1],
        elevation_m=round(elevation) if elevation is not None else None,
    )


@router.get("/{trail_id}/route", response_model=TrailRouteOut)
def get_trail_route(trail_id: UUID, db: Session = Depends(get_db)):
    """Route line, trailhead, high point, elevation profile and the source of
    each measure (catalog_data/trail_routes.json). Empty when not measured."""
    trail = db.get(Trail, trail_id)
    if trail is None:
        raise HTTPException(status_code=404, detail="Trail not found")
    entry = route_for(trail.name, trail.province_code)
    if entry is None:
        return TrailRouteOut()
    route = validated_route(entry)
    network = validated_network(entry) if route is None else None
    if network is not None:
        # A ski trail network: its layout and note, never a route (no GPX or chart).
        return TrailRouteOut(
            trailhead=network.get("trailhead"),
            sources=entry.get("sources") or {},
            route_source=network["source"],
            checked_on=network.get("checked_on"),
            network=TrailNetworkOut(
                label=network["label"], trails=network["features"], length_km=network.get("length_km"),
                lodge=(network.get("context") or {}).get("lodge"),
                note=network["note"], report_url=network.get("report_url"),
                report_label=network.get("report_label"),
            ),
        )
    if route is None:
        # No validated line: no map, chart or GPX; the measures' sources stay.
        return TrailRouteOut(sources=entry.get("sources") or {})
    trailhead_name, trailhead_note = access_note(entry)
    return TrailRouteOut(
        line=route.get("line"),
        trailhead=route.get("trailhead"),
        high_point=route.get("high_point"),
        profile=route.get("profile") or [],
        sources=entry.get("sources") or {},
        route_source=route["source"],
        elevation_source=route.get("elevation_source"),
        checked_on=route.get("checked_on"),
        route_type=route.get("route_type"),
        hiked_km=route.get("hiked_km"),
        gpx=True,
        trailhead_name=trailhead_name,
        trailhead_note=trailhead_note,
    )


@router.get("/{trail_id}/route.gpx")
def get_trail_route_gpx(trail_id: UUID, db: Session = Depends(get_db)):
    """The validated route as a GPX track, with the planning note and credits."""
    trail = db.get(Trail, trail_id)
    if trail is None:
        raise HTTPException(status_code=404, detail="Trail not found")
    route = validated_route(route_for(trail.name, trail.province_code))
    if route is None:
        raise HTTPException(status_code=404, detail="No validated route for this trail")
    credits = [route["source"]["attribution"], f"Route: {route['source']['label']}."]
    body = route_gpx(trail.name, route["line"], credits)
    filename = (trail.slug or "trail") + ".gpx"
    return Response(content=body, media_type="application/gpx+xml",
                    headers={"Content-Disposition": f'attachment; filename="{filename}"',
                             "Cache-Control": "public, max-age=3600"})


PARKS_CANADA_RESULTS_URL = "https://reservation.pc.gc.ca/create-booking/results"


@lru_cache
def booking_system_names() -> dict[str, dict]:
    """Display names and URLs per booking system slug, from the mapping file."""
    return load_mapping(MAPPING_PATH)["booking_systems"]


def booking_links(links: list[TrailCampground]) -> list[TrailBookingLinkOut]:
    """One Parks Canada booking form per (booking location, booking category).

    Verified 2026-10-15: results?resourceLocationId=&mapId=&bookingCategoryId=
    opens the Backcountry tab with that park and booking type selected (any of
    the location's maps works; without mapId it falls back to "All
    Locations"). It never selects a campground.
    """
    out: dict[tuple[str, str], TrailBookingLinkOut] = {}
    for link in links:
        site = link.site
        if site.provider != PARKS_CANADA or site.retired_at or not site.provider_map_id:
            continue
        key = (site.provider_location_id, site.provider_booking_category_id or "")
        if key in out:
            continue
        params = {
            "resourceLocationId": site.provider_location_id,
            "mapId": site.provider_map_id,
            "bookingCategoryId": site.provider_booking_category_id,
        }
        if site.kind == "trail_permit":
            label = "Book the trail permit on Parks Canada"
        elif site.park:
            label = f"Book {site.park.name} backcountry on Parks Canada"
        else:
            label = "Book on Parks Canada"
        out[key] = TrailBookingLinkOut(
            label=label,
            url=f"{PARKS_CANADA_RESULTS_URL}?{urlencode({k: v for k, v in params.items() if v})}",
        )
    return list(out.values())


@router.get("/{trail_id}/campgrounds", response_model=TrailCampgroundsOut)
def get_trail_campgrounds(trail_id: UUID, db: Session = Depends(get_db)):
    """The trail's campgrounds in route order, and how its camping is booked.

    Sites the provider doesn't publish (is_publicly_listed = false) are left
    out; retired sites stay in, flagged, so the route still reads correctly.
    """
    trail = db.get(Trail, trail_id)
    if trail is None:
        raise HTTPException(status_code=404, detail="Trail not found")

    links = db.scalars(
        select(TrailCampground)
        .join(BackcountrySite, TrailCampground.site_id == BackcountrySite.id)
        .where(TrailCampground.trail_id == trail_id, BackcountrySite.is_publicly_listed.is_(True))
        .options(selectinload(TrailCampground.site).selectinload(BackcountrySite.park))
    ).all()
    links.sort(key=lambda l: (l.route_order, l.stop_name or "", l.site.site_code or "", l.site.name))

    systems = booking_system_names()
    booking = []
    for row in db.scalars(
        select(TrailBookingSystem)
        .where(TrailBookingSystem.trail_id == trail_id)
        .order_by(TrailBookingSystem.position)
    ):
        known = systems.get(row.system, {})
        booking.append(
            TrailBookingOut(
                system=row.system,
                name=known.get("name") if row.confirmed else None,
                url=known.get("url") if row.confirmed else None,
                covers=row.covers,
                confirmed=row.confirmed,
                note=row.note,
            )
        )

    campgrounds = [
        TrailCampgroundOut(
            site_id=link.site_id,
            route_order=link.route_order,
            stop_name=link.stop_name,
            notes=link.notes,
            confidence=link.confidence,
            retired=link.site.retired_at is not None,
            name=link.site.name,
            site_code=link.site.site_code,
            kind=link.site.kind,
            area=link.site.area,
            park=CampgroundParkOut(name=link.site.park.name, province_code=link.site.park.province_code)
            if link.site.park
            else None,
            reservable_capacity=link.site.reservable_capacity,
            max_capacity=link.site.max_capacity,
            max_group_size=link.site.max_group_size,
            provider=link.site.provider,
            watchable=is_watchable(link.site),
            alert_note=alert_block(link.site),
        )
        for link in links
    ]
    overnight = (trail.typical_duration_nights or 0) >= 1
    return TrailCampgroundsOut(
        trail_id=trail.id,
        trip_type="overnight" if overnight else "day",
        overnight_option=not overnight and bool(campgrounds),
        route_order_approximate=any(c.confidence == "likely" for c in campgrounds),
        booking=booking,
        booking_links=booking_links(links),
        campgrounds=campgrounds,
    )
