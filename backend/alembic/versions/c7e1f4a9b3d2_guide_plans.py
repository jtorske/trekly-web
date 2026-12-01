"""Trekly Guide plans: fast-track goal plans and trip plans

- guide_plans: one per plan. type 'goal' (train for goal_trail_id by
  target_date, hikes_per_week) or 'trip' (hike goal_trail_id on target_date,
  with the planned start and return times and who's going). status active,
  completed or abandoned. A trip plan's "Share trip plan" link is stored only
  as the SHA-256 of its token (share_token_hash), with share_expires_at
  (the trip date + 3 days) and share_revoked_at.
- guide_plan_steps: a goal plan's weeks: week_index, trail_id, planned_date,
  status upcoming | done | skipped | swapped, kind (build, recovery, easy,
  back_to_back, overnight, goal), targets and a short note.

Private: row-level security lets a signed-in client read only its own plans
and their steps (and never the share hash); nobody writes from a client;
only the API does. Plans and steps go with the account (ON DELETE CASCADE).

Revision ID: c7e1f4a9b3d2
Revises: c5a8e2f7d3b9
Create Date: 2026-11-30 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op


revision: str = "c7e1f4a9b3d2"
down_revision: Union[str, Sequence[str], None] = "c5a8e2f7d3b9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

CLIENTS = "anon, authenticated"
PLAN_CLIENT_COLUMNS = ("id, user_id, type, goal_trail_id, target_date, status, hikes_per_week, start_time, "
                       "return_time, party, share_expires_at, share_revoked_at, completed_at, created_at, updated_at")


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE public.guide_plans (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
            type text NOT NULL CONSTRAINT guide_plans_type_check CHECK (type IN ('goal', 'trip')),
            goal_trail_id uuid NOT NULL REFERENCES public.trails (id) ON DELETE RESTRICT,
            target_date date NOT NULL,
            status text NOT NULL DEFAULT 'active'
                CONSTRAINT guide_plans_status_check CHECK (status IN ('active', 'completed', 'abandoned')),
            hikes_per_week smallint NOT NULL DEFAULT 1
                CONSTRAINT guide_plans_hikes_per_week_check CHECK (hikes_per_week BETWEEN 1 AND 3),
            start_time time,
            return_time time,
            party text CONSTRAINT guide_plans_party_check CHECK (party IS NULL OR length(party) <= 200),
            share_token_hash text CONSTRAINT guide_plans_share_token_key UNIQUE,
            share_expires_at timestamptz,
            share_revoked_at timestamptz,
            completed_at timestamptz,
            share_offer_answered_at timestamptz,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT guide_plans_share_check CHECK (share_token_hash IS NULL OR share_expires_at IS NOT NULL)
        )
        """
    )
    op.execute("CREATE INDEX guide_plans_user_idx ON public.guide_plans (user_id, status)")
    op.execute(
        """
        CREATE TABLE public.guide_plan_steps (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            plan_id uuid NOT NULL REFERENCES public.guide_plans (id) ON DELETE CASCADE,
            week_index smallint NOT NULL CONSTRAINT guide_plan_steps_week_check CHECK (week_index BETWEEN 0 AND 60),
            trail_id uuid NOT NULL REFERENCES public.trails (id) ON DELETE RESTRICT,
            planned_date date NOT NULL,
            status text NOT NULL DEFAULT 'upcoming'
                CONSTRAINT guide_plan_steps_status_check CHECK (status IN ('upcoming', 'done', 'skipped', 'swapped')),
            kind text NOT NULL CONSTRAINT guide_plan_steps_kind_check
                CHECK (kind IN ('build', 'recovery', 'easy', 'back_to_back', 'overnight', 'goal')),
            target_km numeric(5, 1),
            target_gain_m integer,
            notes text CONSTRAINT guide_plan_steps_notes_check CHECK (notes IS NULL OR length(notes) <= 300),
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now()
        )
        """
    )
    op.execute("CREATE INDEX guide_plan_steps_plan_idx ON public.guide_plan_steps (plan_id, planned_date)")

    for table in ("guide_plans", "guide_plan_steps"):
        op.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"REVOKE ALL ON public.{table} FROM {CLIENTS}")
    op.execute(
        'CREATE POLICY "guide_plans_select_own" ON public.guide_plans '
        "FOR SELECT TO authenticated USING (user_id = (select auth.uid()))"
    )
    op.execute(
        'CREATE POLICY "guide_plan_steps_select_own" ON public.guide_plan_steps '
        "FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.guide_plans p "
        "WHERE p.id = plan_id AND p.user_id = (select auth.uid())))"
    )
    # Column grant: the share token's hash is never readable from a client.
    op.execute(f"GRANT SELECT ({PLAN_CLIENT_COLUMNS}) ON public.guide_plans TO authenticated")
    op.execute("GRANT SELECT ON public.guide_plan_steps TO authenticated")


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS public.guide_plan_steps")
    op.execute("DROP TABLE IF EXISTS public.guide_plans")
