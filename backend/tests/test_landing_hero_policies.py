"""landing_hero_images / landing_hero_settings against the local Supabase stack
(migration b7e2c4a9f1d3): anyone reads active photos and the settings; no
client role (not even a signed-in admin) can write. Writes go through the API.

Opt-in and local-only, like test_profile_privacy_policies.py: set
LOCAL_SUPABASE_DB_URL. Every test runs in a transaction that is rolled back.
"""

import uuid

import pytest
from sqlalchemy import text

from tests.test_profile_privacy_policies import DB_URL, act_as, as_admin, conn, engine, refused  # noqa: F401

pytestmark = pytest.mark.skipif(not DB_URL, reason="LOCAL_SUPABASE_DB_URL not set (local Supabase stack only)")

# The configured admin (ADMIN_USER_IDS) is just another signed-in user to Postgres.
SOMEONE = uuid.uuid4()


def insert(conn, active, alt="Snow on a lake", season="winter"):  # noqa: F811
    name = uuid.uuid4()
    row_id = uuid.uuid4()
    conn.execute(text(
        "INSERT INTO public.landing_hero_images (id, season, full_path, medium_path, small_path, width, height, "
        "author, license, license_url, source_url, source, alt_text, active, created_by) VALUES "
        "(:id, :season, :f, :m, :s, 1920, 1280, 'JLRPHOTO', 'CC BY-SA 4.0', "
        "'https://creativecommons.org/licenses/by-sa/4.0/', 'https://commons.wikimedia.org/wiki/File:X.jpg', "
        "'commons', :alt, :active, :by)"
    ), {"id": row_id, "season": season, "f": f"landing/{name}-full.webp", "m": f"landing/{name}-medium.webp",
        "s": f"landing/{name}-small.webp", "alt": alt, "active": active, "by": SOMEONE})
    return row_id


def test_clients_read_only_active_photos(conn):  # noqa: F811
    as_admin(conn)
    live, off = insert(conn, True), insert(conn, False, alt="")
    for who in (None, SOMEONE):
        act_as(conn, who)
        ids = {row[0] for row in conn.execute(text("SELECT id FROM public.landing_hero_images"))}
        assert live in ids and off not in ids
        assert conn.execute(text("SELECT count(*) FROM public.landing_hero_settings")).scalar() == 2


def test_no_client_can_write(conn):  # noqa: F811
    as_admin(conn)
    live = insert(conn, True)
    for who in (None, SOMEONE):
        act_as(conn, who)
        name = uuid.uuid4()
        assert refused(conn, (
            "INSERT INTO public.landing_hero_images (season, full_path, medium_path, small_path, width, height, author, "
            "license, source, created_by) VALUES ('winter', :f, :f, :f, 1, 1, 'x', 'x', 'owner', :by)"),
            {"f": f"landing/{name}-full.webp", "by": SOMEONE})
        assert refused(conn, "UPDATE public.landing_hero_images SET active = false WHERE id = :id", {"id": live})
        assert refused(conn, "DELETE FROM public.landing_hero_images WHERE id = :id", {"id": live})
        assert refused(conn, "UPDATE public.landing_hero_settings SET rotate = false")
        assert refused(conn, "INSERT INTO public.landing_hero_settings (season) VALUES ('summer')")


def test_the_table_enforces_alt_text_credits_and_paths(conn):  # noqa: F811
    as_admin(conn)
    with pytest.raises(Exception, match="landing_hero_images_active_alt_check"):
        nested = conn.begin_nested()
        try:
            insert(conn, True, alt="  ")
        finally:
            nested.rollback()
    assert refused(conn, (
        "INSERT INTO public.landing_hero_images (season, full_path, medium_path, small_path, width, height, author, "
        "license, source, created_by) VALUES ('winter', 'landing/x-full.webp', 'landing/x-full.webp', "
        "'landing/x-full.webp', 1, 1, 'x', 'x', 'owner', :by)"), {"by": SOMEONE}, reason="full_path_check")
    name = uuid.uuid4()
    assert refused(conn, (
        "INSERT INTO public.landing_hero_images (season, full_path, medium_path, small_path, width, height, author, "
        "license, source, created_by) VALUES ('winter', :f, :f, :f, 1, 1, 'x', 'CC BY 4.0', 'commons', :by)"),
        {"f": f"landing/{name}-full.webp", "by": SOMEONE}, reason="landing_hero_images_credit_check")
    assert refused(conn, "INSERT INTO public.admin_audit_log (admin_id, action) VALUES (:a, 'landing_hero_nope')",
                   {"a": SOMEONE}, reason="admin_audit_log_action_check")
    conn.execute(text("INSERT INTO public.admin_audit_log (admin_id, action) VALUES (:a, 'landing_hero_add')"),
                 {"a": SOMEONE})
