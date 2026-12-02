"""Clear the photo review queue down to winter candidates for winter-listed trails.

Deletes every trail_photo_candidates row except the winter slot of a live
trail listed for winter use (winter_activities not empty): normal (summer)
candidates, and winter candidates of trails that aren't listed for winter.
Approved photos, uploads and review decisions are never touched; only the
candidate lists the review page offers.

Every deleted row is first written to --backup in the format
find_trail_photos.py writes (one file per photo slot, "-summer" / "-winter"
added to the name), so scripts/load_photo_candidates.py can put any of them
back.

Run from backend/ (DATABASE_URL picks the database; backend/.env is local):

    python scripts/prune_photo_candidates.py --backup pruned_candidates.json            # dry run
    python scripts/prune_photo_candidates.py --backup pruned_candidates.json --apply

Writing anywhere but a local database also needs --confirm-host <hostname>.
"""

import argparse
import json
import os
import sys
from dataclasses import dataclass, field
from pathlib import Path

sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.config import TRAIL_CATALOG_COUNTRIES, TRAIL_CATALOG_LIMIT
from app.models.trail import Trail
from app.models.trail_photo import PHOTO_MODELS, TrailPhotoCandidates, TrailPhotoReview

LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


def is_live(trail: Trail) -> bool:
    return (trail.retired_at is None and trail.country_code in TRAIL_CATALOG_COUNTRIES
            and trail.popularity_rank is not None and trail.popularity_rank <= TRAIL_CATALOG_LIMIT)


def keeps(trail: Trail, season: str) -> bool:
    """The review queue keeps only winter candidates of live, winter-listed trails."""
    return season == "winter" and is_live(trail) and bool(trail.winter_activities)


@dataclass
class PrunePlan:
    delete: list[TrailPhotoCandidates] = field(default_factory=list)
    keep: list[TrailPhotoCandidates] = field(default_factory=list)
    # Deleted rows nobody had decided on yet (no review, no photo in that slot).
    undecided: list[str] = field(default_factory=list)


def plan_prune(db) -> PrunePlan:
    plan = PrunePlan()
    trails = {t.id: t for t in db.query(Trail).all()}
    reviewed = {(r.trail_id, r.season) for r in db.query(TrailPhotoReview).all()}
    with_photo = {(row.trail_id, season) for season, model in PHOTO_MODELS.items()
                  for row in db.query(model.trail_id).all()}
    for row in db.query(TrailPhotoCandidates).all():
        trail = trails[row.trail_id]
        if keeps(trail, row.season):
            plan.keep.append(row)
            continue
        plan.delete.append(row)
        key = (row.trail_id, row.season)
        if row.candidates and key not in reviewed and key not in with_photo:
            plan.undecided.append(f"{trail.name} ({trail.province_code}) [{row.season}]")
    return plan


def backup_files(db, rows: list[TrailPhotoCandidates], path: Path) -> dict[str, Path]:
    """The deleted rows, one loader-ready file per slot; returns {season: file}."""
    trails = {t.id: t for t in db.query(Trail).all()}
    out = {}
    for season in sorted({row.season for row in rows}):
        entries = []
        for row in rows:
            if row.season != season:
                continue
            trail = trails[row.trail_id]
            entries.append({
                "rank": trail.popularity_rank, "name": trail.name, "province_code": trail.province_code,
                "destination": row.destination, "best_confidence": row.best_confidence,
                "default_choice": row.default_choice, "low_res": row.low_res,
                "searched_on": row.searched_on.isoformat() if row.searched_on else None,
                "loaded_at": row.loaded_at.isoformat() if row.loaded_at else None,
                "candidates": row.candidates,
            })
        entries.sort(key=lambda e: (e["rank"] is None, e["rank"] or 0, e["name"]))
        target = path.with_name(f"{path.stem}-{season}{path.suffix or '.json'}")
        target.write_text(json.dumps({"season": season, "pruned_backup": True, "trails": entries},
                                     indent=1, ensure_ascii=False), encoding="utf-8")
        out[season] = target
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--backup", required=True, help="where to write the deleted rows first (JSON)")
    parser.add_argument("--apply", action="store_true", help="delete; without it nothing is written")
    parser.add_argument("--confirm-host", help="required to write to a non-local database: its hostname")
    args = parser.parse_args()

    from app.database import SessionLocal, engine

    host = engine.url.host or ""
    local = host in LOCAL_HOSTS
    print(f"Target database host: {host} ({'local' if local else 'NOT local'})")
    if args.apply and not local and args.confirm_host != host:
        sys.exit(f"Refusing to write to {host}: pass --confirm-host {host} to confirm.")

    db = SessionLocal()
    try:
        plan = plan_prune(db)
        by_season = {}
        for row in plan.delete:
            by_season[row.season] = by_season.get(row.season, 0) + 1
        print(f"Candidate rows kept (winter slot, winter-listed trails): {len(plan.keep)}")
        print(f"Candidate rows to delete: {len(plan.delete)} "
              + ", ".join(f"{season} {n}" for season, n in sorted(by_season.items())))
        print(f"  of which never decided on (no review, no photo): {len(plan.undecided)}")
        for label in plan.undecided:
            print(f"    - {label}")
        if not args.apply:
            print("Dry run: nothing written (no backup either).")
            return
        files = backup_files(db, plan.delete, Path(args.backup))
        for season, target in files.items():
            print(f"Backup ({season}): {target}")
        for row in plan.delete:
            db.delete(row)
        db.commit()
        print(f"Deleted {len(plan.delete)} candidate rows. Photos and review decisions are unchanged.")
    finally:
        db.close()


if __name__ == "__main__":
    main()
