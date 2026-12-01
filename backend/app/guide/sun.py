"""Sunrise and sunset, worked out in code (NOAA's solar equations; no API).

Accurate to about a minute at Canadian latitudes, which is plenty for
"start by" and "turn around by" times. Local times use the trail's
province time zone (TIME_ZONES), with the BC Rockies on Mountain time.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

ZENITH = 90.833  # sun's centre, with refraction and the disc's radius

TIME_ZONES = {
    "AB": "America/Edmonton", "BC": "America/Vancouver", "MB": "America/Winnipeg", "NB": "America/Moncton",
    "NL": "America/St_Johns", "NS": "America/Halifax", "NT": "America/Yellowknife", "NU": "America/Iqaluit",
    "ON": "America/Toronto", "PE": "America/Halifax", "QC": "America/Toronto", "SK": "America/Regina",
    "YT": "America/Whitehorse",
}
# Golden, Yoho, Kootenay and Rogers Pass keep Mountain time.
BC_MOUNTAIN_EAST_OF = -118.0


def time_zone(province: str | None, longitude: float | None) -> ZoneInfo:
    if province == "BC" and longitude is not None and longitude > BC_MOUNTAIN_EAST_OF:
        return ZoneInfo("America/Edmonton")
    return ZoneInfo(TIME_ZONES.get(province or "", "America/Edmonton"))


@dataclass(frozen=True)
class Daylight:
    sunrise: datetime | None  # local, aware
    sunset: datetime | None
    # True when the sun doesn't rise or set that day (far north).
    polar: bool = False

    @property
    def hours(self) -> float | None:
        if self.sunrise is None or self.sunset is None:
            return None
        return (self.sunset - self.sunrise).total_seconds() / 3600


def _utc_minutes(day: date, lat: float, lon: float, rising: bool) -> float | None:
    """Minutes after midnight UTC of sunrise or sunset, or None if it doesn't happen."""
    n = day.timetuple().tm_yday
    gamma = 2 * math.pi / 365 * (n - 1 + 0.5)
    eqtime = 229.18 * (0.000075 + 0.001868 * math.cos(gamma) - 0.032077 * math.sin(gamma)
                       - 0.014615 * math.cos(2 * gamma) - 0.040849 * math.sin(2 * gamma))
    decl = (0.006918 - 0.399912 * math.cos(gamma) + 0.070257 * math.sin(gamma)
            - 0.006758 * math.cos(2 * gamma) + 0.000907 * math.sin(2 * gamma)
            - 0.002697 * math.cos(3 * gamma) + 0.00148 * math.sin(3 * gamma))
    phi = math.radians(lat)
    cos_ha = (math.cos(math.radians(ZENITH)) / (math.cos(phi) * math.cos(decl))) - math.tan(phi) * math.tan(decl)
    if cos_ha < -1 or cos_ha > 1:
        return None
    ha = math.degrees(math.acos(cos_ha))
    if not rising:
        ha = -ha
    return 720 - 4 * (lon + ha) - eqtime


def daylight(day: date, lat: float, lon: float, zone: ZoneInfo) -> Daylight:
    midnight = datetime(day.year, day.month, day.day, tzinfo=timezone.utc)
    rise = _utc_minutes(day, lat, lon, rising=True)
    set_ = _utc_minutes(day, lat, lon, rising=False)
    if rise is None or set_ is None:
        return Daylight(None, None, polar=True)
    to_local = lambda minutes: (midnight + timedelta(minutes=minutes)).astimezone(zone)  # noqa: E731
    return Daylight(to_local(rise), to_local(set_))


def clock(value: datetime | None) -> time | None:
    return None if value is None else value.timetz().replace(second=0, microsecond=0, tzinfo=None)
