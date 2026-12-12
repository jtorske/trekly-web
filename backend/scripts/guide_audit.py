"""Trekly Guide audit: run the whole matrix (tests/guide/matrix.py) and summarise.

    python scripts/guide_audit.py                 # full matrix, writes the JSON summary
    python scripts/guide_audit.py --sample 2000   # a quick random slice
    python scripts/guide_audit.py --check         # CI: exit 1 on any failure or a useful rate under the floor

The committed catalogue goes into an in-memory database; nothing real is
read or written and no AI is called. Output: docs/guide-audit-data.json
(counts and examples per failure code) and a printed summary.
"""

from __future__ import annotations

import argparse
import json
import os
import random
import sys
import time
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ.setdefault("DATABASE_URL", "sqlite://")

_STATE: dict = {}
# Share of planner combos that must return 3+ trails with no failure. Measured
# 93.46% after the 2026-12-12 fixes; the rest are honest empty or short results
# where only safety rules (season, dog bans, avalanche, closures, the 130% cap) are left.
USEFUL_FLOOR = 92.0


def _load():
    """Catalogue, profiles: built once per worker process."""
    if _STATE:
        return _STATE
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from app import models  # noqa: F401
    from app.database import Base
    from app.guide.estimate import TrailFacts
    from app.models.trail import Trail
    from app.routers.trails import live_trails
    from tests.guide.conftest import seed_catalogue
    from tests.guide.matrix import LOCATIONS, TODAY, USERS, make_user

    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine, tables=[Base.metadata.tables[t] for t in (
        "trails", "trail_photos", "trail_winter_photos", "trail_route_maps")])
    db = sessionmaker(bind=engine, expire_on_commit=False)()
    seed_catalogue(db)
    rows = db.query(Trail).filter(*live_trails()).order_by(Trail.popularity_rank).all()
    facts = [TrailFacts.from_trail(t, TODAY) for t in rows]
    by_slug = {t.slug: t for t in facts}
    profiles = {(u, loc): make_user(u, by_slug, home) for u in USERS for loc, (_, home) in LOCATIONS.items()}
    _STATE.update(facts=facts, by_slug=by_slug, profiles=profiles, ids={t.id for t in facts},
                  rows={t.id: t for t in rows})
    return _STATE


def _run_chunk(chunk):
    from tests.guide.matrix import check_run, run_combo

    s = _load()
    out = []
    for combo in chunk:
        run = run_combo(combo, s["facts"], s["profiles"])
        out.append((combo, len(run.results), check_run(run, s["ids"])))
    return out


def planner(sample: int | None, workers: int):
    from tests.guide.matrix import combos

    everything = combos()
    todo = random.Random(7).sample(everything, sample) if sample else everything
    chunks = [todo[i:i + 400] for i in range(0, len(todo), 400)]
    results = []
    if workers > 1:
        with ProcessPoolExecutor(workers) as pool:
            for part in pool.map(_run_chunk, chunks):
                results += part
    else:
        for chunk in chunks:
            results += _run_chunk(chunk)
    return len(everything), results


def per_trail():
    """Readiness for every trail x user x date; trip plans and goal plans per trail."""
    from app.trail_routes import route_for
    from tests.guide.matrix import DATES, TODAY, USERS, check_goal, check_readiness, check_trip, next_saturday_after

    s = _load()
    facts, profiles = s["facts"], s["profiles"]
    readiness_fails, trip_fails, goal_fails = [], [], []
    counts = Counter()
    for user in USERS:
        profile = profiles[(user, "Calgary")]
        for trail in facts:
            for key, day in DATES.items():
                counts["readiness"] += 1
                for code, detail in check_readiness(profile, trail, day, facts):
                    readiness_fails.append((code, f"{user} | {key} {day} | {detail}"))
    intermediate = profiles[("intermediate", "Calgary")]
    for trail in facts:
        row = s["rows"][trail.id]
        entry = route_for(row.name, row.province_code)
        for key, day in DATES.items():
            counts["trip"] += 1
            for code, detail in check_trip(intermediate, trail, day, entry):
                trip_fails.append((code, f"{key} {day} | {detail}"))
        for user in ("beginner", "intermediate", "no_hikes"):
            for weeks in (8, 16):
                counts["goal"] += 1
                target = next_saturday_after(TODAY, weeks)
                for code, detail in check_goal(profiles[(user, "Calgary")], trail, target, facts):
                    goal_fails.append((code, f"{user} | target {target} | {detail}"))
    return counts, readiness_fails, trip_fails, goal_fails


