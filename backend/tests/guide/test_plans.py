"""Trekly Guide Phase 3: goal plans, trip plans, sharing, milestones.

Evals over the personas and the real catalogue:
- the ramp never exceeds 15% a week (on the trails actually picked)
- every step's trail exists in the database
- winter steps respect the avalanche rules; recovery weeks never step up
- a too-soon date says so, with a later earliest date and an easier goal
- re-planning after logged and skipped hikes keeps the history and the rules
- shared trip links work without an account, expire and can be revoked
"""

import uuid
from datetime import date, datetime, time, timedelta, timezone

import pytest

from app.guide import plans as service
from app.guide.estimate import AVALANCHE_SEASON_MONTHS, WINTER_MONTHS
from app.guide.profile import HikeRecord, StatedPreferences, build_profile
from app.guide.progression import MAX_RAMP, build_goal_plan, ramp_ok, start_level, within_ramp
from app.guide.sun import daylight, time_zone
from app.guide.trip import build_trip_plan, gear_check, route_info, trailhead_note
from app.main import app
from app.models.guide_plan import GuidePlan, GuidePlanStep
from app.models.trail import Trail
from app.routers.availability import get_today
from app.routers import guide_plans as plans_router
from tests.guide.conftest import make_trail, seed_catalogue
from tests.guide.personas import PERSONAS, Persona

TODAY = date(2027, 4, 20)
GOALS = [("sentinel-pass-via-larch-valley", date(2027, 8, 14)), ("skyline-trail", date(2027, 8, 21)),
         ("crypt-lake", date(2027, 9, 4)), ("iceline-trail", date(2027, 7, 24)),
         ("chester-lake", date(2028, 1, 15)), ("garibaldi-lake", date(2027, 8, 7))]


def profile_for(persona: Persona, by_slug):
    hikes = [HikeRecord(by_slug[s], d, m) for s, d, m in persona.hikes]
    return build_profile(hikes, StatedPreferences(**persona.prefs), home_province=persona.home_province)


def check_plan_rules(plan, profile, catalogue_ids):
    """The invariants every goal plan must keep."""
    body = [s for s in plan.steps if s.kind != "goal"]
    assert ramp_ok(body, profile), [(s.trail.name, s.trail.per_day_km, s.trail.per_day_gain) for s in body]
    if plan.feasible:
        assert ramp_ok(plan.steps, profile), "the goal itself must be within 15% of the biggest day before it"
    level = start_level(profile)
    for step in sorted(plan.steps, key=lambda s: s.planned_date):
        assert step.trail.id in catalogue_ids, f"{step.trail.name} isn't in the database"
        if step.kind != "goal":
            if step.planned_date.month in WINTER_MONTHS:
                assert step.trail.winter_activities, step.trail.name
                assert step.trail.avalanche_exposure in ("none", "simple"), step.trail.name
            elif step.planned_date.month in AVALANCHE_SEASON_MONTHS:
                assert step.trail.avalanche_exposure not in ("challenging", "complex"), step.trail.name
                if step.trail.climate_zone == "alpine":
                    assert step.trail.avalanche_exposure in ("none", "simple"), step.trail.name
            if step.kind == "recovery":
                assert (step.trail.per_day_km or 0) <= level.km + 1e-9
            assert step.planned_date < plan.target_date
        level = level.after(step.trail)
    if plan.feasible:
        assert plan.steps[-1].kind == "goal" and plan.steps[-1].planned_date == plan.target_date
    else:
        # Too soon, closed or off season: the goal day stays off the calendar and the notes say why.
        assert not any(s.kind == "goal" for s in plan.steps) and plan.notes


EVAL_PERSONAS = [p for p in PERSONAS if p.name in (
    "beginner_similar", "intermediate_similar", "expert_push", "new_no_history", "one_hike_only",
    "out_of_province", "first_overnight", "fast_short", "winter_hiker_with_winter_history", "quebec")]


