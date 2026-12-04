import test from "node:test";
import assert from "node:assert/strict";
import { hasNewCandidates, hasNoCandidates, isWinterSlot, moveActive, reviewShortcut, takenLabel } from "./photoReview.ts";

const one = [{}];
const loaded = "2026-11-09T18:00:00Z";

test("never-reviewed trails with candidates are to review", () => {
  assert.equal(hasNewCandidates({ current_photo: null, candidates: one, candidates_loaded_at: loaded, review: null }), true);
});

test("a No photo decision comes back only when newer candidates arrive", () => {
  const before = { decision: "rejected" as const, reviewed_at: "2026-10-28T10:00:00Z" };
  const after = { decision: "rejected" as const, reviewed_at: "2026-11-10T10:00:00Z" };
  assert.equal(hasNewCandidates({ current_photo: null, candidates: one, candidates_loaded_at: loaded, review: before }), true);
  assert.equal(hasNewCandidates({ current_photo: null, candidates: one, candidates_loaded_at: loaded, review: after }), false);
  // Older API responses without timestamps stay reviewed.
  assert.equal(hasNewCandidates({ current_photo: null, candidates: one, review: { decision: "rejected" } }), false);
});

test("trails with a photo or no candidates are not to review", () => {
  const approved = { decision: "approved" as const, reviewed_at: "2026-10-28T10:00:00Z" };
  assert.equal(hasNewCandidates({ current_photo: {}, candidates: one, candidates_loaded_at: loaded, review: approved }), false);
  assert.equal(hasNewCandidates({ current_photo: null, candidates: [], candidates_loaded_at: loaded, review: null }), false);
  assert.equal(hasNoCandidates({ current_photo: null, candidates: [], review: null }), true);
  assert.equal(hasNoCandidates({ current_photo: {}, candidates: [], review: null }), false);
});

test("a winter slot is judged by its own photo, not the main one", () => {
  // The trail's main photo is approved, but its winter slot is still empty.
  const winter = { season: "winter" as const, current_photo: null, candidates: one, candidates_loaded_at: loaded, review: null };
  assert.equal(isWinterSlot(winter), true);
  assert.equal(hasNewCandidates(winter), true);
  assert.equal(hasNewCandidates({ ...winter, current_photo: {} }), false);
  assert.equal(isWinterSlot({ ...winter, season: "summer" as const }), false);
  assert.equal(isWinterSlot({ current_photo: null, candidates: [], review: null }), false);
});

test("shortcut keys", () => {
  assert.deepEqual(reviewShortcut("1"), { kind: "pick", index: 0 });
  assert.deepEqual(reviewShortcut("5"), { kind: "pick", index: 4 });
  assert.equal(reviewShortcut("6"), null);
  assert.deepEqual(reviewShortcut("n"), { kind: "none" });
  assert.deepEqual(reviewShortcut("N"), { kind: "none" });
  assert.deepEqual(reviewShortcut("Enter"), { kind: "save" });
  assert.deepEqual(reviewShortcut("ArrowRight"), { kind: "move", by: 1 });
  assert.deepEqual(reviewShortcut("ArrowUp"), { kind: "move", by: -1 });
  assert.equal(reviewShortcut("a"), null);
});

test("moving the active trail crosses pages and stops at the ends", () => {
  assert.deepEqual(moveActive({ page: 0, index: 9 }, 1, 23, 10), { page: 1, index: 0 });
  assert.deepEqual(moveActive({ page: 1, index: 0 }, -1, 23, 10), { page: 0, index: 9 });
  assert.deepEqual(moveActive({ page: 0, index: 0 }, -1, 23, 10), { page: 0, index: 0 });
  assert.deepEqual(moveActive({ page: 2, index: 2 }, 1, 23, 10), { page: 2, index: 2 });
});

test("a winter candidate's camera date reads as month and year", () => {
  assert.equal(takenLabel("2019-02"), "Taken Feb 2019");
  assert.equal(takenLabel("2014"), "Taken 2014");
  assert.equal(takenLabel(null), "Date unknown");
  assert.equal(takenLabel("garbage"), "Date unknown");
});