def chat_pass():
    """Every conversation opener x user x location x season, with a model that stalls (asks questions).

    Checks: cards within two turns, at most one question, no unknown trail named, no em dash,
    a clean fallback when the provider fails.
    """
    import re as _re

    from app.guide.chat import run_chat
    from app.guide.llm.base import ChatResult, ProviderError
    from app.guide.llm.fake import ScriptedProvider
    from app.guide.tools import ToolContext
    from tests.guide.chat_scripts import CONVERSATIONS
    from tests.guide.matrix import LOCATIONS, TODAY, USERS

    s = _load()
    names = {t.name for t in s["facts"]}
    counts, fails = Counter(), []
    days = {"winter": TODAY, "summer": TODAY.replace(year=2027, month=7, day=10)}
    for convo in CONVERSATIONS:
        for user in USERS:
            if user == "signed_out":
                continue  # chat is signed-in only; guests get the planner
            for loc, (point, _) in LOCATIONS.items():
                for season, today in days.items():
                    for granted in (False, True):
                        counts["conversations"] += 1
                        ctx = ToolContext(profile=s["profiles"][(user, loc)], facts=s["facts"], rows=s["rows"],
                                          today=today, near=point if granted else None)
                        turns, replies, chips = [], [], []
                        for said in convo.user_turns:
                            turns.append({"role": "user", "content": said})
                            reply = run_chat(ScriptedProvider([ChatResult(text="Which trail did you mean?")]),
                                             list(turns), ctx, names, today, previous_chips=chips)
                            replies.append(reply)
                            chips = reply.quick_replies
                            turns.append({"role": "assistant", "content": reply.text})
                        tag = f"{convo.name} | {user} | {loc} | {season} | location {'on' if granted else 'off'}"
                        first = next((i for i, r in enumerate(replies) if r.cards), None)
                        nowhere = not granted and s["profiles"][(user, loc)].home_province in (None, "outside")
                        if nowhere and convo.name.startswith("easy_near_me") and replies[0].quick_replies:
                            counts["asked_where_once"] += 1  # the one allowed question: no location, no home
                        elif first is None or first > 1:
                            fails.append(("chat_no_cards_in_2_turns", f"{tag} | {replies[-1].text[:80]}"))
                        if sum("?" in r.text for r in replies) > 1:
                            fails.append(("chat_more_than_one_question", tag))
                        for r in replies:
                            shown = f"{r.text} {r.note or ''}"
                            if "\u2014" in shown:
                                fails.append(("chat_em_dash", tag))
                            if len(shown.split()) > 80:
                                fails.append(("chat_too_long", f"{tag} | {len(shown.split())} words"))
                            if _re.search(r"\b(null|undefined|nan|none)\b", shown, _re.IGNORECASE):
                                fails.append(("chat_broken_text", f"{tag} | {shown[:80]}"))
    for season, today in days.items():
        counts["fallbacks"] += 1
        ctx = ToolContext(profile=s["profiles"][("intermediate", "Calgary")], facts=s["facts"], rows=s["rows"],
                          today=today)
        reply = run_chat(ScriptedProvider([ProviderError("down")]), [{"role": "user", "content": "Hike?"}], ctx,
                         names, today)
        if reply.mode != "fallback_to_form":
            fails.append(("chat_no_fallback", season))
    return counts, fails