@pytest.mark.parametrize("persona", EVAL_PERSONAS, ids=[p.name for p in EVAL_PERSONAS])
@pytest.mark.parametrize("goal_slug, target", GOALS, ids=[g[0] for g in GOALS])
def test_goal_plan_evals(persona, goal_slug, target, catalogue, by_slug, catalogue_session):
    profile = profile_for(persona, by_slug)
    ids = {t.id for t in catalogue_session.query(Trail.id).filter(Trail.retired_at.is_(None))}
    plan = build_goal_plan(profile, by_slug[goal_slug], target, catalogue, TODAY)
    check_plan_rules(plan, profile, ids)
    if not plan.feasible:
        assert plan.notes and plan.earliest_date >= TODAY
        if plan.easier_goal:
            assert plan.easier_goal.trail.id in ids and plan.easier_goal.trail.id != by_slug[goal_slug].id


def test_too_soon_date(catalogue, by_slug):
    profile = profile_for(next(p for p in PERSONAS if p.name == "beginner_similar"), by_slug)
    plan = build_goal_plan(profile, by_slug["crypt-lake"], TODAY + timedelta(days=12), catalogue, TODAY)
    assert not plan.feasible
    assert plan.earliest_date > TODAY + timedelta(days=12)
    assert "too soon" in plan.notes[0] or "enough trails" in plan.notes[0]
    assert plan.easier_goal is not None
    # The easier goal is within one safe step of where the short plan gets to.
    reach = start_level(profile, [s.trail for s in plan.steps if s.kind != "goal"])
    assert within_ramp(plan.easier_goal.trail, reach)


def test_feasible_plan_for_a_reachable_goal(catalogue, by_slug):
    profile = profile_for(next(p for p in PERSONAS if p.name == "intermediate_similar"), by_slug)
    plan = build_goal_plan(profile, by_slug["sentinel-pass-via-larch-valley"], date(2027, 8, 14), catalogue, TODAY)
    assert plan.feasible and len(plan.steps) >= 2
    assert [s.kind for s in plan.steps][-1] == "goal"
    stretch = build_goal_plan(profile, by_slug["crypt-lake"], date(2027, 9, 4), catalogue, TODAY)
    assert stretch.feasible and stretch.weeks_needed >= 3


def test_multi_day_goal_has_back_to_back_and_overnight(catalogue, by_slug):
    profile = profile_for(next(p for p in PERSONAS if p.name == "intermediate_similar"), by_slug)
    plan = build_goal_plan(profile, by_slug["skyline-trail"], date(2027, 8, 21), catalogue, TODAY)
    kinds = [s.kind for s in plan.steps]
    assert kinds.count("back_to_back") == 2 and "overnight" in kinds
    b2b = [s for s in plan.steps if s.kind == "back_to_back"]
    assert (b2b[1].planned_date - b2b[0].planned_date).days == 1
    assert "pack" in next(s for s in plan.steps if s.kind == "overnight").notes


def test_recovery_every_fourth_week(catalogue, by_slug):
    profile = profile_for(next(p for p in PERSONAS if p.name == "beginner_similar"), by_slug)
    plan = build_goal_plan(profile, by_slug["iceline-trail"], date(2027, 9, 25), catalogue, TODAY)
    weeks = {s.week_index: s.kind for s in plan.steps if s.kind in ("build", "recovery")}
    assert all(kind == "recovery" for week, kind in weeks.items() if week % 4 == 0)


def test_hikes_per_week_adds_easier_midweek_hikes(catalogue, by_slug):
    profile = profile_for(next(p for p in PERSONAS if p.name == "intermediate_similar"), by_slug)
    plan = build_goal_plan(profile, by_slug["crypt-lake"], date(2027, 9, 4), catalogue, TODAY, hikes_per_week=2)
    easy = [s for s in plan.steps if s.kind == "easy"]
    assert easy and all(s.planned_date.weekday() in (1, 3) for s in easy)
    assert ramp_ok([s for s in plan.steps if s.kind != "goal"], profile)


