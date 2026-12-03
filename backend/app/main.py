import logging
import os

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.responses import JSONResponse

from app.observability import init_sentry

from app.routers import landing_hero
from app.routers import (
    announcements,
    activity,
    admin,
    admin_moderation,
    admin_official_posts,
    admin_profiles,
    admin_trail_photos,
    admin_trekly_posts,
    availability,
    comments,
    follows,
    gear,
    guide,
    guide_chat,
    guide_plans,
    hiker_search,
    me_account,
    me_alerts,
    me_featured_badges,
    me_gear,
    me_gear_import,
    me_hike_logs,
    me_milestones,
    me_plans,
    me_nudges,
    me_preferences,
    me_privacy,
    me_rank,
    me_setups,
    me_visit,
    notifications,
    public_profiles,
    season,
    signup_email,
    trail_hikers,
    trails,
    usernames,
)


def cors_options(env=os.environ) -> dict:
    return {
        # Comma-separated list, e.g. "https://trekly.app,http://localhost:3000".
        "allow_origins": [
            origin.strip()
            for origin in env.get("CORS_ORIGINS", "http://localhost:3000").split(",")
            if origin.strip()
        ],
        # Full-match regex for origins that can't be listed, such as Vercel
        # preview URLs: "https://trekly-web-[a-z0-9-]+-myteam\.vercel\.app".
        "allow_origin_regex": env.get("CORS_ORIGIN_REGEX") or None,
        "allow_credentials": True,
        "allow_methods": ["*"],
        "allow_headers": ["*"],
    }


def docs_enabled(env=os.environ) -> bool:
    """Swagger UI and the OpenAPI schema: on locally, off on Render.

    API_DOCS=true/false overrides; Render sets RENDER on every service.
    """
    setting = env.get("API_DOCS")
    if setting is not None:
        return setting.strip().lower() in ("1", "true", "yes")
    return not env.get("RENDER")


# Before the app exists, so Sentry's FastAPI integration can hook it. Off
# unless SENTRY_DSN is set (app/observability.py).
init_sentry()

app = FastAPI(
    **({} if docs_enabled() else {"docs_url": None, "redoc_url": None, "openapi_url": None})
)

logger = logging.getLogger("app.errors")


class JsonServerErrors:
    """Unexpected exceptions become a JSON 500 *inside* CORSMiddleware.

    Starlette's own handler for them sits outside every middleware, so its
    plain-text 500 carries no CORS headers and the browser reports a CORS
    block instead of the real error. This one is added before CORS (so it
    runs inside it) and its response gets the headers like any other.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = False

        async def tracking_send(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, receive, tracking_send)
        except Exception:
            logger.exception("Unhandled error on %s %s", scope.get("method"), scope.get("path"))
            if started:
                raise  # too late to send a different response
            response = JSONResponse(
                {"detail": "Something went wrong on our side. Try again in a moment."},
                status_code=500,
                headers={"Cache-Control": "no-store"},
            )
            await response(scope, receive, send)


# Order matters: the last added runs first, so CORS wraps the error handler.
app.add_middleware(JsonServerErrors)
app.add_middleware(CORSMiddleware, **cors_options())

app.include_router(trails.router)
app.include_router(guide.router)
app.include_router(guide.settings_router)
app.include_router(season.router)
app.include_router(guide_chat.router)
app.include_router(guide_plans.router)
app.include_router(guide_plans.shared_router)
app.include_router(signup_email.router)
app.include_router(trail_hikers.router)
app.include_router(activity.router)
app.include_router(activity.profile_router)
app.include_router(activity.me_router)
app.include_router(comments.router)
app.include_router(comments.comment_router)
app.include_router(follows.router)
app.include_router(hiker_search.router)
app.include_router(notifications.router)
app.include_router(availability.router)
app.include_router(gear.router)
app.include_router(me_gear_import.router)
app.include_router(me_gear.router)
app.include_router(me_account.router)
app.include_router(me_setups.router)
app.include_router(me_alerts.router)
app.include_router(me_plans.router)
app.include_router(me_hike_logs.router)
app.include_router(me_featured_badges.router)
app.include_router(me_milestones.router)
app.include_router(me_rank.router)
app.include_router(me_visit.router)
app.include_router(admin_trail_photos.router)
app.include_router(me_privacy.router)
app.include_router(me_nudges.router)
app.include_router(announcements.router)
app.include_router(announcements.me_router)
app.include_router(me_preferences.router)
app.include_router(public_profiles.router)
app.include_router(public_profiles.sitemap_router)
app.include_router(admin.router)
app.include_router(admin_moderation.router)
app.include_router(admin_profiles.router)
app.include_router(admin_official_posts.router)
app.include_router(admin_trekly_posts.router)
app.include_router(landing_hero.router)
app.include_router(landing_hero.admin_router)
app.include_router(usernames.router)


@app.get("/")
def root():
    return {
        "message": "Trail Q API running"
    }