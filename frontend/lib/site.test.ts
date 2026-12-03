import test from "node:test";
import assert from "node:assert/strict";
import { absoluteUrl, isIndexable, shareOrigin, SITE_URL, trailHref } from "./site.ts";

test("trail links use the slug", () => {
  assert.equal(trailHref({ id: "1", slug: "lake-agnes-tea-house" }), "/trails/lake-agnes-tea-house");
  assert.equal(trailHref({ id: "1", slug: "skyline-trail" }, "start=2026-07-01"), "/trails/skyline-trail?start=2026-07-01");
  // Without a slug, the id form (the server 301s it to the slug).
  assert.equal(trailHref({ id: "a/b" }), "/trails?id=a%2Fb");
  assert.equal(trailHref({ id: "a" }, "save=a"), "/trails?id=a&save=a");
});

test("only Vercel production is indexable", () => {
  assert.equal(isIndexable({ VERCEL_ENV: "production" }), true);
  assert.equal(isIndexable({ VERCEL_ENV: "preview" }), false);
  assert.equal(isIndexable({}), false);
});

test("the public site is trekly.ca", () => {
  assert.equal(SITE_URL, "https://trekly.ca");
  assert.equal(absoluteUrl("/trails/lake-agnes"), "https://trekly.ca/trails/lake-agnes");
  assert.equal(absoluteUrl("sitemap.xml"), "https://trekly.ca/sitemap.xml");
});

test("share links use trekly.ca in production, the current origin elsewhere", () => {
  assert.equal(shareOrigin("https://trekly-web.vercel.app", "production"), "https://trekly.ca");
  assert.equal(shareOrigin("https://trekly-abc-team.vercel.app/", "preview"), "https://trekly-abc-team.vercel.app");
  assert.equal(shareOrigin("http://localhost:3000", ""), "http://localhost:3000");
});
