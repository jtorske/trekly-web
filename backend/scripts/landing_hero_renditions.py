"""Remake landing hero photos: rows made before the AVIF renditions (migration
d1f7b3a9c5e2), or, with --force, every row after the rendition settings change.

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
  "re-upload" and left as they are, unless --original ID=FILE gives the
  full-size file (downloaded from the photo's source page by hand).

With --landscape-only, a row that already has portrait crops keeps them
(files and focal point as they are); only the landscape files are remade.

    python scripts/landing_hero_renditions.py              # dry run: what would change
    python scripts/landing_hero_renditions.py --apply      # fetch, upload, update, delete old files
    python scripts/landing_hero_renditions.py --apply --id <uuid> --force   # one row, even if done
    python scripts/landing_hero_renditions.py --apply --keep-old old.json   # keep the old files, listed in old.json
    python scripts/landing_hero_renditions.py --force --landscape-only --original <uuid>=photo.jpg   # dry run, all rows
    python scripts/landing_hero_renditions.py --delete-old old.json         # delete them once the new ones are verified

Uses DATABASE_URL, SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from the
environment (backend/.env: the LOCAL stack). For hosted, load
backend/.env.hosted for that one command, with the owner's approval.
"""

import argparse
import dataclasses
import json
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
    return {"image_url": info["url"], "width": info.get("width") or 0, "height": info.get("height") or 0}


def openverse_candidate(db, row: LandingHeroImage) -> dict | None:
    """The search result the row was added from (its audit entry's candidate id)."""
    entries = db.query(AdminAuditLog).filter(AdminAuditLog.action == "landing_hero_add").all()
    for entry in entries:
        details = entry.details or {}
        if details.get("image_id") == str(row.id) and details.get("candidate_id"):
            return hero.lookup(details["candidate_id"])
    return None


def file_candidate(path: Path) -> dict:
    """A full-size original given on the command line, as a candidate."""
    from PIL import Image
    with Image.open(path) as probe:
        width, height = probe.size
        if (probe.getexif() or {}).get(274) in (5, 6, 7, 8):
            width, height = height, width
    return {"file": str(path), "image_url": str(path), "width": width, "height": height}


def plan(db, row: LandingHeroImage, files: dict | None = None) -> tuple[str, dict | None]:
    if files and str(row.id) in files:
        return "remake from the given original", file_candidate(files[str(row.id)])
    if row.source == "commons":
        found = commons_candidate(row.source_url)
        return ("remake from Commons" if found else "Commons file not found, skip"), found
    if row.source == "openverse":
        found = openverse_candidate(db, row)
        return ("remake from Openverse" if found else "no Openverse id on record, skip"), found
    return "upload: re-upload it on /admin/landing-hero", None


def old_files(row: LandingHeroImage) -> list[str]:
    return sorted({row.full_path, row.medium_path, row.small_path, *hero.manifest_paths(row.renditions)})


def kept_portrait(row: LandingHeroImage, landscape_only: bool) -> dict | None:
    """The row's portrait entries to keep (--landscape-only), if it has any."""
    if not landscape_only or not (row.renditions or {}).get("portrait"):
        return None
    return {"portrait": row.renditions["portrait"], "portrait_position": row.renditions.get("portrait_position")}


def replaced_files(row: LandingHeroImage, keep: dict | None) -> list[str]:
    """The row's files the remake replaces (all of them, less kept portraits)."""
    kept = set(hero.manifest_paths({"portrait": keep["portrait"]})) if keep else set()
    return [f for f in old_files(row) if f not in kept]


def planned_files(width: int, height: int, portraits: bool = True) -> list[str]:
    """The file names a remake will create (the uuid is new: shown as <new>)."""
    if width * height > hero.MAX_DECODED_PIXELS:  # a JPEG this big decodes at half size
        width, height = width // 2, height // 2
    widths = hero.landscape_widths(width)
    (left, _, right, _), _ = hero.portrait_crop(width, height, 50, 50)
    crop_w = right - left
    names = [f"l{w}" for w in widths]
    if portraits:
        names += [f"p{w}x{h}" for w, h in hero.PORTRAIT_SIZES if crop_w >= w * 0.9]
    return [f"landing/<new>-{n}.{ext}" for n in names for ext in ("avif", "webp")]