def test_ramp_ok_catches_a_jump():
    small = make_trail("Small", distance_km=8, elevation_gain_m=400)
    big = make_trail("Big", distance_km=12, elevation_gain_m=400)
    profile = build_profile([HikeRecord(small), HikeRecord(make_trail("Other", distance_km=8, elevation_gain_m=400))],
                            StatedPreferences())
    from app.guide.progression import PlanStep
    assert not ramp_ok([PlanStep(1, date(2027, 7, 3), big, "build")], profile)
    assert MAX_RAMP == 0.15


# ---- sun and trip ----------------------------------------------------------

def test_daylight_matches_published_times():
    # Banff, June 21: sunrise about 05:26, sunset about 22:01 (local).
    light = daylight(date(2026, 6, 21), 51.1784, -115.5708, time_zone("AB", -115.57))
    assert abs((light.sunrise.hour * 60 + light.sunrise.minute) - (5 * 60 + 26)) <= 3
    assert abs((light.sunset.hour * 60 + light.sunset.minute) - (22 * 60 + 1)) <= 3
    assert str(time_zone("BC", -116.5)) == "America/Edmonton"  # Yoho keeps Mountain time
    assert str(time_zone("BC", -123.1)) == "America/Vancouver"


# What scripts/route_lines.py stores for a route that passed validation
# (app/trail_routes.validated_route needs the GeoJSON line and a source record).
VALIDATED = {"geojson": {"type": "LineString", "coordinates": [[-115.5, 51.1], [-115.49, 51.11]]},
             "source": {"kind": "parks_canada", "label": "Parks Canada, Trails APCA (open data)"}}


def test_route_info_prefers_validated_trailhead_and_falls_back():
    assert route_info(None) == (None, [])
    assert route_info({"route": {}}) == (None, [])
    entry = {"route": {"trailhead": [51.1, -115.5, 1400], "profile": [[0, 1400], [1.2, 1500]], **VALIDATED}}
    assert route_info(entry) == ((51.1, -115.5, 1400), [(0.0, 1400), (1.2, 1500)])
    # A route without a source record didn't pass validation: no trailhead or profile from it.
    assert route_info({"route": {"trailhead": [51.1, -115.5, 1400], "profile": [[0, 1400], [1.2, 1500]]}}) == (None, [])
    entry["trailhead_point"] = {"lat": 51.2, "lon": -115.6}
    assert route_info(entry)[0] == (51.2, -115.6, 1400)


def test_trip_plan_times_and_fallback(by_slug):
    profile = build_profile([], StatedPreferences(experience_level="few_seasons"), gear_categories={"first-aid"})
    trail = by_slug["iceline-trail"]
    plan = build_trip_plan(profile, trail, date(2027, 7, 10), extras={"route_type": "out_and_back",
                                                                      "park_type": "national"})
    assert plan.trailhead_source == "trail" and plan.profile == []
    assert plan.latest_start and plan.turnaround_by and plan.suggested_start
    assert plan.suggested_start <= plan.latest_start and plan.turnaround_kind == "turnaround"
    sunset = datetime.combine(plan.on_date, plan.sunset)
    assert datetime.combine(plan.on_date, plan.latest_start) + timedelta(hours=plan.total_hours) <= \
        sunset - timedelta(minutes=59)
    assert any("Parks Canada pass" in p for p in plan.permits)
    assert {g.key for g in plan.missing_gear} >= {"navigation", "bear_spray"}
    assert not any(g.key == "first_aid" for g in plan.missing_gear)


def test_trip_plan_winter_and_overnight(by_slug):
    profile = build_profile([], StatedPreferences())
    winter = build_trip_plan(profile, by_slug["tunnel-mountain"], date(2027, 1, 16))
    assert any("Avalanche terrain" in c for c in winter.conditions)
    assert any(link.url == "https://avalanche.ca" for link in winter.links)
    assert {"hands_head", "poles"} <= {g.key for g in winter.gear}
    trip = build_trip_plan(profile, by_slug["skyline-trail"], date(2027, 8, 21))
    assert any("reservation" in p for p in trip.permits) and any("day 1 of 3" in n for n in trip.notes)
    assert "shelter" in {g.key for g in gear_check(by_slug["skyline-trail"], date(2027, 8, 21), frozenset(), 5)}


