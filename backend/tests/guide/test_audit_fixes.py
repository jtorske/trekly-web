"""Regression tests for the Guide audit (docs/guide-audit.md), one per failure it found.

Against the committed catalogue, as the matrix runs it. The full matrix is the
CI job `matrix` in .github/workflows/guide-evals.yml (scripts/guide_audit.py --check).
"""

from __future__ import annotations

import json
import sys
from datetime import date
from pathlib import Path

import pytest

from app.guide.place import Point
from app.guide.progression import NO_DISTANCE_NOTE, build_goal_plan
from app.guide.readiness import readiness
from app.guide.recommend import UNMEASURED_CLIMB, GuideRequest, length_hours
from app.guide.rules import CEILING, blocker
from app.guide.tools import ToolContext, alternatives, find_trails, ladder, planner_search
from app.guide.trip import build_trip_plan
from app.trail_closures import (
    ClosureDataError, access_note, closure_on, expired_closures, load_closures, validate,
)
from tests.guide.matrix import CLOSURES, LOCATIONS, TODAY, combos, check_run, run_combo

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from scripts.guide_audit import _load  # noqa: E402

WINTER_DAY = date(2027, 1, 16)
SUMMER_DAY = date(2027, 7, 17)


@pytest.fixture(scope="module")
def cat():
    return _load()


def search(cat, user="beginner", loc="Calgary", near=False, **request):
    profile = cat["profiles"][(user, loc)]
    ctx = ToolContext(profile=profile, facts=cat["facts"], rows={}, today=TODAY,
                      near=LOCATIONS[loc][0] if near else None)
    request.setdefault("on_date", SUMMER_DAY)
    request.setdefault("limit", 3)
    return planner_search(ctx, GuideRequest(**request))


# ---- closures data file -----------------------------------------------------

def test_every_closure_cites_an_official_source_and_names_a_real_trail(cat):
    names = {(t.name, t.province_code) for t in cat["facts"]}
    for key, entries in load_closures().items():
        assert key in names, key
        for c in entries:
            assert c.source_url.startswith("https://") and "parks" in c.source_url, c
            assert c.checked_on <= c.expires_on


def test_closure_windows_match_the_official_dates():
    # Highwood Pass (Hwy 40): Dec 1 - Jun 14, wrapping the new year.
    assert closure_on("Ptarmigan Cirque", "AB", date(2026, 12, 1))
    assert closure_on("Ptarmigan Cirque", "AB", date(2027, 6, 14))
    assert not closure_on("Ptarmigan Cirque", "AB", date(2027, 6, 15))
    assert not closure_on("Ptarmigan Cirque", "AB", date(2027, 11, 30))
    # Moraine Lake Road: open (shuttle only) Jun 1 - Oct 12.
    assert not closure_on("Consolation Lakes", "AB", date(2027, 7, 1))
    assert access_note("Consolation Lakes", "AB", date(2027, 7, 1)).startswith("Moraine Lake Road is shuttle only")
    # Maligne Canyon: closed for the 2026 season only.
    assert closure_on("Maligne Canyon", "AB", date(2026, 12, 12))
    assert not closure_on("Maligne Canyon", "AB", date(2027, 7, 1))


def test_the_matrix_oracle_and_the_data_file_agree(cat):
    by_name = {t.name: t for t in cat["facts"]}
    for day in (date(2026, 12, 12), date(2027, 1, 16), date(2027, 5, 10), date(2027, 6, 10), date(2027, 7, 17),
                date(2027, 10, 16), date(2027, 11, 13)):
        for name in CLOSURES:
            t = by_name[name]
            assert bool(closure_on(t.name, t.province_code, day)) == bool(CLOSURES[name](day)), (name, day)


def test_an_expired_closure_says_check_access_never_open():
    closures = {("X", "AB"): (validate({
        "name": "X", "province_code": "AB", "kind": "dated", "from": "2026-01-01", "to": "2026-12-31",
        "reason": "Road closed.", "source_url": "https://parks.canada.ca/x", "checked_on": "2026-12-01",
        "expires_on": "2026-12-31"}),)}
    assert closure_on("X", "AB", date(2026, 12, 31), closures)
    assert access_note("X", "AB", date(2027, 1, 1), closures).startswith("Check access before you go")
    assert expired_closures(date(2027, 1, 1), closures) == [("X", "AB")]
    assert expired_closures(date(2026, 12, 31), closures) == []


@pytest.mark.parametrize("bad", [
    {"source_url": "http://parks.canada.ca/x"}, {"source_url": None}, {"reason": " "}, {"kind": "sometimes"},
    {"closed_from": "13-01"}, {"expires_on": "2020-01-01"},
])
def test_closure_entries_are_validated(bad):
    entry = {"name": "X", "province_code": "AB", "kind": "seasonal", "closed_from": "12-01", "closed_to": "06-14",
             "reason": "Road closed.", "source_url": "https://parks.canada.ca/x", "checked_on": "2026-12-01",
             "expires_on": "2027-12-31", **bad}
    with pytest.raises(ClosureDataError):
        validate(entry)


