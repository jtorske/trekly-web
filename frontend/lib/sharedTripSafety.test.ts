/**
 * "Share trip plan" pages: the link holds a secret token and the page shows
 * text the owner typed ("who's going"). Checked from the source:
 * - nothing on the plan or shared pages injects raw HTML, so "who's going"
 *   is always rendered as escaped text by React;
 * - the shared page and the plans pages are noindex (metadata, the
 *   X-Robots-Tag header and robots.txt) and send no Referer, so the token
 *   never leaks to the official sites the page links to;
 * - the token is only ever put into a URL encoded, and outbound links open
 *   with rel="noopener noreferrer".
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { shareUrl } from "./guidePlans.ts";

const ROOT = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

function* sources(dir: string): Generator<string> {
  for (const name of readdirSync(join(ROOT, dir))) {
    const path = join(dir, name);
    if (statSync(join(ROOT, path)).isDirectory()) yield* sources(path);
    else if (/\.tsx?$/.test(name)) yield path;
  }
}

const PAGES = [...sources("app/share"), ...sources("app/guide/plans"), "components/guide/PlanActions.tsx"];

test("plan and shared trip pages never inject raw HTML", () => {
  for (const path of PAGES) {
    const text = read(path);
    assert.doesNotMatch(text, /dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|document\.write/, path);
  }
});

test("who's going is rendered as a plain text child", () => {
  const client = read("app/share/trip/[token]/SharedTripClient.tsx");
  assert.match(client, /\{trip\.party\}/);
});

test("the shared trip page and the plans pages are noindex and referrer-free", () => {
  for (const path of ["app/share/trip/[token]/layout.tsx", "app/guide/plans/layout.tsx"]) {
    assert.match(read(path), /robots:\s*\{\s*index:\s*false,\s*follow:\s*false\s*\}/, path);
  }
  assert.match(read("app/share/trip/[token]/layout.tsx"), /referrer:\s*"no-referrer"/);
  const config = read("next.config.ts");
  assert.match(config, /"\/share\/:path\*",\s*"\/guide\/plans\/:path\*"/);
  assert.match(config, /key: "Referrer-Policy", value: "no-referrer"/);
  const robots = read("app/robots.ts");
  assert.match(robots, /"\/share\/"/);
  assert.match(robots, /"\/guide\/plans"/);
});

test("outbound links from shared pages don't pass the token on", () => {
  for (const path of sources("app/share")) {
    for (const anchor of read(path).match(/<a\b[^>]*target="_blank"[^>]*>/gs) ?? []) {
      assert.match(anchor, /rel="noopener noreferrer"/, `${path}: ${anchor}`);
    }
  }
});

test("share URLs encode the token and can't be bent into another path", () => {
  assert.equal(shareUrl("https://trekly.example/", "abc_DEF-123"), "https://trekly.example/share/trip/abc_DEF-123");
  assert.equal(shareUrl("https://trekly.example", "../../admin?x=1"), "https://trekly.example/share/trip/..%2F..%2Fadmin%3Fx%3D1");
});