def test_too_long_for_daylight_warns():
    long_day = make_trail("Marathon", distance_km=45, elevation_gain_m=2500, latitude=51.2, longitude=-115.6)
    plan = build_trip_plan(build_profile([], StatedPreferences()), long_day, date(2027, 12, 18))
    assert plan.daylight_warning and "headlamp" in plan.daylight_warning
    assert "safe" not in plan.daylight_warning.lower()


# ---- the API ----------------------------------------------------------------

@pytest.fixture
def world(client, session_factory):
    app.dependency_overrides[get_today] = lambda: TODAY
    db = session_factory()
    seed_catalogue(db)
    trails = {t.slug: t for t in db.query(Trail).all()}
    db.commit()
    db.close()
    yield trails
    app.dependency_overrides.pop(get_today, None)


@pytest.fixture
def me(auth_headers, session_factory, world):
    from app.models.hike_log import HikeLog

    user_id = uuid.uuid4()
    with session_factory() as db:
        for slug in ("ha-ling-peak", "prairie-mountain", "rawson-lake", "sulphur-skyline"):
            db.add(HikeLog(user_id=user_id, trail_id=world[slug].id, hiked_on=date(2026, 8, 1), duration_minutes=200))
        db.commit()
    return user_id, auth_headers(user_id)


def start_goal(client, headers, trail="sentinel-pass-via-larch-valley", when="2027-08-14"):
    return client.post("/api/guide/plans/goal", json={"trail": trail, "target_date": when}, headers=headers)


def test_preview_then_start_goal_plan(client, me):
    _, headers = me
    preview = client.post("/api/guide/plans/goal/preview",
                          json={"trail": "sentinel-pass-via-larch-valley", "target_date": "2027-08-14"},
                          headers=headers).json()
    assert preview["feasible"] and preview["steps"][-1]["kind"] == "goal"
    response = start_goal(client, headers)
    assert response.status_code == 201, response.text
    plan = response.json()
    assert plan["type"] == "goal" and plan["steps"] and plan["readiness"]["verdict"] in ("ready", "stretch", "not_yet")
    assert 0 <= plan["progress"] <= 1
    assert client.get("/api/guide/plans", headers=headers).json()[0]["next_step"]["status"] == "upcoming"


def test_too_soon_goal_is_refused_with_the_reason(client, me):
    response = start_goal(client, me[1], trail="crypt-lake", when="2027-05-01")
    assert response.status_code == 422 and ("too soon" in response.json()["detail"]
                                            or "enough trails" in response.json()["detail"])


def test_plans_are_owner_only(client, me, auth_headers):
    plan = start_goal(client, me[1]).json()
    stranger = auth_headers(uuid.uuid4())
    assert client.get(f"/api/guide/plans/{plan['id']}", headers=stranger).status_code == 404
    assert client.get(f"/api/guide/plans/{plan['id']}").status_code == 401


def test_skip_and_done_replan_and_keep_history(client, me, session_factory):
    _, headers = me
    plan = start_goal(client, headers).json()
    first, second = plan["steps"][0], plan["steps"][1]
    skipped = client.patch(f"/api/guide/plans/{plan['id']}/steps/{first['id']}", json={"status": "skipped"},
                           headers=headers).json()
    statuses = {s["id"]: s["status"] for s in skipped["steps"]}
    assert statuses[first["id"]] == "skipped"
    assert skipped["steps"][-1]["kind"] == "goal" and skipped["steps"][-1]["planned_date"] == "2027-08-14"
    upcoming = next(s for s in skipped["steps"] if s["status"] == "upcoming" and s["kind"] != "goal")
    done = client.patch(f"/api/guide/plans/{plan['id']}/steps/{upcoming['id']}", json={"status": "done"},
                        headers=headers).json()
    assert {s["id"]: s["status"] for s in done["steps"]}[upcoming["id"]] == "done"
    assert any(s["status"] == "skipped" for s in done["steps"])
    # Marking a step twice is refused.
    again = client.patch(f"/api/guide/plans/{plan['id']}/steps/{upcoming['id']}", json={"status": "done"},
                         headers=headers)
    assert again.status_code == 422
    del second


