import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  enteringPart,
  journalPageParam,
  jump,
  keyAction,
  keyIsForSomethingElse,
  pageIndicator,
  step,
  swipeDirection,
  turnKind,
  turnLabel,
} from "./bookNav.ts";
import { buildJournal, sectionIndex } from "./journal.ts";
import { sample } from "./milestones.fixtures.ts";

const names = ["Contents", "Banff National Park", "Jasper National Park", "Exploration"];
const name = (i: number) => names[i];

test("desktop turns a whole spread and stops at the covers", () => {
  assert.deepEqual(step({ section: 1, part: "all" }, 1, 4, false), { kind: "section", to: 2, atEnd: false });
  assert.deepEqual(step({ section: 1, part: "all" }, -1, 4, false), { kind: "section", to: 0, atEnd: false });
  assert.equal(step({ section: 3, part: "all" }, 1, 4, false), null);
  assert.equal(step({ section: 0, part: "all" }, -1, 4, false), null);
});

test("a phone turns through a split section's halves before leaving it", () => {
  assert.deepEqual(step({ section: 1, part: 0 }, 1, 4, true), { kind: "part", to: 1 });
  assert.deepEqual(step({ section: 1, part: 1 }, 1, 4, true), { kind: "section", to: 2, atEnd: false });
  assert.deepEqual(step({ section: 2, part: 1 }, -1, 4, true), { kind: "part", to: 0 });
  // Going back a page lands on the previous section's last page.
  assert.deepEqual(step({ section: 2, part: 0 }, -1, 4, true), { kind: "section", to: 1, atEnd: true });
  assert.deepEqual(step({ section: 2, part: "all" }, -1, 4, true), { kind: "section", to: 1, atEnd: true });
  assert.equal(step({ section: 3, part: 1 }, 1, 4, true), null);
  assert.deepEqual(step({ section: 3, part: 0 }, 1, 4, true), { kind: "part", to: 1 });
});

test("a section that doesn't fit opens on its first half, or its last when turning back", () => {
  assert.equal(enteringPart(true, false), "all");
  assert.equal(enteringPart(true, true), "all");
  assert.equal(enteringPart(false, false), 0);
  assert.equal(enteringPart(false, true), 1);
});

test("Home and End go to the first and last pages", () => {
  assert.deepEqual(jump({ section: 2, part: "all" }, -1, 4, false), { kind: "section", to: 0, atEnd: false });
  assert.deepEqual(jump({ section: 2, part: "all" }, 1, 4, false), { kind: "section", to: 3, atEnd: false });
  assert.equal(jump({ section: 0, part: "all" }, -1, 4, false), null);
  assert.deepEqual(jump({ section: 1, part: 0 }, 1, 4, true), { kind: "section", to: 3, atEnd: true });
  assert.deepEqual(jump({ section: 3, part: 0 }, 1, 4, true), { kind: "part", to: 1 });
  assert.deepEqual(jump({ section: 0, part: 1 }, -1, 4, true), { kind: "part", to: 0 });
  assert.equal(jump({ section: 0, part: 0 }, -1, 4, true), null);
});

test("keys: arrows turn, Home/End jump, everything else is ignored", () => {
  assert.equal(keyAction("ArrowRight"), "next");
  assert.equal(keyAction("ArrowLeft"), "prev");
  assert.equal(keyAction("Home"), "first");
  assert.equal(keyAction("End"), "last");
  assert.equal(keyAction("ArrowDown"), null);
  assert.equal(keyAction("Enter"), null);
});

