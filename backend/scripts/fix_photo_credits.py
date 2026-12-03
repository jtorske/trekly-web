"""Replace photographer credits that aren't names (app/photo_credit.py).

Checks every approved trail photo (main and winter slots) and every
candidate in the review queue. For a Commons photo whose credited name is a
greeting, signature or notice, it re-reads the file's Artist, Credit and
uploader from Commons and credits the Flickr username or the uploader
instead. The licence and the link to the source page stay as they are.
Photos that aren't from Commons (your own uploads, stock sites) are only
reported.

Dry run by default. --apply writes; writing anywhere but a local database
also needs --confirm-host <hostname>. --backup <file> saves the old values
first (JSON).

    python scripts/fix_photo_credits.py
    python scripts/fix_photo_credits.py --apply --backup ../../trekly-photo-backups/credits.json
"""

import argparse
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path
from urllib.parse import unquote, urlsplit

sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.photo_credit import clean_credit, is_junk_credit  # noqa: E402
from app.models.trail import Trail  # noqa: E402
from app.models.trail_photo import PHOTO_MODELS, TrailPhotoCandidates  # noqa: E402

COMMONS_API = "https://commons.wikimedia.org/w/api.php"
# Wikimedia asks for a client name and a way to reach us; the site is that way.
CLIENT = "Trekly-credit-fix/1.0 (https://trekly-web.vercel.app)"
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


def commons_title(source_url: str | None) -> str | None:
    """'https://commons.wikimedia.org/wiki/File:A_b.jpg' -> 'File:A b.jpg'."""
    parts = urlsplit(source_url or "")
    if parts.hostname != "commons.wikimedia.org" or not parts.path.startswith("/wiki/File:"):
        return None
    return unquote(parts.path.removeprefix("/wiki/")).replace("_", " ")


def commons_authors(titles: list[str]) -> dict[str, dict]:
    """{title: {"artist": html, "credit": html, "uploader": name}} for Commons files."""
    out = {}
    for start in range(0, len(titles), 40):
        query = urllib.parse.urlencode({
            "action": "query", "format": "json", "formatversion": "2", "prop": "imageinfo",
            "iiprop": "user|extmetadata", "iiextmetadatafilter": "Artist|Credit",
            "titles": "|".join(titles[start:start + 40]),
        })
        request = urllib.request.Request(f"{COMMONS_API}?{query}", headers={"User-Agent": CLIENT})
        data = json.loads(urllib.request.urlopen(request, timeout=30).read())
        query_data = data.get("query") or {}
        renamed = {n["to"]: n["from"] for n in query_data.get("normalized", [])}
        for page in query_data.get("pages", []):
            info = (page.get("imageinfo") or [None])[0]
            if not info:
                continue
            meta = info.get("extmetadata") or {}
            value = {
                "artist": (meta.get("Artist") or {}).get("value"),
                "credit": (meta.get("Credit") or {}).get("value"),
                "uploader": info.get("user"),
            }
            out[page["title"]] = value
            if page["title"] in renamed:
                out[renamed[page["title"]]] = value
        time.sleep(0.5)
    return out


def plan(db):
    """[(kind, label, row or (row, index), old name, title)] for every junk credit."""
    found = []
    for season, model in PHOTO_MODELS.items():
        for row, name in db.query(model, Trail.name).join(Trail, Trail.id == model.trail_id):
            if is_junk_credit(row.photographer):
                found.append(("photo", f"{name} [{season} photo]", row, row.photographer, row.source_url))
    for row, name in db.query(TrailPhotoCandidates, Trail.name).join(Trail, Trail.id == TrailPhotoCandidates.trail_id):
        for index, c in enumerate(row.candidates or []):
            if is_junk_credit(c.get("photographer")):
                found.append(("candidate", f"{name} [{row.season} candidate {c.get('id')}]", (row, index),
                              c.get("photographer"), c.get("source_url")))
    return found


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--apply", action="store_true", help="write the new credits")
    parser.add_argument("--backup", help="save the old values here (JSON) before writing")
    parser.add_argument("--confirm-host", help="required to write to a non-local database: its hostname")
    args = parser.parse_args()

    from sqlalchemy.orm.attributes import flag_modified
    from app.database import SessionLocal, engine

    host = engine.url.host or "localhost"
    local = host in LOCAL_HOSTS
    print(f"Target database host: {host}" + ("" if local else " (NOT local)"))
    if args.apply and not local and args.confirm_host != host:
        sys.exit(f"Refusing to write to {host}: pass --confirm-host {host} to confirm.")
    if args.apply and not args.backup:
        sys.exit("Pass --backup <file> with --apply.")

    db = SessionLocal()
    try:
        found = plan(db)
        titles = sorted({t for *_, url in found if (t := commons_title(url))})
        authors = commons_authors(titles) if titles else {}
        changes, unfixed = [], []
        for kind, label, target, old, url in found:
            title = commons_title(url)
            a = authors.get(title) if title else None
            new = clean_credit(a["artist"], a["credit"], a["uploader"]) if a else None
            if new and not is_junk_credit(new.removesuffix(" on Flickr").removesuffix(" on Wikimedia Commons")):
                changes.append((kind, label, target, old, new))
                print(f"  {label}: {old!r} -> {new!r}")
            else:
                unfixed.append(label)
                print(f"  {label}: {old!r} -> no usable name found ({'not a Commons file' if not title else 'none on Commons'})")
        print(f"Junk credits: {len(found)}; fixable: {len(changes)}; left for you: {len(unfixed)}")
        if not args.apply:
            print("Dry run: nothing written.")
            return

        backup = [{"kind": kind, "label": label, "old": old, "new": new,
                   "trail_id": str((target[0] if kind == "candidate" else target).trail_id),
                   **({"season": target[0].season, "candidate_index": target[1]} if kind == "candidate" else {})}
                  for kind, label, target, old, new in changes]
        Path(args.backup).write_text(json.dumps(backup, indent=1, ensure_ascii=False), encoding="utf-8")
        print(f"Backup: {args.backup}")
        for kind, label, target, old, new in changes:
            if kind == "photo":
                target.photographer = new[:200]
            else:
                row, index = target
                candidates = list(row.candidates)
                candidates[index] = {**candidates[index], "photographer": new[:200]}
                row.candidates = candidates
                flag_modified(row, "candidates")
        db.commit()
        print(f"Updated {len(changes)} credits.")
    finally:
        db.close()


if __name__ == "__main__":
    main()