def test_logging_a_hike_marks_the_step_done_and_the_goal_completes_the_plan(client, me):
    _, headers = me
    plan = start_goal(client, headers).json()
    step = plan["steps"][0]
    trail_id = step["trail"]["id"]
    logged = client.put(f"/api/me/hike-logs/{trail_id}",
                        json={"hiked_on": step["planned_date"] if step["planned_date"] <= "2027-04-21" else "2027-04-20"},
                        headers=headers)
    assert logged.status_code in (200, 201), logged.text
    after = client.get(f"/api/guide/plans/{plan['id']}", headers=headers).json()
    if (date.fromisoformat(step["planned_date"]) - TODAY).days <= service.MATCH_DAYS:
        assert {s["trail"]["id"]: s["status"] for s in after["steps"]}.get(trail_id) == "done"
    goal = after["steps"][-1]
    client.put(f"/api/me/hike-logs/{goal['trail']['id']}", json={"hiked_on": "2027-04-20"}, headers=headers)
    # The goal date is months away, so an April hike there doesn't count for the goal step.
    assert client.get(f"/api/guide/plans/{plan['id']}", headers=headers).json()["status"] == "active"
    done = client.patch(f"/api/guide/plans/{plan['id']}/steps/{goal['id']}", json={"status": "done"},
                        headers=headers).json()
    assert done["status"] == "completed" and done["progress"] == 1.0
    assert done["offer_share_post"] and "Sentinel Pass" in done["share_post_text"]
    assert client.post(f"/api/guide/plans/{plan['id']}/share-offer", json={"answer": "dismissed"},
                       headers=headers).status_code == 204
    assert client.get(f"/api/guide/plans/{plan['id']}", headers=headers).json()["offer_share_post"] is False


def test_milestones_for_plans(client, me):
    _, headers = me
    plan = start_goal(client, headers).json()
    earned = {m["id"] for m in client.get("/api/me/milestones", headers=headers).json()["milestones"] if m["earned"]}
    assert "training-plan" in earned and "fast-tracked" not in earned
    goal = plan["steps"][-1]
    client.patch(f"/api/guide/plans/{plan['id']}/steps/{goal['id']}", json={"status": "done"}, headers=headers)
    earned = {m["id"] for m in client.get("/api/me/milestones", headers=headers).json()["milestones"] if m["earned"]}
    assert "fast-tracked" in earned


def test_swap_offers_two_alternatives(client, me):
    _, headers = me
    plan = start_goal(client, headers).json()
    step = plan["steps"][0]
    options = client.get(f"/api/guide/plans/{plan['id']}/steps/{step['id']}/alternatives", headers=headers).json()
    assert 1 <= len(options) <= 2 and all(o["id"] != step["trail"]["id"] for o in options)
    swapped = client.post(f"/api/guide/plans/{plan['id']}/steps/{step['id']}/swap",
                          json={"trail": options[0]["slug"]}, headers=headers).json()
    statuses = [(s["trail"]["slug"], s["status"]) for s in swapped["steps"]]
    assert (step["trail"]["slug"], "swapped") in statuses and (options[0]["slug"], "upcoming") in statuses
    bad = client.post(f"/api/guide/plans/{plan['id']}/steps/{step['id']}/swap", json={"trail": "grouse-grind"},
                      headers=headers)
    assert bad.status_code in (409, 422)


def make_trip(client, headers, when="2027-07-10", **extra):
    body = {"trail": "iceline-trail", "date": when, "party": "Sam and Alex", **extra}
    return client.post("/api/guide/plans/trip", json=body, headers=headers)


