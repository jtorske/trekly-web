from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, model_validator

from app.trail_photos import public_photo_url

Terrain = Literal["easy", "moderate", "difficult", "extreme"]
Season = Literal["spring", "summer", "fall", "winter"]
ParkType = Literal["national", "provincial", "regional", "none"]
# Explore's park-type filter: "other" is regional parks and trails in no park.
ParkTypeFilter = Literal["national", "provincial", "other"]
TripType = Literal["overnight", "day"]
WinterActivity = Literal["winter_hike", "snowshoe", "xc_ski"]
AvalancheExposure = Literal["none", "simple", "challenging", "complex", "unknown"]
DogPolicy = Literal["on_leash", "not_allowed", "unknown"]
SeasonMode = Literal["summer", "winter"]
# What a logged outing was (hike_logs.activity_type); null reads as "hike".
ActivityType = Literal["hike", "winter_hike", "snowshoe", "xc_ski"]


class TrailOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    # The trail page is /trails/{slug}.
    slug: str
    name: str
    region: str
    terrain: Terrain = Field(
        validation_alias=AliasChoices("terrain_difficulty", "terrain")
    )


class TrailPhotoOut(BaseModel):
    """What the page needs to show a trail photo and its credit line."""

    hero_url: str
    # ~1000 px, for phones (in the hero's srcset); null when there's none.
    medium_url: str | None = None
    thumb_url: str
    width: int
    height: int
    photographer: str
    # Null for the site owner's own photos, credited by name only.
    license: str | None = None
    license_url: str | None = None
    source_url: str | None = None
    # Where it was first published ("Flickr", "Wikimedia Commons"); null for the owner's photos.
    origin: str | None = None
    # What it shows: 'trail', 'nearby' or 'park' (a photo of the park, not this
    # trail: the credit names the park). Null for the owner's own photos.
    scope: str | None = None
    # Winter photos only: what it shows when it isn't the trail itself
    # ("Lake Louise in winter"); the credit line and alt text use it.
    caption: str | None = None

    @model_validator(mode="before")
    @classmethod
    def _from_row(cls, value):
        if hasattr(value, "hero_path"):
            return {
                "hero_url": public_photo_url(value.hero_path),
                "medium_url": public_photo_url(value.medium_path) if getattr(value, "medium_path", None) else None,
                "thumb_url": public_photo_url(value.thumb_path),
                "width": value.hero_width,
                "height": value.hero_height,
                "photographer": value.photographer,
                "license": value.license,
                "license_url": value.license_url,
                "source_url": value.source_url,
                "origin": value.origin,
                "scope": value.scope,
                "caption": getattr(value, "caption", None),
            }
        return value


class TrailRouteMapOut(BaseModel):
    """The trail's route drawn on the topo style; shown when it has no photo."""

    hero_url: str
    thumb_url: str
    # ~1000 px, for phones.
    medium_url: str | None = None
    # The winter-styled copy (navy, white route), when it was drawn: winter
    # mode shows it for a winter-listed trail with no winter photo.
    winter_hero_url: str | None = None
    winter_medium_url: str | None = None
    winter_thumb_url: str | None = None
    width: int
    height: int
    # Where the drawn route comes from, for the map's credit line (set from
    # catalog_data/trail_routes.json by the trail schemas below).
    route_credit: "RouteSourceOut | None" = None
    # The map shows a ski trail network: the page opens it full screen on tap.
    network: bool = False

    @model_validator(mode="before")
    @classmethod
    def _from_row(cls, value):
        if hasattr(value, "hero_path"):
            return {
                "hero_url": public_photo_url(value.hero_path),
                "thumb_url": public_photo_url(value.thumb_path),
                "medium_url": public_photo_url(route_map_medium_path(value.hero_path)),
                **(winter_map_urls(value.hero_path) if getattr(value, "has_winter", False) else {}),
                "width": value.hero_width,
                "height": value.hero_height,
            }
        return value


# scripts/route_maps.py: every map from style 2 on (2026-12-01, when all maps
# were redrawn) has a ~1000 px rendition next to the hero.


def route_map_medium_path(hero_path: str) -> str:
    return hero_path[: -len("-hero.webp")] + "-medium.webp" if hero_path.endswith("-hero.webp") else hero_path


def route_map_winter_path(hero_path: str, size: str) -> str:
    """route-map-{hash}-hero.webp -> route-map-{hash}-winter-{size}.webp (scripts/route_maps.py)."""
    return hero_path[: -len("-hero.webp")] + f"-winter-{size}.webp"


