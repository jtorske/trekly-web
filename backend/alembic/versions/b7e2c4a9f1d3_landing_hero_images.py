"""landing hero rotation: the photos and settings an admin picks per season

- landing_hero_images: one row per photo in the landing page's hero
  rotation. season is 'winter', 'summer' or 'all' (both). Three WebP
  renditions live in the public trail-photos bucket under landing/ (full
  <= 1920 px and under 400 KB, medium 1000 px, small 640 px). focal_x /
  focal_y (percent) set the CSS object-position so phones crop well. Credit
  columns follow trail_photos: anything that isn't the owner's own photo
  must name a licence and link its source page. A photo can't be active
  without alt text.
- landing_hero_settings: per season, the interval, the transition and
  whether the hero rotates at all.

Row-level security: anyone may read ACTIVE images (and the settings); no
client role may write. Every write goes through the API, which checks
ADMIN_USER_IDS and records it in admin_audit_log (five new actions).

Revision ID: b7e2c4a9f1d3
Revises: a4f7c2e9d1b6
Create Date: 2026-12-03 18:00:00.000000

"""
from typing import Sequence, Union

from alembic import op


revision: str = "b7e2c4a9f1d3"
down_revision: Union[str, Sequence[str], None] = "a4f7c2e9d1b6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

CLIENTS = "anon, authenticated"
PATH = r"^landing/[0-9a-f-]{36}-(full|medium|small)\.webp$"

ACTIONS_BEFORE = (
    "hide_profile", "unhide_profile", "clear_username", "ban_user", "unban_user", "send_password_reset",
    "resolve_report", "reopen_report", "hide_post", "unhide_post", "official_post", "delete_official_post",
    "approve_item", "hide_item", "warn_user", "suspend_user", "unsuspend_user", "lock_account",
)
ACTIONS_AFTER = ACTIONS_BEFORE + (
    "landing_hero_add", "landing_hero_update", "landing_hero_remove", "landing_hero_reorder",
    "landing_hero_settings",
)


def _audit_check(actions: tuple[str, ...]) -> None:
    listed = ", ".join(f"'{a}'" for a in actions)
    op.execute("ALTER TABLE public.admin_audit_log DROP CONSTRAINT admin_audit_log_action_check")
    op.execute(
        "ALTER TABLE public.admin_audit_log ADD CONSTRAINT admin_audit_log_action_check "
        f"CHECK (action IN ({listed}))"
    )


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE public.landing_hero_images (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            season text NOT NULL CONSTRAINT landing_hero_images_season_check
                CHECK (season IN ('winter', 'summer', 'all')),
            full_path text NOT NULL CONSTRAINT landing_hero_images_full_path_check CHECK (full_path ~ '{PATH}'),
            medium_path text NOT NULL CONSTRAINT landing_hero_images_medium_path_check CHECK (medium_path ~ '{PATH}'),
            small_path text NOT NULL CONSTRAINT landing_hero_images_small_path_check CHECK (small_path ~ '{PATH}'),
            width integer NOT NULL CHECK (width > 0),
            height integer NOT NULL CHECK (height > 0),
            focal_x real NOT NULL DEFAULT 50 CONSTRAINT landing_hero_images_focal_x_check CHECK (focal_x BETWEEN 0 AND 100),
            focal_y real NOT NULL DEFAULT 50 CONSTRAINT landing_hero_images_focal_y_check CHECK (focal_y BETWEEN 0 AND 100),
            title text CONSTRAINT landing_hero_images_title_check CHECK (title IS NULL OR length(title) BETWEEN 1 AND 120),
            author text NOT NULL CONSTRAINT landing_hero_images_author_check CHECK (length(author) BETWEEN 1 AND 200),
            license text NOT NULL CONSTRAINT landing_hero_images_license_check CHECK (length(license) BETWEEN 1 AND 80),
            license_url text CONSTRAINT landing_hero_images_license_url_check
                CHECK (license_url IS NULL OR license_url ~ '^https?://'),
            source_url text CONSTRAINT landing_hero_images_source_url_check
                CHECK (source_url IS NULL OR source_url ~ '^https?://'),
            -- 'commons' / 'openverse' (a search result or winter-queue candidate) or 'owner' (an upload).
            source text NOT NULL CONSTRAINT landing_hero_images_source_check
                CHECK (source IN ('commons', 'openverse', 'owner')),
            alt_text text NOT NULL DEFAULT '' CONSTRAINT landing_hero_images_alt_text_check CHECK (length(alt_text) <= 300),
            sort_order integer NOT NULL DEFAULT 0,
            active boolean NOT NULL DEFAULT false,
            created_by uuid NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            -- A reused photo names its licence and links where it came from.
            CONSTRAINT landing_hero_images_credit_check
                CHECK (source = 'owner' OR (license_url IS NOT NULL AND source_url IS NOT NULL)),
            -- Nothing reaches the landing page without alt text.
            CONSTRAINT landing_hero_images_active_alt_check
                CHECK (NOT active OR length(btrim(alt_text)) > 0)
        )
        """.replace("{PATH}", PATH)
    )
    op.execute("CREATE INDEX landing_hero_images_season_idx ON public.landing_hero_images (season, sort_order)")
    op.execute(
        """
        CREATE TABLE public.landing_hero_settings (
            season text PRIMARY KEY CONSTRAINT landing_hero_settings_season_check
                CHECK (season IN ('winter', 'summer')),
            interval_ms integer NOT NULL DEFAULT 7000
                CONSTRAINT landing_hero_settings_interval_check CHECK (interval_ms BETWEEN 3000 AND 30000),
            transition text NOT NULL DEFAULT 'crossfade'
                CONSTRAINT landing_hero_settings_transition_check CHECK (transition IN ('crossfade')),
            transition_ms integer NOT NULL DEFAULT 1000
                CONSTRAINT landing_hero_settings_transition_ms_check CHECK (transition_ms BETWEEN 200 AND 3000),
            rotate boolean NOT NULL DEFAULT true,
            updated_by uuid,
            updated_at timestamptz NOT NULL DEFAULT now()
        )
        """
    )
    op.execute("INSERT INTO public.landing_hero_settings (season) VALUES ('winter'), ('summer')")

    for table in ("landing_hero_images", "landing_hero_settings"):
        op.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"REVOKE ALL ON public.{table} FROM {CLIENTS}")
        op.execute(f"GRANT SELECT ON public.{table} TO {CLIENTS}")
    op.execute(
        'CREATE POLICY "landing_hero_images_select_active" ON public.landing_hero_images '
        f"FOR SELECT TO {CLIENTS} USING (active)"
    )
    op.execute(
        'CREATE POLICY "landing_hero_settings_select_all" ON public.landing_hero_settings '
        f"FOR SELECT TO {CLIENTS} USING (true)"
    )
    _audit_check(ACTIONS_AFTER)


def downgrade() -> None:
    # Storage files under landing/ are left behind (remove them through the Storage API first if needed).
    op.execute("DELETE FROM public.admin_audit_log WHERE action LIKE 'landing\\_hero\\_%'")
    _audit_check(ACTIONS_BEFORE)
    op.execute("DROP TABLE IF EXISTS public.landing_hero_settings")
    op.execute("DROP TABLE IF EXISTS public.landing_hero_images")