def test_trip_plan_round_trip(client, me):
    _, headers = me
    response = make_trip(client, headers, start_time="07:30")
    assert response.status_code == 201, response.text
    trip = response.json()["trip"]
    assert trip["suggested_start"] and trip["latest_start"] and trip["turnaround_by"]
    assert trip["start_time"] == "07:30:00" and trip["party"] == "Sam and Alex"
    assert trip["gear"] and trip["share"]["state"] == "none"
    assert any("Parks Canada pass" in p for p in trip["permits"])


def test_shared_link_works_without_an_account_then_can_be_revoked(client, me):
    _, headers = me
    plan = make_trip(client, headers).json()
    share = client.post(f"/api/guide/plans/{plan['id']}/share", headers=headers).json()
    token = share["token"]
    assert len(token) >= 30 and share["expires_at"].startswith("2027-07-14")
    public = client.get(f"/api/guide/shared-trips/{token}")
    assert public.status_code == 200 and public.headers["cache-control"] == "no-store"
    body = public.json()
    assert body["trail"] == "Iceline Trail" and body["party"] == "Sam and Alex" and body["start_time"]
    assert set(body) == SHARED_FIELDS  # no plan id, owner, email, pace or share details
    # The same times the owner sees on their plan.
    owner = client.get(f"/api/guide/plans/{plan['id']}", headers=headers).json()["trip"]
    assert body["start_time"] == owner["suggested_start"] and body["return_time"] == owner["expected_finish"]
    # The token isn't stored: only its hash.
    assert client.get(f"/api/guide/plans/{plan['id']}", headers=headers).json()["trip"]["share"]["state"] == "active"
    assert client.delete(f"/api/guide/plans/{plan['id']}/share", headers=headers).status_code == 204
    assert client.get(f"/api/guide/shared-trips/{token}").status_code == 404
    # A new link replaces the old one.
    fresh = client.post(f"/api/guide/plans/{plan['id']}/share", headers=headers).json()["token"]
    assert fresh != token and client.get(f"/api/guide/shared-trips/{fresh}").status_code == 200
    assert client.get("/api/guide/shared-trips/not-a-real-token").status_code == 404


SHARED_FIELDS = {"trail", "region", "park", "trailhead", "date", "start_time", "return_time", "sunset", "time_zone", "party", "advice"}


@pytest.fixture(autouse=True)
def _fresh_share_limiter():
    plans_router.share_misses.reset()
    yield
    plans_router.share_misses.reset()


def shared(client, token, ip="203.0.113.7"):
    return client.get(f"/api/guide/shared-trips/{token}", headers={"X-Forwarded-For": ip})


def test_whos_going_comes_back_as_inert_json_text(client, me):
    """The API never renders HTML: "who's going" is JSON text, and React escapes it on the page."""
    _, headers = me
    nasty = '<script>alert(1)</script><img src=x onerror=alert(2)> "Sam" & Alex'
    plan = make_trip(client, headers, party=nasty).json()
    token = client.post(f"/api/guide/plans/{plan['id']}/share", headers=headers).json()["token"]
    public = shared(client, token)
    assert public.status_code == 200
    assert public.headers["content-type"].startswith("application/json")
    assert public.json()["party"] == nasty  # stored and returned as text, never as markup


def test_shared_responses_are_noindex_uncached_and_referrer_free(client, me):
    _, headers = me
    plan = make_trip(client, headers).json()
    token = client.post(f"/api/guide/plans/{plan['id']}/share", headers=headers).json()["token"]
    for response in (shared(client, token), shared(client, "A" * 32)):
        assert response.headers["cache-control"] == "no-store"
        assert response.headers["x-robots-tag"] == "noindex, nofollow"
        assert response.headers["referrer-policy"] == "no-referrer"


