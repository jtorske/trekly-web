import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { popupFacts } from "./mapPopup.ts";

const healy = {
  terrain: "easy" as const,
  distance_km: 11.2,
  route_type: "out_and_back" as const,
  winter_activities: ["xc_ski" as const],
  winter_route_ends: null,
};

test("a winter popup shows difficulty, distance and the winter activities", () => {
  assert.deepEqual(popupFacts(healy, { winter: true, units: "metric" }), {
    terrain: "easy",
    facts: ["11.2 km round trip", "XC ski"],
  });
});

test("in summer it leaves the winter activities out, and follows the units", () => {
  const facts = popupFacts(healy, { winter: false, units: "imperial" });
  assert.equal(facts.terrain, "easy");
  assert.equal(facts.facts.length, 1);
  assert.match(facts.facts[0], /mi/);
});

test("activities come in the cards' order", () => {
  const trail = { ...healy, winter_activities: ["xc_ski" as const, "winter_hike" as const, "snowshoe" as const] };
  assert.deepEqual(popupFacts(trail, { winter: true, units: "metric" }).facts.slice(1), ["Winter hike", "Snowshoe", "XC ski"]);
});

test("a shorter winter route doesn't show the summer distance", () => {
  const trail = { ...healy, winter_route_ends: "Ink Pots" };
  assert.deepEqual(popupFacts(trail, { winter: true, units: "metric" }).facts, ["Shorter winter route", "XC ski"]);
});

test("nothing unknown becomes a placeholder", () => {
  const bare = { terrain: undefined as never, distance_km: null, route_type: null, winter_activities: [], winter_route_ends: null };
  assert.deepEqual(popupFacts(bare, { winter: true, units: "metric" }), { terrain: null, facts: [] });
  assert.equal(popupFacts({ ...bare, terrain: "bogus" as never }, { winter: false, units: "metric" }).terrain, null);
});

// --- WCAG AA for every text in the popup, in both themes --------------------

const globals = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
const explore = readFileSync(new URL("../app/trail-list/page.module.css", import.meta.url), "utf8");
const summerBlock = globals.match(/:root\s*\{([^}]*)\}/)?.[1] ?? "";
const winterBlock = globals.match(/:root\[data-season="winter"\]\s*\{([^}]*)\}/)?.[1] ?? "";

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
/** color-mix(in srgb, a p%, b): with `transparent`, `a` at that alpha over what's under. */
const mix = (a: Rgb, p: number, b: Rgb): Rgb => a.map((v, i) => v * p + b[i] * (1 - p)) as Rgb;
function luminance([r, g, b]: Rgb): number {
  const lin = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function hexToken(block: string, name: string): Rgb | null {
  const value = block.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1];
  return value ? rgb(value) : null;
}

/** The theme's value: winter's own, else the summer one. */
function tokens(season: "summer" | "winter") {
  const get = (name: string): Rgb => {
    const value = (season === "winter" ? hexToken(winterBlock, name) : null) ?? hexToken(summerBlock, name);
    assert.ok(value, `${season} --${name} is a hex colour`);
    return value;
  };
  const rust = get("color-rust");
  const black: Rgb = [0, 0, 0];
  return {
    ink: get("color-dark-olive"),
    cream: get("color-cream"),
    surface: get("surface"),
    olive: get("color-olive"),
    tan: get("color-tan"),
    rust,
    // Summer derives it from the rust; winter sets its own.
    rustText: season === "winter" ? get("color-rust-text") : mix(rust, 0.7, black),
    amberText: get("tone-amber-text"),
    rustToneText: get("tone-rust-text"),
    summerCream: get("summer-cream"),
  };
}

const percent = (pattern: RegExp): number => {
  const found = explore.match(pattern);
  assert.ok(found, `found ${pattern}`);
  return Number(found[1]) / 100;
};

for (const season of ["summer", "winter"] as const) {
  test(`every popup text passes AA in ${season}`, () => {
    const t = tokens(season);
    // .mapPopup --popup-bg: the card surface.
    const bg = mix(t.surface, percent(/--popup-bg: color-mix\(in srgb, var\(--surface\) (\d+)%/), t.cream);
    const slateDeep = rgb(explore.match(/--slate-deep: (#[0-9a-fA-F]{6})/)![1]);
    const texts: Record<string, [Rgb, Rgb]> = {
      name: [t.ink, bg],
      fact: [mix(t.ink, 0.72, bg), bg],
      link: [t.rustText, bg],
      easy: [t.ink, mix(t.olive, percent(/\.easy \{\s*background: color-mix\(in srgb, var\(--color-olive\) (\d+)%/), bg)],
      moderate: [t.amberText, mix(t.tan, percent(/\.moderate \{\s*background: color-mix\(in srgb, var\(--color-tan\) (\d+)%/), bg)],
      difficult: [
        t.rustToneText,
        mix(t.rust, percent(/\.difficult \{\s*background: color-mix\(in srgb, var\(--color-rust\) (\d+)%/), bg),
      ],
      extreme: [t.summerCream, mix(slateDeep, percent(/\.extreme \{\s*background: color-mix\(in srgb, var\(--slate-deep\) (\d+)%/), bg)],
    };
    for (const [name, [fg, under]] of Object.entries(texts)) {
      const ratio = contrast(fg, under);
      assert.ok(ratio >= 4.5, `${season} ${name}: ${ratio.toFixed(2)}:1`);
    }
  });
}

test("the popup takes its colours from the theme, never MapLibre's white", () => {
  assert.match(explore, /\.mapPopup :global\(\.maplibregl-popup-content\) \{[^}]*background: var\(--popup-bg\)/);
  assert.match(explore, /\.extreme \{[^}]*color: var\(--summer-cream\)/);
  for (const side of ["top", "bottom", "left", "right"]) {
    assert.match(explore, new RegExp(`maplibregl-popup-anchor-${side}\\)[^{]*\\{\\s*border-[a-z]+-color: var\\(--popup-bg\\)`));
  }
});
