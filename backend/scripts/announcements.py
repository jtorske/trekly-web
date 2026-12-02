"""Write catalog_data/announcements.json into the announcements table in DATABASE_URL.

    python scripts/announcements.py check            # checks the file (no database)
    python scripts/announcements.py sync-db          # dry run: shows the changes, writes nothing
    python scripts/announcements.py sync-db --apply  # writes them

Adds new records and updates changed ones; never deletes. To withdraw an
announcement, set "active": false and sync.
"""

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.announcements import load_announcements, sync_announcements  # noqa: E402


def cmd_check(_args):
    for record in load_announcements():
        state = "active" if record["active"] else "inactive"
        print(f"{record['id']} ({state}, {record['published_at'].isoformat()}): {record['title']}")
        print(f"  {record['body']}")
        if record.get("link_url"):
            print(f"  [{record['link_label']}] -> {record['link_url']}")


def cmd_sync_db(args):
    from app.database import SessionLocal

    records = load_announcements()
    db = SessionLocal()
    try:
        changes = sync_announcements(db, records)
        for announcement_id, what in changes:
            print(f"  {announcement_id}: {what}")
        print(f"{len(changes)} announcements added or changed")
        if args.apply:
            db.commit()
        else:
            db.rollback()
            print("Dry run: rolled back, nothing written. Add --apply to write.")
    finally:
        db.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("check").set_defaults(func=cmd_check)
    sync = commands.add_parser("sync-db")
    sync.add_argument("--apply", action="store_true", help="commit (default is a dry run)")
    sync.set_defaults(func=cmd_sync_db)
    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