test("keys typed into fields, dialogs or with modifiers don't turn the page", () => {
  const plain = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, defaultPrevented: false };
  const el = (tagName: string, inside = false) => ({ tagName, isContentEditable: false, closest: () => (inside ? {} : null) });
  assert.equal(keyIsForSomethingElse({ ...plain, target: el("BUTTON") }), false);
  assert.equal(keyIsForSomethingElse({ ...plain, target: el("BODY") }), false);
  assert.equal(keyIsForSomethingElse({ ...plain, target: el("INPUT") }), true);
  assert.equal(keyIsForSomethingElse({ ...plain, target: el("textarea") }), true);
  assert.equal(keyIsForSomethingElse({ ...plain, target: el("BUTTON", true) }), true);
  assert.equal(keyIsForSomethingElse({ ...plain, target: { tagName: "DIV", isContentEditable: true } }), true);
  assert.equal(keyIsForSomethingElse({ ...plain, altKey: true, target: el("BODY") }), true);
  assert.equal(keyIsForSomethingElse({ ...plain, metaKey: true, target: el("BODY") }), true);
  assert.equal(keyIsForSomethingElse({ ...plain, defaultPrevented: true, target: el("BODY") }), true);
});

test("swipes: left turns forward, right turns back, taps and scrolls don't", () => {
  assert.equal(swipeDirection(-80, 10), 1);
  assert.equal(swipeDirection(90, -12), -1);
  assert.equal(swipeDirection(-20, 0), 0);
  assert.equal(swipeDirection(-70, 80), 0);
});

test("the page count numbers pages like the desktop book", () => {
  assert.equal(pageIndicator({ section: 0, part: "all" }, 9, false), "Pages 1–2 of 18");
  assert.equal(pageIndicator({ section: 2, part: "all" }, 9, false), "Pages 5–6 of 18");
  assert.equal(pageIndicator({ section: 2, part: 0 }, 9, true), "Page 5 of 18");
  assert.equal(pageIndicator({ section: 2, part: 1 }, 9, true), "Page 6 of 18");
  assert.equal(pageIndicator({ section: 2, part: "all" }, 9, true), "Pages 5–6 of 18");
});

test("arrow labels name the page they turn to", () => {
  const here = { section: 2, part: "all" as const };
  assert.equal(turnLabel(step(here, 1, 4, false), 1, name, 2), "Next page: Exploration");
  assert.equal(turnLabel(step(here, -1, 4, false), -1, name, 2), "Previous page: Banff National Park");
  assert.equal(turnLabel(step({ section: 1, part: 0 }, 1, 4, true), 1, name, 1), "Next page: Banff National Park, continued");
  assert.equal(turnLabel(step({ section: 1, part: 1 }, -1, 4, true), -1, name, 1), "Previous page: Banff National Park");
  assert.equal(turnLabel(null, 1, name, 3), "No next page");
});

test("deep links: ?page= names a spread; older ?section= links still open it", () => {
  const journal = buildJournal([], [], sample());
  const milestone = journal.sections.find((s) => s.kind === "milestones" && !s.first);
  assert.ok(milestone?.slug);
  const index = sectionIndex(journal, journalPageParam(milestone.slug, null));
  assert.equal(journal.sections[index].slug, milestone.slug);
  assert.equal(sectionIndex(journal, journalPageParam(null, milestone.slug)), index);
  assert.equal(journalPageParam("a", "b"), "a");
  assert.equal(sectionIndex(journal, journalPageParam(null, null)), 0);
  assert.equal(sectionIndex(journal, journalPageParam("no-such-page", null)), 0);
});

test("reduced motion swaps the flip for a quick cross-fade", () => {
  assert.equal(turnKind(true), "fade");
  assert.equal(turnKind(false), "flip");
  const css = readFileSync(new URL("../app/journal/journal.module.css", import.meta.url), "utf8");
  const ms = (pattern: RegExp) => Number(css.match(pattern)?.[1]);
  assert.ok(ms(/\.pages\[data-fade\] \.sheet \{\s*animation: fade (\d+)ms/) <= 200, "the fade is quick");
  const flip = ms(/\.turnForward \{\s*animation: turnForward (\d+)ms/);
  assert.ok(flip >= 400 && flip <= 600, `the flip is about 500 ms (${flip})`);
});