def remake(db, row: LandingHeroImage, candidate: dict, storage, originals, keep_old: list | None,
           landscape_only: bool = False) -> str:
    if candidate.get("file"):
        original = Path(candidate["file"]).read_bytes()
        made = hero.make_renditions(original, hero.MIN_WIDTH, row.focal_x, row.focal_y)
    else:
        original, made = hero.fetch_original(candidate, fetch_image, row.focal_x, row.focal_y)
    keep = kept_portrait(row, landscape_only)
    if keep:
        made = dataclasses.replace(made, portrait=())
    stem = hero.new_stem()
    new_paths, original_path = upload_photo_files(storage, originals, stem, original, made)
    old_paths = replaced_files(row, keep)
    old_original = row.original_path
    row.full_path, row.medium_path, row.small_path = hero.legacy_paths(stem, made)
    row.renditions = {**hero.manifest(stem, made), **keep} if keep else hero.manifest(stem, made)
    row.original_path = original_path
    row.width, row.height = made.width, made.height
    try:
        db.commit()
    except Exception:
        db.rollback()
        storage.delete(new_paths)
        originals.delete([original_path])
        raise
    sizes = ", ".join(f"{r.width}: {len(r.avif or r.webp) // 1024} KB" for r in made.landscape + made.portrait)
    created = "\n".join(f"      + {p}" for p in new_paths + [f"landing-originals/{original_path}"])
    if keep_old is not None:
        keep_old.append({"id": str(row.id), "files": old_paths,
                         "original": old_original})
        return (f"{made.width}x{made.height} original ({len(original) // 1024} KB); avif {sizes}\n{created}\n"
                f"      kept for now: {', '.join(old_paths)}")
    # Old files go only after the row points at the new ones.
    try:
        storage.delete(old_paths)
        if old_original:
            originals.delete([old_original])
    except StorageError as error:
        print(f"    (couldn't delete old files: {error})")
    return f"{made.width}x{made.height} original ({len(original) // 1024} KB); avif {sizes}\n{created}"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--apply", action="store_true", help="fetch, upload and update (default: dry run)")
    parser.add_argument("--id", type=uuid.UUID, action="append", help="only these rows")
    parser.add_argument("--force", action="store_true", help="also rows that already have renditions")
    parser.add_argument("--keep-old", metavar="JSON", help="don't delete the old files; list them in this file")
    parser.add_argument("--delete-old", metavar="JSON", help="delete the old files a --keep-old run listed, and exit")
    parser.add_argument("--landscape-only", action="store_true", help="keep rows' portrait crops as they are")
    parser.add_argument("--original", action="append", default=[], metavar="ID=FILE",
                        help="the full-size original for an uploaded row")
    args = parser.parse_args()
    files = dict(item.split("=", 1) for item in args.original)

    if args.delete_old:
        storage, originals = storage_from_env(), storage_from_env(hero.ORIGINALS_BUCKET)
        entries = json.loads(Path(args.delete_old).read_text(encoding="utf-8"))
        db = SessionLocal()
        try:
            for entry in entries:
                row = db.get(LandingHeroImage, uuid.UUID(entry["id"]))
                live = set(old_files(row)) if row else set()
                # Never delete a file a row still points at.
                files = [f for f in entry["files"] if f not in live]
                print(f"  {entry['id']}: deleting {len(files)} files" + (f" (kept {len(entry['files']) - len(files)} still in use)" if len(files) < len(entry["files"]) else ""))
                for f in files:
                    print(f"      - {f}")
                if files:
                    storage.delete(files)
                if entry.get("original") and (not row or row.original_path != entry["original"]):
                    originals.delete([entry["original"]])
        finally:
            db.close()
        return 0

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
            action, candidate = plan(db, row, files)
            plans.append((row, candidate))
            state = "on " if row.active else "off"
            print(f"  {state} {row.season:<6} {row.author[:18]:<18} {(row.title or '')[:22]:<22} {action}")
            if candidate:
                width, height = candidate.get("width") or row.width, candidate.get("height") or row.height
                print(f"      original: {candidate['image_url'].split('?')[0]} ({width}x{height})")
                keep = kept_portrait(row, args.landscape_only)
                for f in planned_files(width, height, portraits=not keep):
                    print(f"      + {f}")
                for f in replaced_files(row, keep):
                    print(f"      - {f}")
                if keep:
                    print(f"      = keeps {len(keep['portrait'])} portrait crops")
        todo = [(row, c) for row, c in plans if c]
        if not args.apply:
            print(f"dry run: {len(todo)} to remake. Rerun with --apply.")
            return 0
        storage, originals = storage_from_env(), storage_from_env(hero.ORIGINALS_BUCKET)
        if storage is None or originals is None:
            print("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set", file=sys.stderr)
            return 1
        failed = 0
        kept: list | None = [] if args.keep_old else None
        for row, candidate in todo:
            try:
                print(f"  {row.author}: {remake(db, row, candidate, storage, originals, kept, args.landscape_only)}")
            except SourceBusy as busy:
                print(f"  {row.author}: source busy, retry in {busy.retry_after} s")
                failed += 1
            except (PhotoError, StorageError) as error:
                print(f"  {row.author}: failed: {error}")
                failed += 1
            time.sleep(1)  # gentle on Wikimedia
        if kept is not None:
            Path(args.keep_old).write_text(json.dumps(kept, indent=1), encoding="utf-8")
            print(f"Old files kept; listed in {args.keep_old} (--delete-old {args.keep_old} removes them).")
        print(f"Remade {len(todo) - failed}; {failed} failed (rerun to retry).")
        return 1 if failed else 0
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
