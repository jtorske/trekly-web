from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.testclient import TestClient

from app.main import cors_options, docs_enabled

PREVIEW_REGEX = r"https://trekly-web-[a-z0-9-]+-myteam\.vercel\.app"


def client_for(env):
    app = FastAPI()
    app.add_middleware(CORSMiddleware, **cors_options(env))

    @app.get("/ping")
    def ping():
        return {"ok": True}

    return TestClient(app)


def allowed_origin(client, origin):
    response = client.get("/ping", headers={"Origin": origin})
    return response.headers.get("access-control-allow-origin")


def test_defaults_to_local_dev_only():
    client = client_for({})
    assert allowed_origin(client, "http://localhost:3000") == "http://localhost:3000"
    assert allowed_origin(client, "https://trekly.ca") is None


def test_lists_exact_origins():
    client = client_for({"CORS_ORIGINS": " https://trekly.ca , https://www.trekly.ca,http://localhost:3000 "})
    for origin in ("https://trekly.ca", "https://www.trekly.ca", "http://localhost:3000"):
        assert allowed_origin(client, origin) == origin
    assert allowed_origin(client, "https://trekly.ca.evil.com") is None


def test_regex_allows_vercel_previews_only_for_the_team():
    client = client_for({"CORS_ORIGINS": "https://trekly.ca", "CORS_ORIGIN_REGEX": PREVIEW_REGEX})
    for origin in (
        "https://trekly-web-abc123xyz-myteam.vercel.app",
        "https://trekly-web-git-feature-x-myteam.vercel.app",
    ):
        assert allowed_origin(client, origin) == origin
    for origin in (
        "https://trekly-web-abc123-otherteam.vercel.app",
        "https://trekly-web-abc123-myteam.vercel.app.evil.com",
        "http://trekly-web-abc123-myteam.vercel.app",
    ):
        assert allowed_origin(client, origin) is None


def test_preflight_for_authorised_request():
    client = client_for({"CORS_ORIGIN_REGEX": PREVIEW_REGEX})
    origin = "https://trekly-web-abc123-myteam.vercel.app"
    response = client.options(
        "/ping",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "PUT",
            "Access-Control-Request-Headers": "authorization,content-type",
        },
    )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == origin


def test_api_docs_are_on_locally_and_off_on_render():
    assert docs_enabled({}) is True
    assert docs_enabled({"RENDER": "true"}) is False
    assert docs_enabled({"RENDER": "true", "API_DOCS": "true"}) is True
    assert docs_enabled({"API_DOCS": "false"}) is False



def test_unexpected_errors_are_json_with_cors_headers():
    """A crash still reaches the browser as a readable JSON 500, not a CORS block."""
    from app.main import JsonServerErrors

    app = FastAPI()
    app.add_middleware(JsonServerErrors)
    app.add_middleware(CORSMiddleware, **cors_options({}))

    @app.get("/boom")
    def boom():
        raise RuntimeError("boom")

    response = TestClient(app).get("/boom", headers={"Origin": "http://localhost:3000"})
    assert response.status_code == 500
    assert response.headers["access-control-allow-origin"] == "http://localhost:3000"
    assert response.json() == {"detail": "Something went wrong on our side. Try again in a moment."}


def test_the_real_app_puts_the_error_handler_inside_cors():
    from app.main import JsonServerErrors, app

    order = [m.cls for m in app.user_middleware]  # outermost first
    assert order.index(CORSMiddleware) < order.index(JsonServerErrors)
