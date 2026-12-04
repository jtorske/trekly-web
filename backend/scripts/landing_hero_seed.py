"""Seed the landing hero's winter rotation with the three winter photos the
landing page already shows (frontend/lib/landingPhotos.ts), credits unchanged,
so the live site looks the same until the set is edited in /admin/landing-hero.

Each photo goes through the hero pipeline (app/landing_hero.py: AVIF + WebP
renditions and portrait crops) into the trail-photos bucket under landing/,
and gets an active row in landing_hero_images. These files are only 1920 px
wide: run scripts/landing_hero_renditions.py --force afterwards to remake
them from the Commons originals. Photos already seeded (same source page)
are skipped, so a rerun changes nothing.

    python scripts/landing_hero_seed.py             # dry run: what would be added
    python scripts/landing_hero_seed.py --apply     # upload + insert

Uses DATABASE_URL, SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from the
environment (backend/.env: the LOCAL stack). The rows are credited to the
first id in ADMIN_USER_IDS, or --created-by.
"""

import argparse
import sys
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(ROOT / ".env")

from app import landing_hero as hero  # noqa: E402
from app.config import admin_user_ids  # noqa: E402
from app.database import SessionLocal  # noqa: E402
from app.models.landing_hero import LandingHeroImage  # noqa: E402
from app.routers.landing_hero import upload_photo_files  # noqa: E402
from app.trail_photos import storage_from_env  # noqa: E402

IMAGES = ROOT.parent / "frontend" / "public" / "images"

SEEDS = [
    {
        "file": "winter-emerald-lake-dusk.webp",
        "title": "Emerald Lake, Yoho",
        "author": "JLRPHOTO",
        "license": "CC BY-SA 4.0",
        "license_url": "https://creativecommons.org/licenses/by-sa/4.0/",
        "source_url": "https://commons.wikimedia.org/wiki/File:Emerald_Lake_Yoho_Winter_BC.jpg",
        "alt_text": "Emerald Lake at dusk in winter: a lit lodge among snowy spruce, reflected in open water, "
                    "with a footbridge and snow-covered peaks behind.",
        "focal_x": 50.0, "focal_y": 50.0,
    },
    {
        "file": "winter-lake-louise.webp",
        "title": "Lake Louise, Banff",
        "author": "Jack Borno",
        "license": "CC BY-SA 3.0",
        "license_url": "https://creativecommons.org/licenses/by-sa/3.0/",
        "source_url": "https://commons.wikimedia.org/wiki/File:Lake_Louise_Winter_-_panoramio.jpg",
        "alt_text": "Frozen, snow-covered Lake Louise behind a wooden railing, steep forested slopes "
                    "rising on both sides into low cloud.",
        "focal_x": 50.0, "focal_y": 50.0,
    },
    {
        "file": "winter-emerald-lake-ice.webp",
        "title": "Emerald Lake, Yoho",
        "author": "Natulive Canada",
        "license": "CC BY-SA 4.0",
        "license_url": "https://creativecommons.org/licenses/by-sa/4.0/",
        "source_url": "https://commons.wikimedia.org/wiki/File:Emerald_Lake_in_Winter.jpg",
        "alt_text": "The frozen surface of Emerald Lake under a clear blue sky, with dark forest and "
                    "snowy limestone peaks beyond.",
        # The old hero used object-position "center 65%" for this one.
        "focal_x": 50.0, "focal_y": 65.0,
    },
]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--apply", action="store_true", help="upload and insert (default: dry run)")
    parser.add_argument("--created-by", type=uuid.UUID, help="admin id to credit (default: first ADMIN_USER_IDS)")
    args = parser.parse_args()

    created_by = args.created_by or (uuid.UUID(sorted(admin_user_ids())[0]) if admin_user_ids() else None)
    if created_by is None:
        parser.error("set ADMIN_USER_IDS or pass --created-by")

    db = SessionLocal()
    try:
        print(f"database: {db.get_bind().url.render_as_string(hide_password=True)}")
        existing = {url for (url,) in db.query(LandingHeroImage.source_url).all()}
        todo = [seed for seed in SEEDS if seed["source_url"] not in existing]
        for seed in SEEDS:
            state = "add" if seed in todo else "already seeded, skip"
            print(f"  {seed['title']:<22} {seed['author']:<16} {state}")
        if not args.apply:
            print(f"dry run: {len(todo)} to add. Rerun with --apply.")
            return 0
        storage, originals = storage_from_env(), storage_from_env(hero.ORIGINALS_BUCKET)
        if storage is None or originals is None:
            print("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set", file=sys.stderr)
            return 1
        last = db.query(LandingHeroImage.sort_order).filter(LandingHeroImage.season.in_(("winter", "all"))) \
            .order_by(LandingHeroImage.sort_order.desc()).first()
        order = (last[0] + 1) if last else 0
        for seed in todo:
            original = (IMAGES / seed["file"]).read_bytes()
            made = hero.make_renditions(original, min_width=1000, focal_x=seed["focal_x"], focal_y=seed["focal_y"])
            stem = hero.new_stem()
            upload_photo_files(storage, originals, stem, original, made)
            full, medium, small = hero.legacy_paths(stem, made)
            fields = {k: v for k, v in seed.items() if k != "file"}
            db.add(LandingHeroImage(
                season="winter", full_path=full, medium_path=medium, small_path=small,
                renditions=hero.manifest(stem, made), original_path=f"{stem}.{hero.original_kind(original)[0]}",
                width=made.width, height=made.height, source="commons", active=True, sort_order=order,
                created_by=created_by, **fields,
            ))
            db.commit()
            order += 1
            print(f"  added {seed['title']} ({made.width}x{made.height})")
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