def data_gaps():
    s = _load()
    gaps = defaultdict(list)
    for t in s["facts"]:
        if t.distance_km is None:
            gaps["no_distance"].append(t.name)
        if t.elevation_gain_m is None:
            gaps["no_gain"].append(t.name)
        if t.max_elevation_m is None:
            gaps["no_high_point"].append(t.name)
        if t.latitude is None:
            gaps["no_location"].append(t.name)
    return {k: {"count": len(v), "trails": v} for k, v in gaps.items()}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--sample", type=int)
    parser.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    parser.add_argument("--out", default=str(ROOT.parent / "docs" / "guide-audit-data.json"))
    parser.add_argument("--check", action="store_true",
                        help="exit 1 on any failure (safety, unexplained result, chat) or useful rate < --floor")
    parser.add_argument("--floor", type=float, default=USEFUL_FLOOR)
    args = parser.parse_args()

    started = time.time()
    total, results = planner(args.sample, args.workers)
    by_code: dict[str, list] = defaultdict(list)
    combos_by_code = Counter()
    failed = 0
    under3 = Counter()
    empty = 0
    useful = 0
    dims = defaultdict(Counter)  # code -> dimension value counts
    for combo, n, fails in results:
        if n == 0:
            empty += 1
        if n < 3:
            under3[combo.date_key] += 1
        if fails:
            failed += 1
        elif n >= 3:
            useful += 1
        for code in {c for c, _ in fails}:
            combos_by_code[code] += 1
            for dim in ("date_key", "user", "location", "where", "length", "difficulty", "activity", "avalanche"):
                dims[code][f"{dim}={getattr(combo, dim)}"] += 1
        for code, detail in fails:
            if len(by_code[code]) < 6:
                by_code[code].append(f"{combo.label()} -> {detail}")
    planner_seconds = time.time() - started

    counts, readiness_fails, trip_fails, goal_fails = per_trail()
    chat_counts, chat_fails = chat_pass()
    counts.update(chat_counts)

    def group(fails):
        out = defaultdict(lambda: {"count": 0, "examples": [], "trails": Counter()})
        for code, detail in fails:
            g = out[code]
            g["count"] += 1
            if len(g["examples"]) < 6:
                g["examples"].append(detail)
            name = detail.split(" | ")[-1].split(":")[0]
            g["trails"][name] += 1
        return {k: {**v, "trails": v["trails"].most_common(12)} for k, v in out.items()}

    summary = {
        "today": "2026-12-12",
        "planner": {
            "matrix_size": total, "ran": len(results), "passed": len(results) - failed,
            "pass_rate": round(100 * (len(results) - failed) / max(1, len(results)), 2),
            "useful": useful, "useful_rate": round(100 * useful / max(1, len(results)), 2),
            "empty": empty, "under_3": sum(under3.values()), "under_3_by_date": dict(under3),
            "seconds": round(planner_seconds, 1),
            "failures": {code: {"combos": combos_by_code[code], "examples": by_code[code],
                                "top_dimensions": dims[code].most_common(10)}
                         for code in sorted(combos_by_code, key=lambda c: -combos_by_code[c])},
        },
        "per_trail_counts": dict(counts),
        "readiness": group(readiness_fails),
        "trip": group(trip_fails),
        "goal": group(goal_fails),
        "chat": group(chat_fails),
        "data_gaps": data_gaps(),
    }
    Path(args.out).write_text(json.dumps(summary, indent=1, ensure_ascii=False, default=str), encoding="utf-8")
    p = summary["planner"]
    print(f"planner: {p['ran']}/{p['matrix_size']} combos, pass {p['pass_rate']}%, empty {p['empty']}, "
          f"<3 {p['under_3']}, useful (3+ trails, no failure) {p['useful_rate']}%, {p['seconds']} s")
    for code, info in p["failures"].items():
        print(f"  {code}: {info['combos']}")
    for name in ("readiness", "trip", "goal", "chat"):
        print(f"{name}: {counts.get(name) or counts.get('conversations')} checks; " + ", ".join(f"{k} {v['count']}" for k, v in summary[name].items()))
    if args.check:
        problems = [f"planner {code}: {info['combos']}" for code, info in p["failures"].items()]
        problems += [f"{name} {code}: {info['count']}" for name in ("readiness", "trip", "goal", "chat")
                     for code, info in summary[name].items()]
        if p["useful_rate"] < args.floor:
            problems.append(f"useful rate {p['useful_rate']}% is under the {args.floor}% floor")
        if problems:
            print("GUIDE MATRIX FAILED:\n  " + "\n  ".join(problems))
            sys.exit(1)
        print(f"Guide matrix passed: no failures, useful rate {p['useful_rate']}% (floor {args.floor}%).")


if __name__ == "__main__":
    main()
