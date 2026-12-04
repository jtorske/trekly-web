"""Remake landing hero photos made before the AVIF renditions (migration d1f7b3a9c5e2).

Each row without renditions gets its full-size original again and the whole
set made from it (app/landing_hero.py): AVIF + WebP at 640-3200 px, portrait
crops around its focal point, the original kept in the private
landing-originals bucket. The row then points at the new files and the old
1920 px WebP files are deleted. Credits, alt text, focal point, order and
on/off are left alone.

Where originals come from:
- 'commons': the file page in source_url, read through the Commons API;
- 'openverse': the candidate id in the row's landing_hero_add audit entry;
- 'owner' / 'external' (uploads): there's no source to fetch; listed as
  "re-upload" and left as they are.

    python scripts/landing_hero_renditions.py              # dry run: what would change
    python scripts/landing_hero_renditions.py --apply      # fetch, upload, update, delete old files
    python scripts/landing_hero_renditions.py --apply --id <uuid> --force   # one row, even if done

Uses DATABASE_URL, SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from the
environment (backend/.env: the LOCAL stack). For hosted, load
backend/.env.hosted for that one command, with the owner's approval.
"""

import argparse
import sys
import time
import urllib.parse
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(ROOT / ".env")

from app import landing_hero as hero  # noqa: E402
from app.database import SessionLocal  # noqa: E402
from app.models.admin import AdminAuditLog  # noqa: E402
from app.models.landing_hero import LandingHeroImage  # noqa: E402
from app.routers.landing_hero import upload_photo_files  # noqa: E402
from app.trail_photos import PhotoError, SourceBusy, StorageError, fetch_image, storage_from_env  # noqa: E402
from scripts.find_trail_photos import COMMONS_API  # noqa: E402

COMMONS_PAGE = "https://commons.wikimedia.org/wiki/"


def commons_candidate(source_url: str) -> dict | None:
    """{"image_url", "width"} for a Commons file page, from the API."""
    if not source_url or not source_url.startswith(COMMONS_PAGE):
        return None
    title = urllib.parse.unquote(source_url[len(COMMONS_PAGE):].split("?")[0].split("#")[0])
    data = hero.http_get(COMMONS_API, {"action": "query", "format": "json", "formatversion": "2",
                                       "prop": "imageinfo", "iiprop": "url|size", "titles": title})
    pages = ((data or {}).get("query") or {}).get("pages") or []
    info = (pages[0].get("imageinfo") or [None])[0] if pages else None
    if not info or not info.get("url"):
        return None
    return {"image_url": info["url"], "width": info.get("width") or 0}


def openverse_candidate(db, row: LandingHeroImage) -> dict | None:
    """The search result the row was added from (its audit entry's candidate id)."""
    entries = db.query(AdminAuditLog).filter(AdminAuditLog.action == "landing_hero_add").all()
    for entry in entries:
        details = entry.details or {}
        if details.get("image_id") == str(row.id) and details.get("candidate_id"):
            return hero.lookup(details["candidate_id"])
    return None


def plan(db, row: LandingHeroImage) -> tuple[str, dict | None]:
    if row.source == "commons":
        found = commons_candidate(row.source_url)
        return ("remake from Commons" if found else "Commons file not found, skip"), found
    if row.source == "openverse":
        found = openverse_candidate(db, row)
        return ("remake from Openverse" if found else "no Openverse id on record, skip"), found
    return "upload: re-upload it on /admin/landing-hero", None


def remake(db, row: LandingHeroImage, candidate: dict, storage, originals) -> str:
    original, made = hero.fetch_original(candidate, fetch_image, row.focal_x, row.focal_y)
    stem = hero.new_stem()
    new_paths, original_path = upload_photo_files(storage, originals, stem, original, made)
    old_paths = sorted({row.full_path, row.medium_path, row.small_path, *hero.manifest_paths(row.renditions)})
    old_original = row.original_path
    row.full_path, row.medium_path, row.small_path = hero.legacy_paths(stem, made)
    row.renditions = hero.manifest(stem, made)
    row.original_path = original_path
    row.width, row.height = made.width, made.height
    try:
        db.commit()
    except Exception:
        db.rollback()
        storage.delete(new_paths)
        originals.delete([original_path])
        raise
    # Old files go only after the row points at the new ones.
    try:
        storage.delete(old_paths)
        if old_original:
            originals.delete([old_original])
    except StorageError as error:
        print(f"    (couldn't delete old files: {error})")
    sizes = ", ".join(f"{r.width}: {len(r.avif or r.webp) // 1024} KB" for r in made.landscape + made.portrait)
    return f"{made.width}x{made.height} original ({len(original) // 1024} KB); avif {sizes}"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--apply", action="store_true", help="fetch, upload and update (default: dry run)")
    parser.add_argument("--id", type=uuid.UUID, action="append", help="only these rows")
    parser.add_argument("--force", action="store_true", help="also rows that already have renditions")
    args = parser.parse_args()

    if not hero.avif_supported():
        print("This Pillow can't write AVIF; install the version in requirements.txt.", file=sys.stderr)
        return 1
    db = SessionLocal()
    try:
        print(f"database: {db.get_bind().url.render_as_string(hide_password=True)}")
        query = db.query(LandingHeroImage).order_by(LandingHeroImage.season, LandingHeroImage.sort_order)
        if args.id:
            query = query.filter(LandingHeroImage.id.in_(args.id))
        rows = [r for r in query.all() if args.force or not r.renditions]
        plans = []
        for row in rows:
            action, candidate = plan(db, row)
            plans.append((row, candidate))
            state = "on " if row.active else "off"
            print(f"  {state} {row.season:<6} {row.author[:18]:<18} {(row.title or '')[:22]:<22} {action}")
        todo = [(row, c) for row, c in plans if c]
        if not args.apply:
            print(f"dry run: {len(todo)} to remake. Rerun with --apply.")
            return 0
        storage, originals = storage_from_env(), storage_from_env(hero.ORIGINALS_BUCKET)
        if storage is None or originals is None:
            print("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set", file=sys.stderr)
            return 1
        failed = 0
        for row, candidate in todo:
            try:
                print(f"  {row.author}: {remake(db, row, candidate, storage, originals)}")
            except SourceBusy as busy:
                print(f"  {row.author}: source busy, retry in {busy.retry_after} s")
                failed += 1
            except (PhotoError, StorageError) as error:
                print(f"  {row.author}: failed: {error}")
                failed += 1
            time.sleep(1)  # gentle on Wikimedia
        print(f"Remade {len(todo) - failed}; {failed} failed (rerun to retry).")
        return 1 if failed else 0
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
