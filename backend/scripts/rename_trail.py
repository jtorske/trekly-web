"""Rename a catalogue trail without losing it.

The catalogue sync (app/trail_catalog.sync_trails) matches trails by name and
province, so renaming only catalog_data/trails_canada.json would retire the
trail and insert a new one, cutting it off from its hikes, photos, saves and
alerts. This renames the database row in place (id and slug, hence the URL,
stay the same) and the name everywhere the catalogue files key on it:

    trails_canada.json   the entry's "name"
    trail_routes.json    the entry's key and "name"
    trail_route_specs.json  the spec's key (slug of name + province)

Run from backend/. Dry run by default; --apply writes. A database other than
a local one also needs --confirm-host <host> (the files are written only
together with a local database, so run the hosted rename with --db-only):

    python scripts/rename_trail.py "Wild Pacific Trail" "Wild Pacific Trail: Lighthouse Loop" BC
    python scripts/rename_trail.py ... --apply
    python scripts/rename_trail.py ... --apply --db-only --confirm-host <host>   # hosted
"""

import argparse
import json
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.append(str(BACKEND))
sys.path.append(str(BACKEND / "scripts"))

from trail_routes import slug  # noqa: E402

DATA = BACKEND / "catalog_data"
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


def replace_once(text, old, new, what):
    count = text.count(old)
    if count != 1:
        raise SystemExit(f"{what}: expected exactly one {old!r}, found {count}")
    return text.replace(old, new)


def rename_files(old, new, province, apply):
    changes = []
    old_key, new_key = slug(old, province), slug(new, province)

    path = DATA / "trails_canada.json"
    text = path.read_text(encoding="utf-8")
    entries = [t for t in json.loads(text)["trails"] if t["name"] == old and t["province_code"] == province]
    if len(entries) != 1:
        raise SystemExit(f"trails_canada.json: expected one {old} ({province}), found {len(entries)}")
    text = replace_once(text, f'"name": {json.dumps(old, ensure_ascii=False)},', f'"name": {json.dumps(new, ensure_ascii=False)},',
                        "trails_canada.json")
    changes.append((path, text))

    path = DATA / "trail_routes.json"
    routes = json.loads(path.read_text(encoding="utf-8"))
    if old_key in routes["trails"]:
        entry = routes["trails"].pop(old_key)
        entry["name"] = new
        routes["trails"][new_key] = entry
        changes.append((path, json.dumps(routes, ensure_ascii=False, separators=(",", ":")) + "\n"))

    path = DATA / "trail_route_specs.json"
    text = path.read_text(encoding="utf-8")
    if f'"{old_key}":' in text:
        text = replace_once(text, f'"{old_key}":', f'"{new_key}":', "trail_route_specs.json")
        changes.append((path, text))

    for path, _ in changes:
        print(f"  file: {path.name}")
    if apply:
        for path, text in changes:
            path.write_text(text, encoding="utf-8", newline="")
    return old_key, new_key


def rename_db(old, new, province, apply, confirm_host):
    from sqlalchemy import text

    from app.database import SessionLocal, engine

    host = engine.url.host or ""
    if apply and host not in LOCAL_HOSTS and confirm_host != host:
        raise SystemExit(f"Refusing to write to {host}: pass --confirm-host {host}")
    db = SessionLocal()
    try:
        rows = db.execute(text("select id, slug, name from trails where name = :n and province_code = :p"),
                          {"n": old, "p": province}).fetchall()
        clash = db.execute(text("select count(*) from trails where name = :n and province_code = :p"),
                           {"n": new, "p": province}).scalar()
        print(f"  database {host}: {len(rows)} row(s) named {old!r}; {clash} already named {new!r}")
        if len(rows) != 1 or clash:
            raise SystemExit("Expected exactly one row to rename and none with the new name; nothing written.")
        trail_id, trail_slug, _ = rows[0]
        print(f"  id {trail_id}, slug {trail_slug} (unchanged)")
        if apply:
            db.execute(text("update trails set name = :new where id = :id"), {"new": new, "id": trail_id})
            db.commit()
            print("  renamed")
        else:
            db.rollback()
    finally:
        db.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("old")
    parser.add_argument("new")
    parser.add_argument("province")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--db-only", action="store_true", help="rename only the database row (hosted)")
    parser.add_argument("--confirm-host")
    args = parser.parse_args()
    print(f"Rename {args.old!r} -> {args.new!r} ({args.province}){'' if args.apply else ' [dry run]'}")
    rename_db(args.old, args.new, args.province, args.apply, args.confirm_host)
    if not args.db_only:
        old_key, new_key = rename_files(args.old, args.new, args.province, args.apply)
        print(f"  route key {old_key} -> {new_key}")


if __name__ == "__main__":
    main()