def test_share_tokens_are_long_random_and_never_stored(session_factory, world):
    tokens = set()
    with session_factory() as db:
        plan = GuidePlan(user_id=uuid.uuid4(), type="trip", goal_trail_id=world["iceline-trail"].id,
                         target_date=date(2027, 7, 10), status="active")
        db.add(plan)
        db.flush()
        for _ in range(200):
            token = service.create_share(plan)
            assert service.SHARE_TOKEN_RE.fullmatch(token), token
            assert plan.share_token_hash == service.token_hash(token) and token not in plan.share_token_hash
            tokens.add(token)
    assert len(tokens) == 200
    assert service.SHARE_TOKEN_BYTES * 8 >= 192  # far beyond guessing


def test_unknown_malformed_revoked_and_expired_links_all_look_the_same(client, me, session_factory):
    _, headers = me
    plan = make_trip(client, headers).json()
    token = client.post(f"/api/guide/plans/{plan['id']}/share", headers=headers).json()["token"]
    with session_factory() as db:
        stored = db.get(GuidePlan, uuid.UUID(plan["id"])).share_token_hash
    flipped = ("B" if token[0] == "A" else "A") + token[1:]
    candidates = [flipped, token[:-1], token + "x", stored, "A" * 32, "x.y", "' OR 1=1 --",
                  "%00" + token, token.upper() if token.upper() != token else token.lower()]
    bodies = set()
    for i, candidate in enumerate(candidates):
        response = shared(client, candidate, ip=f"198.51.100.{i}")
        assert response.status_code == 404, candidate
        bodies.add(response.text)
    client.delete(f"/api/guide/plans/{plan['id']}/share", headers=headers)
    revoked = shared(client, token, ip="198.51.100.200")
    assert revoked.status_code == 404
    bodies.add(revoked.text)
    assert len(bodies) == 1, bodies  # nothing tells a revoked link from a made-up one


def test_malformed_tokens_never_reach_the_database(session_factory, monkeypatch):
    with session_factory() as db:
        def boom(*_args, **_kwargs):
            raise AssertionError("queried the database for a malformed token")
        monkeypatch.setattr(db, "scalar", boom)
        for bad in ("", "short", "A" * 31, "A" * 33, "A" * 31 + "=", "A" * 31 + "/", "A" * 31 + " ", "Ä" * 32):
            assert service.shared_plan(db, bad) is None


def test_guessing_links_is_slowed_down_per_client(client, me):
    _, headers = me
    plan = make_trip(client, headers).json()
    token = client.post(f"/api/guide/plans/{plan['id']}/share", headers=headers).json()["token"]
    guesser = "192.0.2.50"
    for i in range(plans_router.SHARE_MISS_LIMIT):
        assert shared(client, f"{i:032d}", ip=guesser).status_code == 404
    limited = shared(client, f"{999:032d}", ip=guesser)
    assert limited.status_code == 429 and limited.headers["retry-after"]
    assert limited.headers["x-robots-tag"] == "noindex, nofollow"
    # Even a real token is refused to a client that's been guessing...
    assert shared(client, token, ip=guesser).status_code == 429
    # ...but nobody else is affected, and opening a real link never counts against you.
    for _ in range(plans_router.SHARE_MISS_LIMIT + 5):
        assert shared(client, token, ip="192.0.2.51").status_code == 200


def test_miss_limiter_forgets_after_the_window():
    now = [0.0]
    limiter = plans_router.MissLimiter(3, 60, clock_fn=lambda: now[0])
    for _ in range(3):
        limiter.miss("a")
    assert limiter.blocked("a") and not limiter.blocked("b")
    now[0] = 61
    assert not limiter.blocked("a")


def test_shared_link_expires_three_days_after_the_trip(session_factory, world):
    with session_factory() as db:
        plan = GuidePlan(user_id=uuid.uuid4(), type="trip", goal_trail_id=world["iceline-trail"].id,
                         target_date=date(2027, 7, 10), status="active")
        db.add(plan)
        db.flush()
        token = service.create_share(plan)
        db.commit()
        on_day_three = datetime(2027, 7, 13, 23, 0, tzinfo=timezone.utc)
        after = datetime(2027, 7, 14, 0, 0, tzinfo=timezone.utc)
        assert service.shared_plan(db, token, on_day_three) is not None
        assert service.shared_plan(db, token, after) is None
        assert service.share_state(plan, after) == "expired"
        assert plan.share_token_hash != token and service.token_hash(token) == plan.share_token_hash


