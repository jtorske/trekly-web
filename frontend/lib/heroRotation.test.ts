import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHeroRotation, nextIndex, previousIndex } from "./heroRotation.ts";

// The landing hero rotates (HeroCarousel drives this controller). Guarding it
// here because 5f2b75d once replaced the slideshow with a single photo.

function setup(count: number, start = 0) {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const preloaded: number[] = [];
  const shown: number[] = [];
  let changes = 0;
  const rotation = createHeroRotation({
    count,
    start,
    onPreload: (i) => preloaded.push(i),
    onShow: (i) => shown.push(i),
    onChange: () => changes++,
  });
  return { rotation, preloaded, shown, changes: () => changes };
}

test.afterEach(() => mock.timers.reset());

// Node's mock timers start a timeout set inside a callback from the end of the
// whole tick, so step through time the way real timers would see it.
function advance(ms: number) {
  for (; ms > 0; ms -= 100) mock.timers.tick(Math.min(100, ms));
}

test("crossfades to the next photo every 7 seconds", () => {
  const { rotation, preloaded, shown } = setup(4, 2);
  rotation.play();
  advance(4999);
  assert.deepEqual(preloaded, [], "nothing loads ahead early");
  advance(1);
  assert.deepEqual(preloaded, [3], "the next photo loads 2 s before its turn");
  rotation.loaded(3);
  advance(1999);
  assert.deepEqual(shown, []);
  advance(1);
  assert.deepEqual(shown, [3]);
  assert.equal(rotation.current(), 3);
});

test("steps through the set in order, wrapping round", () => {
  const { rotation, preloaded, shown } = setup(4, 2);
  rotation.play();
  for (let turn = 0; turn < 6; turn++) {
    advance(5000);
    rotation.loaded(preloaded.at(-1)!);
    advance(2000);
  }
  assert.deepEqual(shown, [3, 0, 1, 2, 3, 0]);
  assert.equal(nextIndex(3, 4), 0);
  assert.equal(previousIndex(0, 4), 3);
});

test("preloads only one photo at a time", () => {
  const { rotation, preloaded } = setup(6);
  rotation.play();
  advance(60_000);
  assert.equal(preloaded.length, 1, "waits for the next photo instead of queueing more");
});

test("waits for a slow photo, then shows it as soon as it loads", () => {
  const { rotation, preloaded, shown } = setup(3);
  rotation.play();
  advance(9000);
  assert.deepEqual(shown, []);
  rotation.loaded(preloaded[0]);
  assert.deepEqual(shown, [preloaded[0]]);
});

test("pausing (hover, hidden tab) keeps the time spent, and resumes from there", () => {
  const { rotation, shown } = setup(3);
  rotation.play();
  advance(3000);
  rotation.pause();
  assert.equal(rotation.elapsed(), 3000);
  assert.equal(rotation.playing(), false);
  advance(30_000);
  assert.equal(rotation.elapsed(), 3000, "the clock stops while paused");
  assert.deepEqual(shown, []);
  rotation.play();
  advance(2000);
  rotation.loaded(1);
  advance(1999);
  assert.deepEqual(shown, []);
  advance(1);
  assert.deepEqual(shown, [1], "4 s after resuming: the remaining time");
  assert.equal(rotation.elapsed(), 0);
});

test("a photo that comes due while paused and loading waits for play", () => {
  const { rotation, shown } = setup(3);
  rotation.play();
  advance(7000);
  rotation.pause();
  rotation.loaded(1);
  assert.deepEqual(shown, []);
  rotation.play();
  assert.deepEqual(shown, [1]);
});

test("goTo jumps to a photo once it loads, even while paused, then counts a full turn", () => {
  const { rotation, preloaded, shown } = setup(5, 0);
  rotation.play();
  advance(1000);
  rotation.goTo(3);
  assert.deepEqual(preloaded, [3]);
  assert.deepEqual(shown, []);
  rotation.loaded(3);
  assert.deepEqual(shown, [3]);
  assert.equal(rotation.elapsed(), 0);
  advance(5000);
  assert.deepEqual(preloaded, [3, 4], "then on in order from there");

  rotation.pause();
  rotation.goTo(1);
  rotation.loaded(1);
  assert.deepEqual(shown, [3, 1], "a click still works while hovering");
  assert.equal(rotation.playing(), false);
});

test("goTo the photo on show cancels a jump still loading; bad indexes are ignored", () => {
  const { rotation, preloaded, shown } = setup(4, 0);
  rotation.play();
  rotation.goTo(2);
  rotation.goTo(0);
  rotation.loaded(2);
  assert.deepEqual(shown, []);
  rotation.goTo(-1);
  rotation.goTo(4);
  rotation.goTo(1.5);
  assert.deepEqual(preloaded, [2]);
  advance(7000);
  rotation.loaded(1);
  assert.deepEqual(shown, [1], "the countdown carried on");
});

test("a single photo never rotates", () => {
  const { rotation, preloaded, shown } = setup(1);
  rotation.play();
  rotation.goTo(0);
  advance(60_000);
  assert.deepEqual([preloaded, shown], [[], []]);
});