def winter_map_urls(hero_path: str) -> dict:
    if not hero_path.endswith("-hero.webp"):
        return {}
    return {f"winter_{size}_url": public_photo_url(route_map_winter_path(hero_path, size))
            for size in ("hero", "medium", "thumb")}


class TrailListItemOut(TrailOut):
    country_code: str
    province_code: str | None = None
    park_name: str | None = None
    park_type: ParkType | None = None
    typical_duration_nights: int | None = None
    route_type: Literal["out_and_back", "loop", "point_to_point"] | None = None
    # Round trip for out-and-backs, the loop, or the full one-way length.
    distance_km: float | None = None
    elevation_gain_m: int | None = None
    popularity_rank: int | None = None
    # The trailhead, for "Nearest to me" ordering (done in the browser).
    latitude: float | None = None
    longitude: float | None = None
    # Set when the trail has left the catalogue; it still resolves for
    # bookmarks but no longer appears in search.
    retired_at: datetime | None = None
    # The approved hero photo; null means show the route map, or the topo fallback.
    photo: TrailPhotoOut | None = None
    # A winter-listed trail's snow photo: winter mode shows it in place of
    # `photo`, and falls back to `photo` without one. Summer never uses it.
    winter_photo: TrailPhotoOut | None = None
    # The trail's route drawn on the topo style (trails with a stored route).
    route_map: TrailRouteMapOut | None = None
    # Winter use (app/trail_winter.py): empty means not recommended in winter.
    winter_activities: list[WinterActivity] = []
    # ATES class from an official rating; "unknown" (never "none") without one.
    avalanche_exposure: AvalancheExposure = "unknown"
    # A road or ski track that isn't a summer hike: hidden in summer mode.
    winter_only: bool = Field(default=False, validation_alias=AliasChoices("is_winter_only", "winter_only"))
    # Set when only part of the trail is a winter route: where it ends. The
    # summer distance and gain then don't describe the winter outing.
    winter_route_ends: str | None = None
    # The official winter page; cards link it when the park gives no usable distance.
    winter_source_url: str | None = None

    # Dogs, from an official source (app/trail_dogs.py). A rule past its
    # expires_on reads "unknown" ("check the rules"), never "allowed".
    dog_policy: DogPolicy = "unknown"
    dog_policy_source_url: str | None = None

    @model_validator(mode="after")
    def _dog_rule_today(self):
        from app.trail_dogs import effective_policy

        self.dog_policy = effective_policy(self.name, self.province_code, self.dog_policy, date.today())
        if self.dog_policy == "unknown":
            self.dog_policy_source_url = None
        return self

    @model_validator(mode="after")
    def _route_map_credit(self):
        if self.route_map is not None and self.route_map.route_credit is None:
            from app.trail_routes import map_source, route_for, validated_network, validated_route

            entry = route_for(self.name, self.province_code)
            source = map_source(entry)
            if source is not None:
                self.route_map.route_credit = RouteSourceOut(**source)
            self.route_map.network = validated_route(entry) is None and validated_network(entry) is not None
        return self


class BookedThroughOut(BaseModel):
    """How the trail's camping is booked ('bc_parks', or 'none' for first come,
    first served): its first confirmed system that covers the whole route."""

    system: str
    name: str


class TrailAlertsOut(BaseModel):
    """Whether an availability alert can watch this trail, worked out on the
    server from its linked campgrounds (see app/backcountry/watchable.py), and
    enough about how it's booked to say why not."""

    # At least one linked campground is on Parks Canada's online map.
    has_watchable_campgrounds: bool = False
    # The camping is a Parks Canada trail permit (West Coast Trail), which
    # alerts don't watch.
    trail_permit: bool = False
    booked_through: BookedThroughOut | None = None


class TrailPickItemOut(TrailListItemOut, TrailAlertsOut):
    """GET /api/trails: a trail list item with its alert facts."""


class NearIn(BaseModel):
    """The searcher's position, used for this request only and never stored."""

    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    # Null ranks by distance without cutting anything off.
    radius_km: float | None = Field(default=None, gt=0, le=1000)