def test_goal_plans_cannot_be_shared_and_trip_fields_are_trip_only(client, me):
    _, headers = me
    goal = start_goal(client, headers).json()
    assert client.post(f"/api/guide/plans/{goal['id']}/share", headers=headers).status_code == 422
    assert client.patch(f"/api/guide/plans/{goal['id']}", json={"party": "x"}, headers=headers).status_code == 422


def test_abandon_revokes_and_delete_removes(client, me, session_factory):
    _, headers = me
    plan = make_trip(client, headers).json()
    token = client.post(f"/api/guide/plans/{plan['id']}/share", headers=headers).json()["token"]
    assert client.patch(f"/api/guide/plans/{plan['id']}", json={"status": "abandoned"},
                        headers=headers).json()["status"] == "abandoned"
    assert client.get(f"/api/guide/shared-trips/{token}").status_code == 404
    assert client.delete(f"/api/guide/plans/{plan['id']}", headers=headers).status_code == 204
    with session_factory() as db:
        assert db.get(GuidePlan, uuid.UUID(plan["id"])) is None


def test_validation(client, me):
    _, headers = me
    assert start_goal(client, headers, when="2027-04-01").status_code == 422
    assert client.post("/api/guide/plans/goal", json={"trail": "iceline-trail", "target_date": "2027-08-01",
                                                      "hikes_per_week": 5}, headers=headers).status_code == 422
    assert make_trip(client, headers, party="x" * 201).status_code == 422
    assert make_trip(client, headers, when="2026-01-01").status_code == 422
    assert client.post("/api/guide/plans/goal", json={"trail": "nowhere", "target_date": "2027-08-01"},
                       headers=headers).status_code == 404


def test_trailhead_access_notes_from_the_route_data():
    boat = {"trailhead_point": {"lat": 49.05, "lon": -113.91, "access": "boat",
                                "note": "Reached by boat from Waterton townsite"}}
    assert trailhead_note(boat) == "Reached by boat from Waterton townsite"
    assert "by boat" in trailhead_note({"trailhead_point": {"lat": 1, "lon": 2, "access": "Boat"}})
    assert trailhead_note({"trailhead_point": {"lat": 1, "lon": 2, "access": "road"}}) is None
    assert trailhead_note({"route": {}}) is None and trailhead_note(None) is None
    road_check = {"near": True, "what": "car park", "dist_m": 237, "ref": "way/1"}
    assert trailhead_note({"trailhead_point": {"lat": 1, "lon": 2, "access": road_check}}) is None
    assert trailhead_note({"trailhead_point": {"lat": 1, "lon": 2, "access": {"near": False}}}) is None
    assert route_info(boat)[0][:2] == (49.05, -113.91)


def test_winter_route_that_ends_early_shows_no_summer_profile():
    entry = {"route": {"trailhead": [51.1, -115.5, 1400], "profile": [[0, 1400], [4.0, 1900]], **VALIDATED}}
    trail = make_trail("Short In Winter", latitude=51.1, longitude=-115.5, winter_route_ends="At the bridge",
                       winter_activities=("snowshoe",))
    profile = build_profile([], StatedPreferences())
    winter = build_trip_plan(profile, trail, date(2027, 1, 16), route_entry=entry)
    assert winter.profile == [] and winter.trailhead_source == "route"
    summer = build_trip_plan(profile, trail, date(2027, 7, 17), route_entry=entry)
    assert len(summer.profile) == 2


def test_trailhead_notes_on_the_real_route_data():
    """Only real access notes reach a trip plan: Crypt Lake's boat, never the road lookup."""
    from app.trail_routes import route_for
    assert trailhead_note(route_for("Crypt Lake", "AB")) == "Reached by boat from Waterton townsite"
    assert trailhead_note(route_for("Iceline Trail", "BC")) is None
