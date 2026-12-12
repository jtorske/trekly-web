# Trekly Guide audit (2026-12-12)

Every Guide path, run through the real engine against the committed catalogue
(180 trails, 59 winter). No AI calls: the chat runs against a mocked model that
stalls the way the real one did. Reproduce with:

    cd backend && python scripts/guide_audit.py      # about 5 s with parallel workers

Raw counts and up to six examples per failure: `docs/guide-audit-data.json`.
The harness is `backend/tests/guide/matrix.py`. It becomes the CI job in Part 4.

## Summary

| | Checks | Passed | Notes |
|---|---:|---:|---|
| Guided planner | 53,928 combinations | **80.7%** strict, **13.9%** useful | 62.6% return **no trails**; 78.5% return fewer than 3 |
| "Am I ready?" | 8,640 (6 users × 180 trails × 8 dates) | 97.6% | closures ignored; Ready vs planner mismatch |
| Trip plans | 1,440 (180 trails × 8 dates) | 97.2% | closures ignored |
| Goal plans | 1,080 (180 goals × 3 users × 2 targets) | 12.6% of plans clean (136) | missing data, off-season goals, unsafe infeasible plans |
| AI chat | 2,520 conversations + fallbacks | 82.8% | winter + location: no cards |

- **Strict pass**: no check failed. An empty result *with* an explanation counts as
  a pass here.
