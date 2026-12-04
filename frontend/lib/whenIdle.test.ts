import test from "node:test";
import assert from "node:assert/strict";
import { whenIdle } from "./whenIdle.ts";

/** A fake window/document: a page still loading, with idle callbacks we fire by hand. */
function fakePage(readyState: "loading" | "complete", withIdle = true) {
  const listeners = new Map<string, () => void>();
  const idle = new Map<number, () => void>();
  const frames: (() => void)[] = [];
  let next = 1;
  const win: Record<string, unknown> = {
    addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
    requestAnimationFrame: (fn: () => void) => frames.push(fn),
    cancelAnimationFrame: () => undefined,
  };
  if (withIdle) {
    win.requestIdleCallback = (fn: () => void) => {
      idle.set(next, fn);
      return next++;
    };
    win.cancelIdleCallback = (id: number) => idle.delete(id);
  }
  Object.assign(globalThis, { window: win, document: { readyState } });
  return {
    load: () => listeners.get("load")?.(),
    /** The next frame is drawn, then its setTimeout(0) runs. */
    paint: async () => {
      frames.splice(0).forEach((fn) => fn());
      await new Promise((r) => setTimeout(r, 5));
    },
    idle: () => [...idle.values()].forEach((fn) => fn()),
    pendingIdle: () => idle.size,
  };
}

test("waits for the load event, a painted frame, then idle", async () => {
  const page = fakePage("loading");
  let ran = 0;
  whenIdle(() => ran++);
  assert.equal(page.pendingIdle(), 0, "nothing scheduled before load");
  page.load();
  page.idle();
  assert.equal(ran, 0, "loaded, but the first frame isn't painted yet");
  await page.paint();
  assert.equal(page.pendingIdle(), 1);
  assert.equal(ran, 0, "painted, not idle yet");
  page.idle();
  assert.equal(ran, 1);
});

test("an already loaded page waits for a frame and idle", async () => {
  const page = fakePage("complete");
  let ran = 0;
  whenIdle(() => ran++);
  await page.paint();
  page.idle();
  assert.equal(ran, 1);
});

test("cancelling before idle means it never runs", async () => {
  const page = fakePage("loading");
  let ran = 0;
  const cancel = whenIdle(() => ran++);
  page.load();
  await page.paint();
  cancel();
  page.idle();
  assert.equal(ran, 0);
});

test("without requestIdleCallback it falls back to a short timer", async () => {
  const page = fakePage("complete", false);
  let ran = 0;
  whenIdle(() => ran++, 20);
  assert.equal(ran, 0);
  await page.paint();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(ran, 1);
  void page;
});
