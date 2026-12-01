"""Row-level security for Trekly Guide plans (migration c7e1f4a9b3d2),
checked against the local Supabase stack.

Plans are private to their owner: a guest gets no access, another signed-in
user sees none of the plans or steps, the share token's hash is never
readable from a client (column grant), and nobody writes through REST (only
the API does). Plans and steps go with the account. Every test runs in a
transaction that is rolled back.

Opt-in and local-only: set LOCAL_SUPABASE_DB_URL to the CLI stack's
Postgres (supabase/config.toml, [db] port 44322). Any non-local host is
refused so this can never run against the hosted project.
"""

import json
import os
import uuid
from urllib.parse import urlparse

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.exc import DBAPIError

DB_URL = os.getenv("LOCAL_SUPABASE_DB_URL")
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}

pytestmark = pytest.mark.skipif(not DB_URL, reason="LOCAL_SUPABASE_DB_URL not set (local Supabase stack only)")


@pytest.fixture(scope="module")
def engine():
    host = urlparse(DB_URL).hostname
    if host not in LOCAL_HOSTS:
        pytest.fail(f"Refusing to run guide plan policy tests against non-local host {host!r}")
    engine = create_engine(DB_URL)
    yield engine
    engine.dispose()


@pytest.fixture
def conn(engine):
    with engine.connect() as connection:
        transaction = connection.begin()
        yield connection
        transaction.rollback()


def act_as(conn, user):
    conn.execute(text("RESET ROLE"))
    if user is None:
        conn.execute(text("SET LOCAL ROLE anon"))
        claims = {"role": "anon"}
    else:
        conn.execute(text("SET LOCAL ROLE authenticated"))
        claims = {"sub": str(user), "role": "authenticated"}
    conn.execute(text("SELECT set_config('request.jwt.claims', :claims, true)"), {"claims": json.dumps(claims)})


def refused(conn, statement, params=None):
    savepoint = conn.begin_nested()
    try:
        conn.execute(text(statement), params or {})
    except DBAPIError as error:
        savepoint.rollback()
        assert "permission denied" in str(error.orig), error.orig
        return True
    savepoint.rollback()
    return False


@pytest.fixture
def world(conn):
    """Alice with a shared trip plan and a goal plan with one step; Bob with nothing."""
    conn.execute(text("RESET ROLE"))
    alice, bob = uuid.uuid4(), uuid.uuid4()
    for user in (alice, bob):
        conn.execute(
            text("INSERT INTO auth.users (id, aud, role, email) VALUES (:id, 'authenticated', 'authenticated', :email)"),
            {"id": user, "email": f"{user}@policy-test.local"},
        )
    trail = conn.execute(text("SELECT id FROM public.trails LIMIT 1")).scalar_one()
    trip = conn.execute(text(
        "INSERT INTO public.guide_plans (user_id, type, goal_trail_id, target_date, party, share_token_hash, share_expires_at) "
        "VALUES (:u, 'trip', :t, '2027-07-10', 'Sam and Alex', 'deadbeef', '2027-07-14') RETURNING id"),
        {"u": alice, "t": trail}).scalar_one()
    goal = conn.execute(text(
        "INSERT INTO public.guide_plans (user_id, type, goal_trail_id, target_date) "
        "VALUES (:u, 'goal', :t, '2027-08-14') RETURNING id"), {"u": alice, "t": trail}).scalar_one()
    step = conn.execute(text(
        "INSERT INTO public.guide_plan_steps (plan_id, week_index, trail_id, planned_date, kind) "
        "VALUES (:p, 1, :t, '2027-07-31', 'build') RETURNING id"), {"p": goal, "t": trail}).scalar_one()
    return {"alice": alice, "bob": bob, "trip": trip, "goal": goal, "step": step, "trail": trail}


def test_rls_is_on(conn):
    for table in ("guide_plans", "guide_plan_steps"):
        assert conn.execute(
            text(f"SELECT relrowsecurity FROM pg_class WHERE oid = 'public.{table}'::regclass")
        ).scalar_one() is True


def test_guests_have_no_access(conn, world):
    act_as(conn, None)
    assert refused(conn, "SELECT id FROM public.guide_plans")
    assert refused(conn, "SELECT id FROM public.guide_plan_steps")


def test_other_users_see_nothing(conn, world):
    act_as(conn, world["bob"])
    assert conn.execute(text("SELECT count(*) FROM public.guide_plans WHERE user_id = :id"),
                        {"id": world["alice"]}).scalar_one() == 0
    assert conn.execute(text("SELECT count(*) FROM public.guide_plan_steps WHERE plan_id = :id"),
                        {"id": world["goal"]}).scalar_one() == 0


def test_the_owner_reads_their_plans_but_never_the_share_hash(conn, world):
    act_as(conn, world["alice"])
    rows = conn.execute(text("SELECT id, type, party FROM public.guide_plans WHERE user_id = :id ORDER BY type"),
                        {"id": world["alice"]}).all()
    assert [(r.type, r.party) for r in rows] == [("goal", None), ("trip", "Sam and Alex")]
    assert conn.execute(text("SELECT count(*) FROM public.guide_plan_steps WHERE plan_id = :id"),
                        {"id": world["goal"]}).scalar_one() == 1
    assert refused(conn, "SELECT share_token_hash FROM public.guide_plans")
    assert refused(conn, "SELECT * FROM public.guide_plans")


def test_nobody_writes_from_a_client(conn, world):
    for user in (world["alice"], world["bob"], None):
        act_as(conn, user)
        assert refused(conn, "INSERT INTO public.guide_plans (user_id, type, goal_trail_id, target_date) "
                             "VALUES (:u, 'trip', :t, '2027-01-01')", {"u": world["alice"], "t": world["trail"]})
        assert refused(conn, "UPDATE public.guide_plans SET party = 'x' WHERE id = :id", {"id": world["trip"]})
        assert refused(conn, "UPDATE public.guide_plans SET share_revoked_at = now() WHERE id = :id",
                       {"id": world["trip"]})
        assert refused(conn, "DELETE FROM public.guide_plans WHERE id = :id", {"id": world["trip"]})
        assert refused(conn, "UPDATE public.guide_plan_steps SET status = 'done' WHERE id = :id", {"id": world["step"]})
        assert refused(conn, "DELETE FROM public.guide_plan_steps WHERE id = :id", {"id": world["step"]})


def test_plans_go_with_the_account(conn, world):
    conn.execute(text("RESET ROLE"))
    conn.execute(text("DELETE FROM auth.users WHERE id = :id"), {"id": world["alice"]})
    assert conn.execute(text("SELECT count(*) FROM public.guide_plans WHERE id IN (:a, :b)"),
                        {"a": world["trip"], "b": world["goal"]}).scalar_one() == 0
    assert conn.execute(text("SELECT count(*) FROM public.guide_plan_steps WHERE id = :id"),
                        {"id": world["step"]}).scalar_one() == 0