- **Useful**: 3 or more trails and no failure. This is the real target ("never a
  blank screen").
- **Fewer than 3 trails: 42,359 of 53,928 combinations (78.5%)**, of which 33,748 are
  empty. 5,014 empty and 665 short results come with **no explanation at all**.
- **What held up everywhere: 0 failures.**
  - No summer-only trail on a winter date, and no winter-only route in summer.
  - No dog-banned trail for a dog owner, and no unknown dog rule labelled
    dog-friendly.
  - No unknown avalanche rating counted as Simple, and no Challenging or Complex
    trail in winter.
  - Every winter pick links avalanche.ca.
  - Nothing over 130% of the hiker's max, and no "Not yet" trail suggested.
  - No duplicates, no unknown trails, no broken reason text, and no province pick
    returning trails from another province.

## Part 1: every path

**Guided planner** (`frontend/lib/guide.ts` → `POST /api/guide/recommend`), in order:

1. **Experience**, asked only when Trekly knows nothing (signed out, or no history
   and no level): just starting / a few seasons / seasoned.
2. **When**: this weekend / next weekend / pick a date. The date picker allows today
   up to a year ahead, and the API refuses past dates.
3. **Activity**, Dec-Mar only: winter hike / snowshoe / cross-country ski.
4. **Length**: a few hours (<3 h) / half day (2.5-5.5 h) / full day (5-11 h) /
   overnight (not in winter) / surprise me.
5. **Difficulty**: take it easy / like usual / push me.
6. **Where**:
   - signed out: use my location, then the provinces, then anywhere;
   - signed in: near home (your province), use my location, the provinces, anywhere.
7. **Dog**: no / yes. Yes comes first if Settings says you hike with a dog.
8. **Avalanche**, Dec-May and Nov: keep to Simple or no-avalanche-terrain trails /
   I can assess it.

Results show 3 trails with reasons, then "Show me more", "Start over" and "Change my
last answer".

**"Am I ready?"** (trail page card, `readiness.py`) gives Ready / Stretch / Not yet,
with reasons, build-up trails, and an avalanche link in snow season.

**Trip plans** (`trip.py`) cover sunrise and sunset, moving time, suggested and latest
start, turnaround, gear check, conditions and permits.

**Goal plans** (`progression.py`) give weekly steps up to a goal trail, with at most a
15% ramp, recovery weeks, and an easier goal if the target is out of reach.

**AI chat** (Groq, `chat.py`):

- The model calls the tools: `search_trails`, `get_trail`, `check_readiness`,
  `get_conditions`, `plan_big_day` and `get_my_profile_summary`.
- Code checks the reply: no trail the tools didn't return, never "safe", and
  avalanche.ca in winter.
- If the model stalls, code acts first (shipped earlier today, 3dbde30).
- On a provider error or the daily cap, the chat falls back to the guided planner.

**Matrix dimensions.**

- **Dates** (today is 2026-12-12):
  - today; Jan 16; Dec 30 (beyond the 16-day forecast);
  - Apr 17, Oct 16 and Nov 13 (shoulder months); Jul 17; Jun 19 (6+ months out);
  - a past date (Dec 1).
- **Users**: signed out ("just starting"), signed in with no hikes, beginner (3 easy
  hikes), intermediate (4 Kananaskis/Banff day hikes), expert (7 big days and
  overnights), personalization off.
- **Places**:
  - near me (location granted) for Calgary, Vancouver, Toronto, Halifax, St. John's
    and Whitehorse;
  - near me denied, which means their home province;
  - outside Canada: Seattle location, or denied with no home, which means
    "Anywhere".
- **Planner answers**: length, difficulty, dog, activity (winter) and avalanche (snow
  season), as above.

The past date is refused before any search: the picker blocks it and the API returns
422. So it isn't in the 53,928.

## Part 2: failures by cause

### 1. Blank results: 33,748 combinations (62.6%) have no trails

The first filter that empties the pool:

| Cause | Empty runs | What the hiker sees |
|---|---:|---|
| No official winter route nearby for that activity | 18,564 (xc ski 6,918, winter hike 6,216, snowshoe 5,430) | "No official … routes fit here." |
| Trip length | 6,168 | "Try a different trip length." |
| Near me found nothing and lost the reason (**bug**) | 5,014 | nothing at all |
| Over 130% of their biggest day | 1,907 | "Everything that fits is a big jump…" |
| "Easier" leaves nothing | 1,101 | "Try 'similar' instead of 'easier'." |
| Avalanche filter | 864 | "No trails here have an official Simple…" |
| Readiness blocker | 130 | "What fits is a big step for now…" |

Empty rate by answer:

- **By date**:
  - winter dates (today, Jan, Dec 30): 76% each;
  - Apr and Nov: 37%;
  - summer, Jun and Oct: 34%.
- **By length**: full day 99%, half day 72%, short 46%, surprise me 45%, overnight 18%.
- **By location**: Whitehorse 84%, Halifax 79%, St. John's 77%, Toronto 70%,
  Vancouver 47%, outside Canada 46%, Calgary 34%.
- **By activity**: xc ski 82%, winter hike 75%, snowshoe 70%, hike 36%.

**"Full day" can't work as built.** It asks for 5-11 h at the hiker's pace.

- Only 2 of the catalogue's 110 measured day hikes take 5 h or more at average pace.
- The 130% cap then removes them for every test hiker except the expert, who has 1
  candidate.
- So "Full day" returns nothing in summer as well as winter.

**Example**: today, signed out, Toronto, near me, short, easier, winter hike, avoid
avalanche terrain → no trails and no explanation.

### 2. Near me loses the explanation: 5,014 empty + 413 short runs (my bug from today)

- When nothing lies within 150 km, the first search step has an empty pool.
- The engine's reason ("No official snowshoe routes fit here…") is never computed.
  The widening steps don't add one either.
- Most of these are Toronto, outside Canada and the Atlantic cities in winter.
- Searching also stops at 600 km, so a Toronto snowshoe request ends empty even
  though trails exist further away.

### 3. Fewer than 3 trails, unexplained: 665 combinations

Of these, 413 are near me (same cause as above). The rest are province picks where
the pool held exactly 1-2 trails, but the engine's "that's everything" note only
fires when the whole pool is under 3.

**Example**: today, signed out, BC, short, similar, snowshoe → 2 trails and no note.

### 4. Missing data used as real

These are 4,615 planner combinations and 1,162 goal-plan steps.

- 33 trails have **no elevation gain** but are still recommended. Their reasons and
  times rest on distance alone, with nothing telling the hiker. Examples: Moose Lake
  Loop, Fullerton Loop, Skyline Trail, Cape Split, Franey Trail, Athabasca Falls,
  Pyramid Lake Trail and Canmore Nordic Centre Ski Trails.
- 6 ski or snowshoe networks have **no distance**: Elk Pass Snowshoe Trail, Canmore
  Nordic Centre, Chignecto, Gros Morne Visitor Centre, Cyprus Lake and Shallow Bay.
  - The planner already drops them ("measured" filter).
  - **Goal plans use them as training steps** (36 steps), which means a ramp step
    with no distance.
- 51 trails have no high point, which is fine since nothing shows it.
- No "0 km", "null", "undefined", NaN or empty pills appeared in any reason or note.

### 5. Seasonal road and area closures are ignored everywhere

The engine has no closure data. The audit's reference list comes from official
sources:

| Trail | Closure (official source) |
|---|---|
| Ptarmigan Cirque | Highwood Pass (Hwy 40) closed Dec 1-Jun 14 (Alberta Parks) |
| Sentinel Pass via Larch Valley, Consolation Lakes, Eiffel Lake | Moraine Lake Road: shuttle only Jun 1-Oct 12 2026, closed to vehicles otherwise (Parks Canada) |
| Iceline Trail | Yoho Valley Road closed mid-Oct to mid-Jun (Parks Canada) |
| Path of the Glacier and Cavell Meadows | Cavell Road closed for the 2026 season; Tonquin caribou closure Nov 1-May 15 (Parks Canada) |
| Tonquin Valley | Caribou closure Nov 1-May 15 (Astoria and Portal Creek) |
| Maligne Canyon | Closed for the 2026 season (wildfire recovery) |

Where the closures slip through:

- **Planner**: 192 combinations. Example: Apr 17, Calgary near me → Ptarmigan
  Cirque, while Highwood Pass is closed until Jun 14.
- **"Am I ready?"**: 78 checks. It answers Stretch for Sentinel Pass in April, when
  the road is closed.
- **Trip plans**: 40 checks. A plan for Sentinel Pass today has no closure note.
- **Goal plans**: 42 with a closed step, and 42 with a closed goal. A Feb 6 goal on
  Sentinel Pass is scheduled as-is.

Not modelled yet (no checked dates):

- the Lake O'Hara bus season;
- the Crypt Lake boat;
- Waterton's Akamina and Red Rock Parkways;
- Grouse Grind's winter closure.

These belong in the same closure file once confirmed.

### 6. "Am I ready?" vs the planner: 128 checks

For hikers with no history, "Am I ready?" judges a trail by its grade alone. The
planner also applies the 130% cap. So the card says **Ready** for trails the planner
won't suggest. Examples:

- Great Divide (Lake Louise) and Moraine Lake Road for a signed-out "just starting"
  hiker in winter;
- Johnston Canyon (11.1 km) against an 8 km stated max.

This doesn't break the readiness rules as written: no blocker is ignored and nothing
Not yet is labelled Ready. But the two answers disagree.

### 7. Goal plans

- **Infeasible plans are still scheduled: 326 plans.** The plan says "Trekly doesn't
  have enough trails … to build a safe ramp" but still puts the goal on the target
  date. Example: a beginner, Grouse Grind on Feb 6. The steps top out at 200 m of
  gain, then 776 m on goal day.
- **Off-season goals: 363 plans.** Goal day falls in winter on a trail with no winter
  route. Examples: Lake Agnes Tea House, Joffre Lakes and the West Coast Trail on
  Feb 6.
- **Missing data**: covered in section 4.
- **Closures**: covered in section 5.

### 8. AI chat: 434 of 2,520 conversations (17.2%) show no cards within 2 turns

The pass ran every scripted opener × 5 signed-in users × 7 places × winter/summer ×
location on/off, with a model that keeps asking "Which trail did you mean?".

- 415 of the 434 are **winter**, and 409 have **location on**. The near search stops
  at 600 km and the reason is lost (section 2).
  - 225 replies say "Nothing fits that yet. No official winter hike routes fit here."
  - 130 say "I couldn't put that together just now."
- The rest are "big day" requests with no stretch trail nearby in winter, and a
  "where?" question that a later turn never answers.
- No reply named an unknown trail, used an em dash, ran over 80 words or showed
  null/NaN. Provider errors fall back to the planner every time.
- The audit can't test the real model with free text: the guard only checks names,
  "safe" and avalanche.ca. `scripts/guide_chat_eval.py` covers the real model and
  needs a key.

### Not failures

- **Past dates** are refused (picker and API).
- **Beyond the forecast and 6+ months ahead** behave like any other date of that
  season. The Guide uses seasonal norms, not the live forecast.
- **Outside Canada** with location granted finds BC trails within 600 km of Seattle,
  and says so. Denied falls back to "Anywhere".

## Part 4 plan (approved 2026-12-12, done: see "After the fixes")

1. **Never blank: fixed relaxation order, always explained.**
   - First widen the distance from home: 150 → 300 → 600 km → all of Canada.
   - Then loosen length by one band (full → half → short; any length last).
   - Then loosen difficulty by one step (easier ↔ similar, push → similar).
   - The note names what changed, for example "No snowshoe trails within 150 km of
     Toronto on Dec 20, so these are within 600 km."
   - Safety stays fixed: season, dog bans, avalanche, closures and the 130% cap.
2. **Honest empty state.** When even that finds nothing, show 2-3 one-tap options:
   change date, change activity, see all winter trails. Never just "No results".
3. **Fix "Full day".** Make the bands relative to the hiker. Full day would mean
   their longest-typical day and up (capped by 130%) rather than a fixed 5-11 h, so
   it matches what the catalogue can offer.
4. **Closures**: a new `catalog_data/trail_closures.json` with the official windows
   and source URLs.
   - Closed trails are filtered out of the planner, chat and goal steps.
   - "Am I ready?" and trip plans show a closure note ("Highwood Pass is closed until
     Jun 14").
   - A dated closure (Cavell, Maligne 2026) expires on its own like the dog rules,
     with an admin tile when it lapses.
5. **Missing data**: in the planner and chat, trails with no gain get a "Climb not
   measured yet" label and drop below measured ones. Trails with no distance are
   never goal-plan steps.
6. **Goal plans**: infeasible plans no longer schedule the goal. They offer the
   easier goal and the earliest safe date. Off-season goal days move to the
   trail's season or are refused with a reason.
7. **Readiness for hikers with no history**: apply the same 130% cap as the
   planner, so the card says Stretch where the planner hides the trail.
8. **Regression tests and CI**:
   - Each failure above becomes a test.
   - `tests/guide/matrix.py` runs in CI as its own job: deterministic, no network,
     no AI, about 5 s.
   - The CI job fails on any safety failure, any unexplained result under 3, and if
     the useful rate drops below an agreed floor.
9. **Re-run the matrix and report the new rates**, then push and verify on trekly.ca
   with 3 real runs on a phone.

## After the fixes (2026-12-12)

Same matrix, same catalogue, re-run with `python backend/scripts/guide_audit.py`.

| | Before | After |
|---|---|---|
| Planner combos with any failure | 19.35% | **0** |
| Useful (3+ trails, no failure) | 13.86% | **93.46%** |
| Empty results | 33,748 (62.6%) | 1,008 (1.9%), all explained, each with 3 one-tap alternatives |
| Fewer than 3 trails | 42,359 | 3,528, all explained ("That's everything that fits, even after widening the search.") |
| Readiness failures | 206 of 8,640 | **0** |
| Trip plan failures | 40 of 1,440 | **0** |
| Goal plans with a failure | 87.4% | **0** |
| Chat: no cards within 2 turns | 434 of 2,520 | **0** (20 runs ask "where" once: no location and no home province, as specified) |
| Safety failures (season, dogs, avalanche, closures, 130% cap) | 0 (closures: 192) | **0** |

The 1,008 empty results are all cross-country skiing with a dog: every dog-friendly ski
trail is past the 130% cap for those hikers. That's a safety rule, so it stays. They get
the reason plus "Pick another date", "Without the dog" and "Try snowshoeing".

What changed:

- **One search for every path** (`tools.find_trails`, used by the planner, chat and big day).
  It relaxes in a fixed order and names each change in a note:
  1. distance: 150, 300, 600, 1,200, 2,500 km, then all of Canada (a picked province widens to "elsewhere in Canada");
  2. length, one band at a time (full day, then half day, then short, then any);
  3. difficulty, one step (easier or push, then like usual).
  It never relaxes season, dog bans, avalanche, closures, readiness blockers or the 130% cap.
  The near-me bug that dropped the engine's reason is gone: an empty result's reason comes from the widest search.
- **Honest empty state** with one-tap alternatives in the planner (chips) and chat (chips).
- **Full day is relative**: it starts at 75% of the hiker's biggest day at their pace (at least 2.5 h, at most 5 h).
- **Closures**: `catalog_data/trail_closures.json` (official source, checked date, expiry) via `app/trail_closures.py`.
  It filters the planner, chat and goal steps; readiness says Not yet with the reason; trip plans note it;
  shuttle-only access is noted. Expired entries say "Check access" and show on the admin overview.
- **Missing data**: trails with no measured climb say "Climb not measured yet" and rank after measured ones.
  Goal steps need distance and climb. A network with no single distance can't be a goal.
- **Goal plans**: a goal day that is too soon, closed, out of season or in serious avalanche terrain stays off
  the calendar, with the reason, the next open date or the earliest safe date, and an easier goal.
- **Readiness** for hikers with no history applies the 130% cap (Stretch), matching the planner.
- **Tests**: `backend/tests/guide/test_audit_fixes.py` (one per failure) and both exact chat conversations
  (`big_day_then_view`, `easy_near_me`) plus 16 variants in `tests/guide/chat_scripts.py`.
  **CI**: the `matrix` job in `.github/workflows/guide-evals.yml` runs `scripts/guide_audit.py --check`.
  It is deterministic, uses no AI, and takes about 1-2 minutes. It fails on any failure or a useful rate under 92%.
