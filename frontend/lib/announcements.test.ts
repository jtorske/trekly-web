import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  SEEN_STORAGE_KEY,
  WHATS_NEW_DOCK_ID,
  activeDock,
  cardAllowedOn,
  firstSentence,
  parseSeen,
  pickUnseen,
  readSeen,
  safeLink,
  seenThrough,
  writeSeen,
  type Announcement,
} from "./announcements.ts";

const item = (id: string, published_at: string): Announcement => ({
  id,
  title: `Title ${id}`,
  body: `Body ${id}`,
  link_url: null,
  link_label: null,
  published_at,
});

const winter = item("winter-2026", "2026-12-01T16:00:00Z");
const older = item("routes", "2026-11-20T16:00:00Z");

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, String(value)),
    removeItem: (key: string) => void data.delete(key),
    clear: () => data.clear(),
    key: () => null,
    get length() {
      return data.size;
    },
  };
}

const blocked = {
  getItem() {
    throw new Error("SecurityError");
  },
  setItem() {
    throw new Error("QuotaExceededError");
  },
} as unknown as Storage;

test("shown once: after it's recorded as seen, the same browser never picks it again", () => {
  const storage = memoryStorage();
  const list = [winter, older];
  const first = pickUnseen(list, readSeen(storage));
  assert.equal(first?.id, "winter-2026");
  assert.ok(writeSeen(storage, seenThrough(list, first!.id)));
  assert.equal(pickUnseen(list, readSeen(storage)), null);
  // Only the newest is ever offered: no queue of older ones afterwards.
  assert.deepEqual(readSeen(storage).sort(), ["routes", "winter-2026"]);
});

test("only the newest is offered, and a newer one shows after an older one was seen", () => {
  assert.equal(pickUnseen([older, winter], [])?.id, "winter-2026");
  assert.equal(pickUnseen([older], ["routes"]), null);
  assert.equal(pickUnseen([winter, older], ["routes"])?.id, "winter-2026");
});

test("dismissal persists: a new page load reads the same browser's record", () => {
  const storage = memoryStorage();
  writeSeen(storage, ["winter-2026"]);
  // A fresh read, as after a reload.
  assert.deepEqual(parseSeen(storage.getItem(SEEN_STORAGE_KEY)), ["winter-2026"]);
  assert.equal(pickUnseen([winter], readSeen(storage)), null);
  // Writing more keeps what was there.
  writeSeen(storage, ["next"]);
  assert.deepEqual(readSeen(storage).sort(), ["next", "winter-2026"]);
});

test("a disabled announcement never shows: the card only picks from what the API publishes", () => {
  // The API leaves inactive ones out (backend tests cover that); with nothing published there's no card.
  assert.equal(pickUnseen([], []), null);
  // And the card never builds its own list: it reads /api/announcements or /api/me/announcements/unseen only.
  const card = readFileSync(new URL("../components/WhatsNewCard.tsx", import.meta.url), "utf8");
  assert.match(card, /getAnnouncements|getUnseenAnnouncement/);
  assert.doesNotMatch(card, /\bactive\b/);
});

test("blocked or broken storage never throws", () => {
  assert.deepEqual(readSeen(blocked), []);
  assert.equal(writeSeen(blocked, ["x"]), false);
  assert.deepEqual(readSeen(undefined), []);
  assert.deepEqual(parseSeen("not json"), []);
  assert.deepEqual(parseSeen('{"a":1}'), []);
  assert.deepEqual(parseSeen('["a", 2, "b"]'), ["a", "b"]);
});

test("the card stays out of sign-in, set-up, shared trip plans and What's new itself", () => {
  for (const path of ["/login", "/signup", "/welcome", "/welcome/pack", "/auth/confirm", "/reset-password", "/forgot-password", "/share/trip/abc", "/whats-new"]) {
    assert.equal(cardAllowedOn(path), false, path);
  }
  for (const path of ["/", "/trail-list", "/trails/lake-agnes", "/activity", "/profile", "/sharing"]) {
    assert.equal(cardAllowedOn(path), true, path);
  }
});

test("Try it links stay on Trekly", () => {
  assert.equal(safeLink("/trail-list?season=winter"), "/trail-list?season=winter");
  assert.equal(safeLink("https://example.com"), null);
  assert.equal(safeLink("//example.com"), null);
  assert.equal(safeLink("javascript:alert(1)"), null);
  assert.equal(safeLink(null), null);
});

test("phones show the first sentence; the avalanche sentence stays for /whats-new", () => {
  const body =
    "Switch to winter mode to see 24 trails for winter hiking, snowshoeing and cross-country skiing. Avalanche terrain ratings are official classifications, not a judgment that a trail is safe: read the avalanche forecast before you go, and get avalanche training before you travel in avalanche terrain.";
  assert.equal(firstSentence(body), "Switch to winter mode to see 24 trails for winter hiking, snowshoeing and cross-country skiing.");
  assert.equal(firstSentence("Only one sentence."), "Only one sentence.");
  assert.equal(firstSentence("No full stop"), "No full stop");
  assert.equal(firstSentence("Version 2.5 is out. More soon."), "Version 2.5 is out.");
});

test("activeDock: a dock with data-dock-media is used only while the query matches", () => {
  const doc = (dock: { dataset: Record<string, string> } | null) => ({
    getElementById: (id: string) => (id === WHATS_NEW_DOCK_ID ? (dock as unknown as HTMLElement) : null),
  });
  const plain = { dataset: {} };
  const phones = { dataset: { dockMedia: "(max-width: 640px)" } };
  assert.equal(activeDock(doc(null), () => true), null);
  // Explore's dock has no media query: always used.
  assert.equal(activeDock(doc(plain), () => false), plain);
  // The landing page's: phones only.
  assert.equal(activeDock(doc(phones), (q) => q === "(max-width: 640px)"), phones);
  assert.equal(activeDock(doc(phones), () => false), null);
});
