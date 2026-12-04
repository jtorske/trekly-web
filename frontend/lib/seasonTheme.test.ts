import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SEASON_COOKIE, readSeasonCookie, seasonCookie, themeFor } from "./seasonTheme.ts";

test("the theme is their saved choice, else the season, else summer", () => {
  assert.equal(themeFor("winter", "summer"), "winter");
  assert.equal(themeFor("summer", "winter"), "summer");
  assert.equal(themeFor(undefined, "winter"), "winter");
  assert.equal(themeFor("bogus", "winter"), "winter");
  assert.equal(themeFor(null, null), "summer");
});

test("the cookie keeps a choice for a long time and clears when following the season", () => {
  const set = seasonCookie("winter", true);
  assert.match(set, new RegExp(`^${SEASON_COOKIE}=winter;`));
  assert.match(set, /Max-Age=\d{7,}/);
  assert.match(set, /Path=\//);
  assert.match(set, /SameSite=Lax/);
  assert.match(set, /Secure/);
  assert.doesNotMatch(seasonCookie("summer", false), /Secure/);
  assert.match(seasonCookie(null, true), new RegExp(`^${SEASON_COOKIE}=; Max-Age=0`));
});

test("the saved choice is read back from a cookie string", () => {
  assert.equal(readSeasonCookie(`a=1; ${SEASON_COOKIE}=winter; b=2`), "winter");
  assert.equal(readSeasonCookie(`${SEASON_COOKIE}=summer`), "summer");
  assert.equal(readSeasonCookie(`x${SEASON_COOKIE}=winter`), null);
  assert.equal(readSeasonCookie(""), null);
  assert.equal(readSeasonCookie(undefined), null);
});

// --- WCAG AA for the winter palette, read from globals.css itself ----------

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
const winterBlock = css.match(/:root\[data-season="winter"\]\s*\{([^}]*)\}/)?.[1] ?? "";

function token(name: string): string {
  const value = winterBlock.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1];
  assert.ok(value, `winter --${name} is a hex colour`);
  return value;
}

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
/** `top` at `alpha` over `under`. */
const over = (top: Rgb, alpha: number, under: Rgb): Rgb => top.map((v, i) => v * alpha + under[i] * (1 - alpha)) as Rgb;
function luminance([r, g, b]: Rgb): number {
  const lin = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const WHITE: Rgb = [255, 255, 255];
const page = rgb(token("color-cream"));
const surface = rgb(token("surface"));
const raised = rgb(token("surface-raised"));
// The strongest contour line: white at --topo-ink's alpha, plus the index lines' extra weight.
const topoAlpha = Number(winterBlock.match(/--topo-ink:\s*rgb\(255 255 255 \/ ([\d.]+)\)/)?.[1]);
const contour = over(WHITE, topoAlpha * 1.5, page);
const backgrounds = { page, surface, raised, contour };

test("winter body text passes 4.5:1 on the page, cards, menus and contour lines", () => {
  const texts = {
    ink: rgb(token("color-dark-olive")),
    secondary: rgb(token("color-olive")),
    // --color-muted-text: ink at 72% (resolved over each background below).
    rustText: rgb(token("color-rust-text")),
    tan: rgb(token("color-tan")),
    amber: rgb(token("tone-amber-text")),
    rust: rgb(token("tone-rust-text")),
    red: rgb(token("tone-red-text")),
    green: rgb(token("tone-green-text")),
    blue: rgb(token("tone-blue-text")),
    error: rgb(token("tone-error-text")),
  };
  for (const [bgName, bg] of Object.entries(backgrounds)) {
    for (const [name, fg] of Object.entries(texts)) {
      const ratio = contrast(fg, bg);
      assert.ok(ratio >= 4.5, `${name} on ${bgName}: ${ratio.toFixed(2)}`);
    }
    const muted = over(texts.ink, 0.72, bg);
    assert.ok(contrast(muted, bg) >= 4.5, `muted text on ${bgName}`);
  }
});

test("winter status pills keep 4.5:1 on their tinted backgrounds", () => {
  // The pills tint a surface with their colour at up to ~35%.
  const tints: [string, string][] = [
    ["tone-amber-text", "color-tan"],
    ["tone-rust-text", "color-rust"],
    ["tone-green-text", "color-olive"],
  ];
  for (const [text, tint] of tints) {
    const bg = over(rgb(token(tint)), 0.35, surface);
    const ratio = contrast(rgb(token(text)), bg);
    assert.ok(ratio >= 4.5, `${text} on ${tint} tint: ${ratio.toFixed(2)}`);
  }
});

test("winter buttons: navy text on orange, and light fills with navy text", () => {
  const onAccent = rgb(token("on-accent"));
  assert.ok(contrast(onAccent, rgb(token("color-rust-fill"))) >= 4.5);
  assert.ok(contrast(onAccent, rgb(token("color-rust-fill-hover"))) >= 4.5);
  assert.ok(contrast(onAccent, rgb(token("color-rust"))) >= 4.5);
  // Dark-olive fills with cream text become ink fills with navy text.
  assert.ok(contrast(page, rgb(token("color-dark-olive"))) >= 4.5);
  assert.ok(contrast(page, rgb(token("color-olive"))) >= 4.5);
});

test("winter UI edges (focus rings, filled controls) pass 3:1 against the page", () => {
  assert.ok(contrast(rgb(token("color-rust")), page) >= 3, "orange focus ring");
  assert.ok(contrast(rgb(token("color-dark-olive")), surface) >= 3, "ink outline on a card");
  assert.ok(contrast(rgb(token("tone-error-border")), surface) >= 3, "invalid field border");
});