def test_closed_trails_never_appear_and_readiness_and_trips_say_why(cat):
    by_name = {t.name: t for t in cat["facts"]}
    profile = cat["profiles"][("expert", "Calgary")]
    ptarmigan = by_name["Ptarmigan Cirque"]
    # Shoulder season: the trail would otherwise be a fair pick, but Hwy 40 is closed to Jun 14.
    day = date(2027, 5, 15)
    assert blocker(profile, ptarmigan, day) == "closed"
    card = readiness(profile, ptarmigan, day)
    assert card.verdict == "not_yet"
    assert any(r.kind == "closure" and "Highwood Pass" in r.text for r in card.reasons)
    for c in combos():
        if c.day.month in (5, 6) and c.user == "expert" and c.where == "province" and c.location == "Calgary":
            run = run_combo(c, cat["facts"], cat["profiles"])
            assert "Ptarmigan Cirque" not in [r.trail.name for r in run.results]
    plan = build_trip_plan(profile, ptarmigan, day, route_entry=None)
    assert any(n.startswith("Closed on May 15") for n in plan.notes)


# ---- never blank: relax in a fixed order, always say so, never relax safety ----

def test_the_relaxation_ladder_order():
    steps = ladder(GuideRequest(on_date=SUMMER_DAY, length="full_day", difficulty="easier"))
    assert [change for _, change in steps] == [
        None, ("length", "full_day", "half_day"), ("length", "full_day", "short"), ("length", "full_day", None),
        ("difficulty", "easier", "similar")]
    # Safety settings are carried unchanged on every rung.
    req = GuideRequest(on_date=WINTER_DAY, length="half_day", dog=True, avoid_avalanche=True, activity="snowshoe")
    for variant, _ in ladder(req):
        assert (variant.dog, variant.avoid_avalanche, variant.activity, variant.on_date) == (True, True, "snowshoe",
                                                                                             WINTER_DAY)


def test_near_me_far_from_trails_widens_with_a_note_never_blank(cat):
    # Toronto in winter: no official winter route within 150 km.
    results, found = search(cat, user="intermediate", loc="Toronto", near=True, on_date=WINTER_DAY,
                            activity="snowshoe", length="half_day")
    assert results
    assert any("Nothing fit within 150 km of Toronto" in s or "Only" in s for s in found["said"])


def test_full_day_is_relative_to_the_hiker(cat):
    beginner = cat["profiles"][("beginner", "Calgary")]
    expert = cat["profiles"][("expert", "Calgary")]
    assert length_hours(beginner, "full_day")[0] < length_hours(expert, "full_day")[0] <= 5.0
    results, found = search(cat, user="beginner", length="full_day")
    assert len(results) == 3, found


def test_distance_widens_before_length_and_both_are_named(cat):
    results, found = search(cat, user="no_hikes", loc="Halifax", length="full_day", province="NS")
    assert len(results) == 3
    assert found["said"][0].startswith("Only 1 fit in Nova Scotia, so I added more from elsewhere in Canada")
    # A new hiker taking it easy: no full-day trip is easy enough, so shorter ones, said so.
    results, found = search(cat, user="signed_out", length="full_day", difficulty="easier")
    assert len(results) == 3
    assert found["said"] == ["No full-day trips fit, so I added short ones."]


def test_relaxing_never_relaxes_safety(cat):
    profile = cat["profiles"][("beginner", "Calgary")]
    exp = profile.experience
    results, found = search(cat, user="beginner", on_date=WINTER_DAY, activity="xc_ski", dog=True,
                            avoid_avalanche=True, length="full_day", difficulty="push")
    for r in results:
        t = r.trail
        assert "xc_ski" in t.winter_activities
        assert t.dog_policy != "not_allowed"
        assert t.avalanche_exposure in ("none", "simple")
        assert (t.per_day_km or 0) <= exp.max_distance_km * CEILING
        assert closure_on(t.name, t.province_code, WINTER_DAY) is None


def test_an_honest_empty_state_has_a_reason_and_one_tap_ways_out(cat):
    # Skiing with a dog in winter: the only dog-friendly ski trails are past this hiker's 130% cap.
    results, found = search(cat, user="signed_out", loc="Calgary", on_date=WINTER_DAY, activity="xc_ski", dog=True,
                            length="short", difficulty="easier", avoid_avalanche=True)
    assert not results
    assert found["notes"]
    actions = [a["action"] for a in found["alternatives"]]
    assert actions == ["date", "dog", "activity"]
    winter = alternatives(GuideRequest(on_date=WINTER_DAY, activity="snowshoe"))
    assert winter[-1] == {"action": "link", "href": "/trail-list?season=winter", "label": "See all winter trails"}


def test_unmeasured_climbs_are_labelled_and_ranked_last(cat):
    unmeasured = {t.id for t in cat["facts"] if t.elevation_gain_m is None}
    for c in list(combos())[::97]:
        run = run_combo(c, cat["facts"], cat["profiles"])
        flags = [r.trail.id in unmeasured and not (run.request.winter and not r.trail.winter_measures_known())
                 for r in run.results]
        assert flags == sorted(flags), "measured trails come first"
        for r, flag in zip(run.results, flags):
            if flag:
                assert UNMEASURED_CLIMB in r.reasons


