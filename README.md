# Trekly

[![Guide evals](https://github.com/jtorske/trekly-web/actions/workflows/guide-evals.yml/badge.svg)](https://github.com/jtorske/trekly-web/actions/workflows/guide-evals.yml)

A backpacking-first hiking app for Canada, centred on the Rockies. Find a
trail, see its backcountry campgrounds, plan each night of the trip, and get
an email when a sold-out Parks Canada campsite opens up.

**Live site:** [trekly.ca](https://trekly.ca)

<!-- Screenshot: landing page -->
<!-- Screenshot: trail page with campgrounds and availability -->
<!-- Screenshot: trip plan -->
<!-- Screenshot: gear page -->

## Features

- **Explore trails:** search and filter 100 popular Canadian trails (most in
  Alberta and BC), with distance, elevation, terrain and seasonal conditions.
  Metric or imperial units.
- **Backcountry campgrounds:** each trail lists its Parks Canada backcountry
  campgrounds, with live availability for your dates and a booking link.
- **Trip plans:** build a multi-night itinerary with a campground for each
  night, then check every night's availability at once.
- **Campground alerts:** watch a sold-out stay and get an email when it opens
  up. A scheduled poller checks Parks Canada every 30 minutes.
- **Trekly Guide:** a personal trail assistant with no AI in the loop. A few
  quick questions give three trails with reasons built from real numbers
  ("Like Ha Ling, which you did, but 300 m less gain"). "Am I ready?" on
  every trail page compares the trail with your Trail Journal: Ready,
  Stretch or Not yet, your estimated time, and trails to build up with.
  Code in `backend/app/guide/`; about 30 persona evals run in CI.
- **Gear:** pick items from a curated product catalogue, track the gear you
  own, and save named setups.
- **Accounts:** email sign-up with confirmation, password reset, saved
  trails, a profile with an avatar, and account deletion.

## Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, CSS Modules |
| Backend | Python 3.11, FastAPI, SQLAlchemy 2, Alembic, Uvicorn |
| Database & auth | Supabase: Postgres with row-level security, Auth, Storage |
| Email | Resend (alert emails, and Supabase Auth's emails over SMTP); Mailpit for local development |
| Hosting | Vercel (web), Render (API, Docker), GitHub Actions (alert poller) |

## Architecture

```mermaid
flowchart LR
    browser([Browser])
    subgraph Vercel
        web[Next.js frontend]
    end
    subgraph Render
        api[FastAPI API]
    end
    subgraph Supabase
        auth[Auth]
        db[(Postgres)]
        storage[Storage]
    end
    subgraph GitHub Actions
        poller[Alert poller<br/>every 30 min]
    end
    pc[Parks Canada<br/>reservation site]
    mail[Resend]

    browser --> web
    browser -- sign-in --> auth
    browser -- photos --> storage
    web -- JWT --> api
    api -- verifies JWT via JWKS --> auth
    api --> db
    api -- availability --> pc
    poller --> db
    poller -- availability --> pc
    poller -- alert emails --> mail
```

- The browser signs in with Supabase Auth and sends the access token to the
  API. The API verifies it against Supabase's published signing keys and
  scopes every `/api/me/...` query to that user.
- The API connects to Postgres directly. Row-level security also protects
  every user table from direct access with an anon or user key.
- Avatars and gear photos go straight from the browser to Supabase Storage.
- The poller (`backend/scripts/poll_alerts.py`) shares the API's code and a
  global rate limit on Parks Canada requests. It refuses overlapping runs.

## Local setup

**Prerequisites:** Python 3.11, Node.js 20+, Docker (for the local Supabase
stack).

### 1. Start Supabase

```bash
npx supabase start   # API :44321, Postgres :44322, Studio :44323, Mailpit :44324
npx supabase status  # prints the local anon key
```

Ports are moved to 443xx because Windows reserves 543xx.

### 2. Backend

```bash
cd backend
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt
cp .env.example .env
```

In `.env`, set:

```
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:44322/postgres
SUPABASE_URL=http://127.0.0.1:44321
```

Run the migrations and load the data:

```bash
python -m alembic upgrade head
python scripts/catalog.py import          # gear catalogue
python scripts/seed_trails.py             # trails
python scripts/sync_backcountry.py        # Parks Canada campgrounds (~1 min, ~55 requests)
python scripts/seed_trail_campgrounds.py  # trail ↔ campground links
uvicorn app.main:app --reload             # http://localhost:8000
```

> **Known issue:** on an empty database, `alembic upgrade head` stops at
> migration `ac80d30d85f6`. The `gear_rules` and `gear_items` tables
> predate Alembic and no migration creates them.

To try alerts locally, set `EMAIL_BACKEND=mailpit` and
`MAILPIT_URL=http://127.0.0.1:44324`, then run `python scripts/poll_alerts.py`.
Emails show up in Mailpit.

### 3. Frontend

```bash
cd frontend
npm install
cp .env.example .env.local
npm run dev                        # http://localhost:3000
```

In `.env.local`, set `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:44321` and
`NEXT_PUBLIC_SUPABASE_ANON_KEY` to the anon key from `npx supabase status`.

## Environment variables

### Frontend (`frontend/.env.local`)

The `NEXT_PUBLIC_` ones are public and end up in the browser bundle.

| Variable | Purpose | Required |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL | Yes |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anon (publishable) key | Yes |
| `NEXT_PUBLIC_API_URL` | FastAPI base URL | No (default `http://localhost:8000`) |
| `NEXT_PUBLIC_SITE_URL` | Public site origin for canonical URLs, the sitemap, social cards and structured data (`frontend/lib/site.ts`) | No (default `https://trekly.ca`) |
| `NEXT_PUBLIC_SENTRY_DSN` | Sentry DSN (browser, server and edge); Sentry stays off without it. Set in Vercel for Production only | No |
| `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` | Build-time only: upload source maps so Sentry shows readable stack traces. All three, or none | No |

Environment (`production`/`preview`/`local`) and release (the git SHA) are set at build time from Vercel's own variables; see `frontend/lib/sentryOptions.ts`.

### Backend (`backend/.env`)

| Variable | Purpose | Required |
| --- | --- | --- |
| `DATABASE_URL` | Postgres connection for the API, Alembic and scripts | Yes |
| `SUPABASE_URL` | Supabase project URL, used to verify access tokens | Yes |
| `SUPABASE_JWT_SECRET` | Only for projects still signing tokens with legacy HS256 | No |
| `CORS_ORIGINS` | Comma-separated origins allowed to call the API | No (default `http://localhost:3000`) |
| `CORS_ORIGIN_REGEX` | Full-match regex for changing origins, such as Vercel previews | No |
| `APP_URL` | Site base URL for links in emails (alerts, account, sign-up, moderation, @trekly posts); `https://trekly.ca` in production | No (default `http://localhost:3000`) |
| `EMAIL_BACKEND` | `resend`, `mailpit` or `console` | No (default `console`) |
| `RESEND_API_KEY` | Resend API key (sending access is enough) | Only with `resend` |
| `RESEND_FROM_EMAIL` | Sender for alert emails, on a domain verified in Resend, e.g. `Trekly <alerts@example.com>` | Only with `resend` |
| `MAILPIT_URL` | Local Mailpit address | Only with `mailpit` |
| `AVAILABILITY_CACHE_MINUTES` | How long Parks Canada responses are cached | No (default 5) |
| `AVAILABILITY_REQUESTS_PER_MINUTE` | Global cap on live Parks Canada requests | No (default 20) |
| `SENTRY_DSN` | Sentry DSN; Sentry stays off without it (`app/observability.py`). Environment is `production` on Render, release is `RENDER_GIT_COMMIT` | No |
| `SENTRY_ENVIRONMENT` | Overrides the Sentry environment name | No |

### Alert poller (GitHub Actions secrets)

The poller runs the backend code, so it reads the same variables. The
workflow sets these:

| Variable | Purpose | Required |
| --- | --- | --- |
| `DATABASE_URL` | Production Postgres connection (secret) | Yes |
| `APP_URL` | Production site URL for email links (secret) | Yes |
| `RESEND_API_KEY` | Resend API key (secret) | Yes |
| `RESEND_FROM_EMAIL` | Sender address (secret) | Yes |
| `EMAIL_BACKEND` | Set to `resend` in the workflow | Set in workflow |
| `ALERT_POLL_MIN_INTERVAL_MINUTES` | Skip runs closer together than this; set to 25 | Set in workflow |
| `ALERT_POLL_MAX_REQUESTS` | Parks Canada requests per run | No (default 20) |

## Deployment

| Piece | Where | How |
| --- | --- | --- |
| Frontend | Vercel project `trekly-web`, Root Directory `frontend` | Git integration: every push to `master` deploys to production |
| Domain | `trekly.ca`, registered and served by Vercel | `www.trekly.ca` and `trekly-web.vercel.app` 308-redirect to `https://trekly.ca` with the same path |
| API | Render web service `trekly-api` | Blueprint in [`render.yaml`](render.yaml): Docker build from `backend/`, auto-deploys on push |
| Alert poller | GitHub Actions | [`.github/workflows/alert-poller.yml`](.github/workflows/alert-poller.yml), every 30 minutes plus manual runs |
| Database & auth | Supabase hosted project | Migrations and seed scripts are run by hand from `backend/` |

**Where each secret goes**

- **Vercel** (Preview and Production): `NEXT_PUBLIC_SUPABASE_URL`,
  `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_API_URL`. Production only:
  `NEXT_PUBLIC_SENTRY_DSN`, and optionally `SENTRY_AUTH_TOKEN`,
  `SENTRY_ORG`, `SENTRY_PROJECT` (see Error monitoring below).
- **Render** (entered in the dashboard, never in `render.yaml`):
  `DATABASE_URL`, `SUPABASE_URL`, `CORS_ORIGINS`, `CORS_ORIGIN_REGEX`,
  `APP_URL`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `SENTRY_DSN` (the API sends the
  "we're watching" and "check now" emails). Use Supabase's pooler connection string (session mode) for
  `DATABASE_URL`, because the direct database host is IPv6-only and Render
  can't reach it. Production values: `APP_URL=https://trekly.ca` and
  `CORS_ORIGINS=https://trekly.ca,https://www.trekly.ca` (plus
  `https://trekly-web.vercel.app` while old links still land there).
- **GitHub Actions** repository secrets: `DATABASE_URL`, `APP_URL`,
  `RESEND_API_KEY`, `RESEND_FROM_EMAIL`. Until all four are set, the
  workflow skips the run with a warning instead of using up alerts without
  sending email.

### Error monitoring (Sentry)

Sentry (free tier) collects unexpected errors from the site and the API, in
organization `trekly-zo`: project `trekly-frontend` (Next.js: browser,
server and edge) and project `trekly-server` (FastAPI). Each side stays off
until its DSN is set: `NEXT_PUBLIC_SENTRY_DSN` in Vercel, `SENTRY_DSN` on
Render.

- **What's sent:** errors only, plus a 10% sample of production traces.
  Expected errors are dropped: API 4xx answers (401, 403, 404, moderation
  rejections, rate limits), Supabase sign-in 4xx and aborted requests. No
  Session Replay.
- **No personal data:** `sendDefaultPii` is off, tracebacks carry no local
  variables, and every event is scrubbed of email addresses, JWTs, auth
  headers, cookies, request bodies and token/code/email URL parameters
  (Supabase puts session tokens in the URL hash). The user is reduced to its
  id. The rules are in `frontend/lib/sentryScrub.ts` and
  `backend/app/observability.py`, with tests.
- **Tags:** `environment` is `production`, `preview` or `local`; `release`
  is the git commit SHA (`VERCEL_GIT_COMMIT_SHA`, `RENDER_GIT_COMMIT`).
- **The DSN is read at build time** on the frontend: after changing
  `NEXT_PUBLIC_SENTRY_DSN`, redeploy, or nothing changes.
- **Ad blockers:** browsers send events to a same-site path (random per
  build, `tunnelRoute` in `next.config.ts`) that Vercel rewrites to Sentry,
  because blockers commonly block `*.ingest.sentry.io`. The build also adds
  the ingest host to the Content-Security-Policy `connect-src` for any
  direct calls.
- **Readable frontend stack traces** need source maps uploaded at build
  time: set `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` (`trekly-zo`) and
  `SENTRY_PROJECT` (`trekly-frontend`) in Vercel. Without them, production
  frames are minified. Backend traces are always readable.
- **Checking it works:** `POST /api/admin/sentry-test` (admins only) raises
  on purpose and should appear in `trekly-server`; an uncaught error thrown
  in the live site should appear in `trekly-frontend`.

Supabase dashboard settings (email confirmation, redirect URLs, password
policy, SMTP) are listed in
[docs/supabase-and-accounts.md](docs/supabase-and-accounts.md#required-supabase-dashboard-settings-hosted-project).

## Performance

Lighthouse, mobile (simulated slow 4G and 4x CPU), median of 3 runs against
production:

| Page | Before (2026-11-23) | After (2026-11-30) |
| --- | --- | --- |
| `/` | 90, LCP 3.6 s | 91, LCP 3.5 s |
| `/trail-list` (Explore) | 77, LCP 5.9 s | 76, LCP 6.1 s |
| `/trails/lake-agnes-tea-house` | 82, LCP 5.0 s | 88, LCP 3.8 s |

Accessibility, Best Practices and SEO are 100 on all three. (`/activity`
scores 66 for SEO on purpose: robots.txt keeps the social feed out of search,
because profiles only reach search engines when their owner opts in.)

What changed:

- **Trail page:** the hero and avatars go through `next/image` (AVIF, then
  WebP), sized for each screen: a phone gets a ~27 KB AVIF hero instead of a
  197 KB WebP. Trail photos also have a ~1000 px rendition
  (`trail_photos.medium_path`).
- **Explore:** the server sends the first 24 cards (`FIRST_CARDS`) and the
  rest render right after; only the first card's photo is high priority;
  the browser preconnects to Supabase Storage; the heading font isn't
  preloaded.
- **Everywhere:** Sentry's tracing code is compiled out of the frontend
  (errors are still reported); fonts are served from the repo
  (`next/font/local`, see `app/fonts.ts`).

Explore's simulated score is limited by framework JavaScript and
supabase-js (see Known follow-ups); its real first paint, the
server-rendered first photo, is about 0.45 s unthrottled.

## Testing

```bash
# Backend (from backend/): API, auth, ownership, catalogue pipeline, alerts, plans
python -m pytest

# Storage policy tests, which run only against the local Supabase stack
LOCAL_SUPABASE_DB_URL=postgresql://postgres:postgres@127.0.0.1:44322/postgres   python -m pytest tests/test_avatar_storage_policies.py

# Frontend (from frontend/)
npm test && npx tsc --noEmit -p . && npm run lint && npm run build
```

Backend tests use an in-memory database and never touch `DATABASE_URL`.

## Project structure

```
.github/workflows/   Scheduled alert poller
backend/
  app/               FastAPI app: routers, models, auth, Parks Canada client, alert poller
  alembic/           Database migrations
  catalog_data/      Curated trail, campground and gear data
  scripts/           Seeding, catalogue sync and poller entry points
  tests/             pytest suite
frontend/
  app/               Next.js routes (Explore, trail pages, plans, alerts, gear, profile)
  components/        Shared UI
  lib/               API clients, auth and domain logic, with node:test tests
supabase/            Local Supabase stack config
docs/                Design notes: accounts and RLS, gear catalogue, backcountry data
render.yaml          Render Blueprint for the API
```

## Known follow-ups

- **supabase-js on every page.** The root layout's `AuthProvider` imports
  `@supabase/supabase-js`, so every page, signed in or not, downloads a
  ~65 KB chunk that Lighthouse reports as ~83% unused (realtime, storage and
  PostgREST code the page never calls). Loading the client lazily, or only
  the auth part, would trim it, but it means restructuring how the session
  is restored on load. Deferred on purpose (2026-11-23): auth is too risky
  to reshuffle for 65 KB.

## Copyright

© 2026 Jordan Torske. All rights reserved. The source is public for reference
only; no license is granted to copy, modify or distribute it.