class BoundsIn(BaseModel):
    """A map view (Explore's "Search this area"): trails whose trailhead is
    inside it. West can exceed east for a view across the antimeridian."""

    west: float = Field(ge=-180, le=180)
    south: float = Field(ge=-90, le=90)
    east: float = Field(ge=-180, le=180)
    north: float = Field(ge=-90, le=90)

    @model_validator(mode="after")
    def _south_of_north(self):
        if self.south > self.north:
            raise ValueError("south must not be north of north")
        return self


class TrailSearchIn(BaseModel):
    q: str = ""
    terrain: Terrain | None = None
    trip: TripType | None = None
    # Each list matches any of its values; the lists combine with AND.
    provinces: list[str] = Field(default=[], max_length=20)
    park_types: list[ParkTypeFilter] = Field(default=[], max_length=3)
    parks: list[str] = Field(default=[], max_length=50)
    near: NearIn | None = None
    bounds: BoundsIn | None = None
    # Explore's Summer / Winter mode: only trails that suit the season
    # (winter: listed for winter; summer: not winter-only). `others` adds
    # the rest after them.
    season: SeasonMode | None = None
    others: bool = False
    winter_activities: list[WinterActivity] = Field(default=[], max_length=3)
    simple_terrain: bool = False
    limit: int = Field(default=10, ge=1)


class TrailSearchItemOut(TrailListItemOut, TrailAlertsOut):
    # Straight-line km from `near`; null without it or without coordinates.
    distance_away_km: float | None = None
    # The trailhead, for Explore's map; null when the catalogue has none.
    latitude: float | None = None
    longitude: float | None = None


class ProvinceFacetOut(BaseModel):
    code: str
    count: int


class ParkTypeFacetOut(BaseModel):
    type: ParkTypeFilter
    count: int


class ParkFacetOut(BaseModel):
    name: str
    park_type: ParkType
    province_codes: list[str]
    count: int


class TrailFacetsOut(BaseModel):
    """Every option, each counted under all the other active filters (its own
    dimension left out), so a count says what picking that option adds."""

    provinces: list[ProvinceFacetOut]
    park_types: list[ParkTypeFacetOut]
    parks: list[ParkFacetOut]


class TrailSearchOut(BaseModel):
    trails: list[TrailSearchItemOut]
    # All matches, before `limit`.
    total: int
    # With a season: matches that don't suit it (left out unless `others`).
    others_total: int = 0
    facets: TrailFacetsOut


class SeasonalConditionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    season: Season
    avg_low_c: float
    avg_high_c: float
    precip_likelihood: Literal["low", "moderate", "high"] | None = None
    high_wind: bool | None = None
    notes: str | None = None


class TrailheadOut(BaseModel):
    """Where the mapped route starts (catalog_data/trail_routes.json)."""

    latitude: float
    longitude: float
    # From NRCan MRDEM at the start point; null when the DEM had no value.
    elevation_m: int | None = None


class TrailDetailOut(TrailListItemOut, TrailAlertsOut):
    max_elevation_m: int | None = None
    latitude: float | None = None
    longitude: float | None = None
    climate_zone: str | None = None
    description: str | None = None
    seasonal_conditions: list[SeasonalConditionOut] = []
    # The mapped route's start, for the trailhead forecast. Null for trails
    # without a matched route; the forecast then uses the trail's coordinates
    # and Open-Meteo's terrain model. Never derived as high point - gain: gain
    # counts every climb (return climbs too), so that goes far wrong on long
    # or rolling trails (East Coast Trail: 253 - 8477 m).
    trailhead: TrailheadOut | None = None
    # Winter details; see TrailListItemOut for activities and avalanche exposure.
    avalanche_source_url: str | None = None
    winter_access_note: str | None = None
    winter_notes: str | None = None
    winter_source_url: str | None = None
    # The official grooming / trail conditions report.
    winter_report_url: str | None = None


class CampgroundParkOut(BaseModel):
    name: str
    province_code: str | None = None


class TrailCampgroundOut(BaseModel):
    site_id: UUID
    route_order: int
    # Groups individually booked pads at one place ("Fish Harbour").
    stop_name: str | None = None
    notes: str | None = None
    confidence: Literal["exact", "likely"]
    # The provider no longer lists the site; the link is kept so the route
    # still reads correctly.
    retired: bool
    name: str
    site_code: str | None = None
    kind: str
    area: str | None = None
    park: CampgroundParkOut | None = None
    reservable_capacity: int | None = None
    max_capacity: int | None = None
    max_group_size: int | None = None
    provider: str
    # An alert can watch this campground (app/backcountry/watchable.py), and
    # why not when it can't (app/backcountry/alertable.py).
    watchable: bool = False
    alert_note: str | None = None