# ---- readiness and goals ------------------------------------------------------

def test_no_history_readiness_applies_the_130_cap(cat):
    profile = cat["profiles"][("no_hikes", "Calgary")]
    exp = profile.experience
    big = next(t for t in cat["facts"] if t.nights == 0 and t.per_day_km
               and t.per_day_km > exp.max_distance_km * CEILING and blocker(profile, t, SUMMER_DAY) is None)
    assert readiness(profile, big, SUMMER_DAY).verdict != "ready"


def test_a_goal_on_a_closed_day_is_not_scheduled_and_names_the_next_open_date(cat):
    by_name = {t.name: t for t in cat["facts"]}
    profile = cat["profiles"][("expert", "Calgary")]
    goal = by_name["Ptarmigan Cirque"]
    plan = build_goal_plan(profile, goal, date(2027, 6, 5), cat["facts"], TODAY)
    assert not plan.feasible
    assert not any(s.kind == "goal" for s in plan.steps)
    assert any("Highwood Pass" in n for n in plan.notes)
    assert any(n.startswith("The next open date for it is June 19, 2027") for n in plan.notes), plan.notes


def test_an_off_season_goal_is_refused(cat):
    profile = cat["profiles"][("expert", "Calgary")]
    goal = next(t for t in cat["facts"] if not t.winter_activities and t.distance_km and t.nights == 0)
    plan = build_goal_plan(profile, goal, date(2027, 1, 16), cat["facts"], TODAY)
    assert not plan.feasible and not any(s.kind == "goal" for s in plan.steps)
    assert any("out of season" in n for n in plan.notes)


def test_too_soon_goals_stay_off_the_calendar(cat):
    profile = cat["profiles"][("no_hikes", "Calgary")]
    goal = cat["by_slug"]["skyline-trail"]
    plan = build_goal_plan(profile, goal, date(2027, 7, 17), cat["facts"], date(2027, 7, 1))
    assert not plan.feasible
    assert not any(s.kind == "goal" for s in plan.steps)
    assert plan.notes


def test_a_network_with_no_distance_is_not_a_goal_and_never_a_step(cat):
    profile = cat["profiles"][("intermediate", "Calgary")]
    network = next(t for t in cat["facts"] if t.distance_km is None)
    plan = build_goal_plan(profile, network, date(2027, 2, 6), cat["facts"], TODAY)
    assert plan.steps == [] and plan.notes == [NO_DISTANCE_NOTE]
    for slug in ("skyline-trail", "crypt-lake"):
        built = build_goal_plan(profile, cat["by_slug"][slug], date(2027, 9, 4), cat["facts"], TODAY)
        assert all(s.trail.distance_km is not None and s.trail.elevation_gain_m is not None
                   for s in built.steps if s.kind != "goal")


# ---- chat: an empty search offers the same ways out ----------------------------

def test_chat_offers_alternatives_when_nothing_fits(cat):
    from app.guide.chat import quick_replies
    from app.guide.intent import parse
    from app.guide.tools import SearchTrailsArgs, search_trails

    profile = cat["profiles"][("signed_out", "Calgary")]  # a new hiker
    ctx = ToolContext(profile=profile, facts=cat["facts"], rows=cat["rows"], today=TODAY)
    out = search_trails(ctx, SearchTrailsArgs(date="2027-01-16", activity="xc_ski", dog=True, length="short",
                                              difficulty="easier", avoid_avalanche=True))
    assert not out.cards
    turns = [{"role": "user", "content": "Ski trails for me and my dog"}]
    chips = quick_replies([("search_trails", out)], parse(turns), turns, ctx)
    assert "Without the dog" in chips and any(c.startswith("Try ") for c in chips)


def test_the_committed_audit_numbers_are_current():
    data = json.loads((ROOT.parent / "docs" / "guide-audit-data.json").read_text(encoding="utf-8"))
    assert data["planner"]["failures"] == {}
    assert data["planner"]["useful_rate"] >= 92.0


def test_two_length_bands_relaxed_make_one_note():
    # Found live on a phone: two notes that contradicted each other.
    from app.guide.tools import _relax_note

    assert _relax_note("length", "full_day", ["half_day", "short"], 0) == \
        "No full-day trips fit, so I added half-day and short ones."
    assert _relax_note("length", "full_day", ["short"], 1) == "Only 1 full-day trip fit, so I added short ones."
    assert _relax_note("length", "half_day", [None], 2) == "Only 2 half-day trips fit, so I added other lengths."
    assert _relax_note("difficulty", "easier", ["similar"], 0) == \
        'Nothing fit "take it easy", so I added trails at your usual level.'


def test_one_note_per_relaxed_setting(cat):
    for c in list(combos())[::13]:
        run = run_combo(c, cat["facts"], cat["profiles"])
        assert sum("trip" in n and "so I added" in n for n in run.notes) <= 1, run.notes
