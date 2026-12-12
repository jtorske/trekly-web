"""Seasonal road and area closures, from catalog_data/trail_closures.json.

Like trail_dogs.py: the file is the whole record, every entry cites its
official source (https URL) and the date it was checked_on, and nothing is
inferred. A trail the file doesn't list has no known closure.

- 'seasonal': closed every year from closed_from to closed_to (month-day,
  inclusive, may wrap the new year), e.g. Highwood Pass Dec 1 - Jun 14.
- 'dated': closed from `from` to `to` (ISO dates), e.g. a 2026-season closure.

expires_on: an entry counts only for days on or before it. Past that the
Guide doesn't guess either way: access_note() says "check access" and the
admin overview counts the entry under "closures expired, re-check"
(expired_closures()).

Closures are safety rules: the planner and chat never relax them, "Am I
ready?" says Not yet with the reason, trip plans carry the note, and goal
plans never schedule a closed trail.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import date
from functools import lru_cache
from pathlib import Path

CLOSURES_PATH = Path(__file__).resolve().parents[1] / "catalog_data" / "trail_closures.json"
KINDS = ("seasonal", "dated")


class ClosureDataError(ValueError):
    pass


@dataclass(frozen=True)
class Closure:
    name: str
    province_code: str | None
    kind: str
    reason: str
    source_url: str
    checked_on: date
    expires_on: date
    closed_from: tuple[int, int] | None = None
    closed_to: tuple[int, int] | None = None
    start: date | None = None
    end: date | None = None
    open_note: str | None = None

    def covers(self, day: date) -> bool:
        if day > self.expires_on:
            return False
        if self.kind == "dated":
            return self.start <= day <= self.end
        md = (day.month, day.day)
        a, b = self.closed_from, self.closed_to
        return a <= md <= b if a <= b else (md >= a or md <= b)


def _month_day(label: str, field: str, value) -> tuple[int, int]:
    try:
        month, day = (int(p) for p in str(value).split("-"))
        date(2024, month, day)  # a leap year, so 02-29 is allowed
    except (TypeError, ValueError):
        raise ClosureDataError(f"{label}: {field} must be MM-DD") from None
    return month, day


def _iso(label: str, field: str, value) -> date:
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError):
        raise ClosureDataError(f"{label}: {field} must be a YYYY-MM-DD date") from None


def validate(entry: dict) -> Closure:
    label = f"{entry.get('name')} ({entry.get('province_code')})"
    kind = entry.get("kind")
    if kind not in KINDS:
        raise ClosureDataError(f"{label}: kind must be one of {KINDS}")
    url = entry.get("source_url") or ""
    if not url.startswith("https://"):
        raise ClosureDataError(f"{label}: a closure needs its official https source_url")
    if not (entry.get("reason") or "").strip():
        raise ClosureDataError(f"{label}: a closure needs a reason")
    checked_on = _iso(label, "checked_on", entry.get("checked_on"))
    expires_on = _iso(label, "expires_on", entry.get("expires_on"))
    if expires_on < checked_on:
        raise ClosureDataError(f"{label}: expires_on is before checked_on")
    extra: dict = {}
    if kind == "seasonal":
        extra = {"closed_from": _month_day(label, "closed_from", entry.get("closed_from")),
                 "closed_to": _month_day(label, "closed_to", entry.get("closed_to"))}
    else:
        extra = {"start": _iso(label, "from", entry.get("from")), "end": _iso(label, "to", entry.get("to"))}
        if extra["end"] < extra["start"]:
            raise ClosureDataError(f"{label}: 'to' is before 'from'")
    return Closure(name=entry["name"], province_code=entry.get("province_code"), kind=kind,
                   reason=entry["reason"].strip(), source_url=url, checked_on=checked_on, expires_on=expires_on,
                   open_note=entry.get("open_note"), **extra)


@lru_cache(maxsize=4)
def load_closures(path: Path = CLOSURES_PATH) -> dict[tuple[str, str | None], tuple[Closure, ...]]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    out: dict[tuple[str, str | None], list[Closure]] = {}
    for entry in data.get("closures", []):
        closure = validate(entry)
        out.setdefault((closure.name, closure.province_code), []).append(closure)
    return {key: tuple(value) for key, value in out.items()}


def closure_on(name: str, province_code: str | None, day: date, closures: dict | None = None) -> Closure | None:
    """The closure in force on `day`, or None."""
    for closure in (load_closures() if closures is None else closures).get((name, province_code), ()):
        if closure.covers(day):
            return closure
    return None


def access_note(name: str, province_code: str | None, day: date, closures: dict | None = None) -> str | None:
    """A note for an open day: shuttle only, or an entry that expired before `day` (re-check access)."""
    entries = (load_closures() if closures is None else closures).get((name, province_code), ())
    if any(c.covers(day) for c in entries):
        return None
    for closure in entries:
        if closure.open_note and day <= closure.expires_on:
            return closure.open_note
    lapsed = [c for c in entries if day > c.expires_on]
    if lapsed:
        return f"Check access before you go. Last known: {lapsed[0].reason}"
    return None


def expired_closures(today: date, closures: dict | None = None) -> list[tuple[str, str | None]]:
    """Entries past expires_on: the admin overview asks for a re-check."""
    found = (load_closures() if closures is None else closures)
    return sorted({key for key, entries in found.items() for c in entries if today > c.expires_on})