class TrailBookingOut(BaseModel):
    system: str
    # Null until the system is confirmed: the UI then says "Booked outside Trekly".
    name: str | None = None
    url: str | None = None
    covers: Literal["all", "partial"]
    confirmed: bool
    note: str | None = None


class TrailBookingLinkOut(BaseModel):
    """A provider booking form preset to a park and booking type. Parks Canada
    builds backcountry trips as an itinerary inside that form, so there is no
    link to an individual campground."""

    label: str
    url: str


class TrailCampgroundsOut(BaseModel):
    trail_id: UUID
    trip_type: Literal["overnight", "day"]
    # A day hike that has campgrounds on it ("Also doable as an overnight").
    overnight_option: bool
    # Some stops' order or placement is curated rather than confirmed.
    route_order_approximate: bool
    booking: list[TrailBookingOut]
    booking_links: list[TrailBookingLinkOut]
    campgrounds: list[TrailCampgroundOut]


class MeasureSourceOut(BaseModel):
    """Where one of a trail's measures came from."""

    # measured: from the OpenStreetMap route and NRCan's MRDEM terrain model;
    # published: the park's own figure (used when no route matched it).
    kind: Literal["measured", "published"]
    url: str
    method: str | None = None
    elevation_url: str | None = None
    # The other figure, for comparison: the park's when measured, ours when published.
    published: dict | None = None
    measured: float | str | None = None


class TrailRouteOut(BaseModel):
    """The mapped route for the trail page. `line` is null when the mapped
    line didn't match the park's figures, so the page shows no map."""

    # [[lat, lng], ...] from the trailhead, one way for an out-and-back.
    line: list[list[float]] | None = None
    # [lat, lng, elevation_m]
    trailhead: list[float | None] | None = None
    high_point: list[float] | None = None
    # [[km along the route, elevation_m], ...]
    profile: list[list[float]] = []
    sources: dict[str, MeasureSourceOut] = {}
    # Where the line comes from and under what licence (app/route_lines.py),
    # and when it was last validated. Null for lines from before validation.
    route_source: "RouteSourceOut | None" = None
    elevation_source: "RouteSourceOut | None" = None
    checked_on: str | None = None
    route_type: str | None = None
    # Hiked length of the drawn line (round trip for an out-and-back).
    hiked_km: float | None = None
    # True when a GPX download is offered (GET /api/trails/{id}/route.gpx).
    gpx: bool = False
    # How the trailhead is reached, when the route data has a written note
    # (e.g. "Reached by boat from Waterton townsite"); the name goes with it.
    trailhead_name: str | None = None
    trailhead_note: str | None = None
    # A groomed ski trail network instead of one route (line, profile and
    # gpx stay empty): its layout, a note and the grooming report link.
    network: "TrailNetworkOut | None" = None


class NetworkTrailOut(BaseModel):
    name: str | None = None
    # easy, intermediate, difficult or unknown (from OSM piste:difficulty)
    difficulty: str
    lit: bool = False
    # One of the main named trails (drawn a little thicker).
    major: bool = False
    # [[lat, lng], ...]
    line: list[list[float]]


class NetworkPlaceOut(BaseModel):
    name: str
    # [lat, lng]
    at: list[float]


class TrailNetworkOut(BaseModel):
    # e.g. "Ski trail network"
    label: str
    trails: list[NetworkTrailOut]
    # The lodge the trailhead is at, when mapped (e.g. "Day Lodge").
    lodge: NetworkPlaceOut | None = None
    length_km: float | None = None
    note: str
    report_url: str | None = None
    report_label: str | None = None


class RouteSourceOut(BaseModel):
    # osm_relation, parks_canada, databc, alberta, ontario or osm_routing (app/route_lines.SOURCES).
    kind: str | None = None
    label: str
    detail: str | None = None
    dataset_url: str | None = None
    licence: str
    licence_url: str
    attribution: str



def route_map_out(trail) -> TrailRouteMapOut | None:
    """A trail's route map with its route credit, for responses that build
    the map outside the trail schemas (trip plans)."""
    if trail.route_map is None:
        return None
    from app.trail_routes import map_source, route_for

    out = TrailRouteMapOut.model_validate(trail.route_map)
    source = map_source(route_for(trail.name, trail.province_code))
    if source is not None:
        out.route_credit = RouteSourceOut(**source)
    return out
