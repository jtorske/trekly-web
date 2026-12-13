import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import {
  checkReadability,
  contrastRatio,
  heroTextChecks,
  MAX_BUSYNESS,
  PREVIEWS,
  readabilityWarnings,
  relativeLuminance,
  SCRIM,
  EASE,
  visibleRect,
} from "./heroContrast.ts";
import { LANDING_PHOTOS, WINTER_LANDING_PHOTOS } from "./landingPhotos.ts";

function solid(width: number, height: number, rgb: [number, number, number]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set([...rgb, 255], i);
  return data;
}

/** Left half `left`, right half `right`. */
function split(width: number, height: number, left: [number, number, number], right: [number, number, number]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set([...(x < width / 2 ? left : right), 255], (y * width + x) * 4);
  return data;
}

const SIZE = { width: 640, height: 400 };
const [DESKTOP, PHONE] = PREVIEWS;
// Line endings depend on the checkout (Windows: CRLF).
const CSS = readFileSync(new URL("../app/landing/page.module.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");

function cssVar(name: string, scope = CSS): number {
  const match = scope.match(new RegExp(`--${name}:\\s*([\\d.]+)`));
  assert.ok(match, `--${name} in page.module.css`);
  return Number(match[1]);
}

test("luminance and contrast follow WCAG", () => {
  assert.equal(relativeLuminance(255, 255, 255), 1);
  assert.equal(relativeLuminance(0, 0, 0), 0);
  assert.equal(Math.round(contrastRatio(1, 0) * 10) / 10, 21);
});

function cssLength(name: string, scope = CSS): number {
  const match = scope.match(new RegExp(`--${name}:\\s*([\\d.]+)rem`));
  assert.ok(match, `--${name} in page.module.css`);
  return Number(match[1]);
}

const PHONE_CSS = CSS.slice(CSS.indexOf("@media (max-width: 899px) {"));
const NAVBAR_CSS = readFileSync(new URL("../components/Navbar.module.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");

function cssPercent(name: string, scope = CSS): number {
  const match = scope.match(new RegExp(`--${name}:\\s*([\\d.]+)%`));
  assert.ok(match, `--${name} in page.module.css`);
  return Number(match[1]) / 100;
}

test("the shade's numbers are the landing page's", () => {
  assert.equal(cssVar("scrim-side"), SCRIM.side);
  assert.equal(cssPercent("scrim-side-solid"), SCRIM.sideSolid);
  assert.equal(cssPercent("scrim-side-end"), SCRIM.sideEnd);
  assert.equal(cssVar("scrim-top"), 0, "no top shade on desktop");
  assert.equal(cssVar("scrim-foot"), SCRIM.foot);
  assert.equal(cssLength("scrim-foot-solid"), SCRIM.footSolid);
  assert.equal(cssLength("scrim-foot-end"), SCRIM.footEnd);
  assert.equal(cssVar("card-tint"), SCRIM.card);
  assert.equal(cssVar("scrim-side", PHONE_CSS), 0, "no side shade on phones");
  assert.equal(cssVar("scrim-top", PHONE_CSS), SCRIM.phoneTop);
  assert.equal(cssPercent("scrim-top-solid", PHONE_CSS), SCRIM.phoneTopSolid);
  assert.equal(cssPercent("scrim-top-end", PHONE_CSS), SCRIM.phoneTopEnd);
  assert.equal(cssVar("scrim-foot", PHONE_CSS), SCRIM.phoneFoot);
  assert.equal(cssLength("scrim-foot-solid", PHONE_CSS), SCRIM.phoneFootSolid);
  assert.equal(cssLength("scrim-foot-end", PHONE_CSS), SCRIM.phoneFootEnd);
  // The navbar's links on / sit on the card's frosted tint.
  assert.ok(NAVBAR_CSS.includes(`background: rgb(12 16 10 / ${SCRIM.card});`), "navbar tint");
  // No oval and no grey wash: only the three edge fades.
  assert.ok(!CSS.includes("radial-gradient"), "no radial shade");
  // The CSS fades on the same eased stops as the model.
  for (const [, k] of EASE.slice(1, -1)) {
    for (const layer of ["side", "top", "foot"]) {
      assert.ok(CSS.includes(`calc(var(--scrim-${layer}) * ${k})`), `${layer} stop ${k}`);
    }
  }
});

test("the search placeholder and icon pass AA on the white bar", () => {
  const hex = CSS.match(/--search-placeholder:\s*#([0-9a-f]{6})/i)![1];
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const ratio = contrastRatio(relativeLuminance(r, g, b), 1);
  assert.ok(ratio >= 4.5, `placeholder ${ratio.toFixed(2)}:1`);
});

test("the shade is dark behind the text and leaves most of the photo untouched", () => {
  const { scrim: desktop } = DESKTOP;
  assert.ok(Math.abs(desktop(0.1, 0.4) - SCRIM.side) < 1e-6, "full behind the headline column");
  assert.ok(Math.abs(desktop(0.1, 1) - (1 - (1 - SCRIM.side) * (1 - SCRIM.foot))) < 1e-6, "side and foot stack");
  assert.ok(Math.abs(desktop(0.95, 1) - SCRIM.foot) < 1e-6, "foot alone on the right");
  assert.equal(desktop(0.8, 0.4), 0, "the right of the photo, mid-height: nothing");
  assert.equal(desktop(0.8, 0.05), 0, "no top fade");
  // The right of the photo above the foot strip has no shade at all, and
  // past the headline column the shade is light.
  let clear = 0;
  let light = 0;
  for (let i = 0; i < 100; i++)
    for (let j = 0; j < 100; j++) {
      const alpha = desktop((i + 0.5) / 100, (j + 0.5) / 100);
      if (alpha === 0) clear++;
      if (alpha < 0.15) light++;
    }
  assert.ok(clear > 3600, `${clear / 100}% untouched`);
  assert.ok(light > 4300, `${light / 100}% under 0.15`);

  const { scrim: phone } = PHONE;
  assert.ok(Math.abs(phone(0.5, 0.2) - SCRIM.phoneTop) < 1e-6, "full behind the centred headline");
  assert.equal(phone(0.5, 0.65), 0, "open photo between the search and the card");
  assert.ok(Math.abs(phone(0.5, 1) - SCRIM.phoneFoot) < 1e-6);
  assert.match(DESKTOP.background, /^linear-gradient\(to right, rgb\(0 0 0 \/ 0\.55\) 0px/);
  assert.match(PHONE.background, /^linear-gradient\(to bottom, rgb\(0 0 0 \/ 0\.55\) 0px/);
  assert.ok(!PHONE.background.includes("to right"), "no side fade on phones");
});

test("object-fit cover: the focal point picks which part of a wide photo a phone sees", () => {
  const left = visibleRect(SIZE, PHONE.viewport, 0, 50);
  const right = visibleRect(SIZE, PHONE.viewport, 100, 50);
  assert.equal(left.x, 0);
  assert.ok(right.x > 300, `right edge starts at ${right.x}`);
  assert.equal(left.y, 0, "a phone is taller than the photo: no vertical crop");
});

test("every text passes AA even over a pure white photo: any photo is readable", () => {
  const white = solid(SIZE.width, SIZE.height, [255, 255, 255]);
  const checks = heroTextChecks(white, SIZE, 50, 50);
  assert.equal(checks.length, 14);
  for (const check of checks) assert.ok(check.passes, `${check.preview} ${check.text}: ${check.contrast.toFixed(2)}`);
  assert.deepEqual(readabilityWarnings(white, SIZE, 50, 50), []);
  assert.deepEqual(readabilityWarnings(solid(SIZE.width, SIZE.height, [40, 50, 60]), SIZE, 50, 50), []);
});

test("busy texture warns", () => {
  const data = new Uint8ClampedArray(SIZE.width * SIZE.height * 4);
  for (let y = 0; y < SIZE.height; y++)
    for (let x = 0; x < SIZE.width; x++) {
      const v = (Math.floor(x / 5) + Math.floor(y / 5)) % 2 ? 160 : 10;
      data.set([v, v, v, 255], (y * SIZE.width + x) * 4);
    }
  const { viewport, texts, scrim } = DESKTOP;
  assert.ok(checkReadability(data, SIZE, viewport, texts[0].box, 50, 50, scrim).busyness > MAX_BUSYNESS);
});

test("on a phone the result follows the focal point", () => {
  const data = split(SIZE.width, SIZE.height, [20, 30, 30], [250, 250, 245]);
  const { viewport, scrim } = PHONE;
  // Open photo, between the search and the card: no shade there.
  const open = { left: 0.1, top: 0.62, right: 0.9, bottom: 0.66 };
  const at = (x: number) => checkReadability(data, SIZE, viewport, open, x, 50, scrim).contrast;
  assert.ok(at(0) >= 4.5);
  assert.ok(at(100) < 4.5);
});

/** The built-in photos (both seasons) as the page crops them, around their focal point. */
test("every built-in hero photo keeps the hero text at WCAG AA", async () => {
  const failures: string[] = [];
  for (const photo of [...LANDING_PHOTOS, ...WINTER_LANDING_PHOTOS]) {
    const file = new URL(`../public${photo.src}`, import.meta.url);
    const { data, info } = await sharp(readFileSync(file))
      .rotate()
      .resize({ width: 480 })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const [x, y = 50] = (photo.position ?? "50% 50%").replace("center", "50%").split(/\s+/).map(parseFloat);
    const image = { width: info.width, height: info.height };
    const credited = Boolean(photo.credit);
    const desktop = heroTextChecks(data, image, x, y, { credited }).filter((c) => c.preview === "desktop");
    const phone = heroTextChecks(data, image, x, y, { credited }).filter(
      (c) => c.preview === "phone",
    );
    for (const check of [...desktop, ...phone]) {
      if (!check.passes) failures.push(`${photo.src} ${check.preview} ${check.text}: ${check.contrast.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(failures, []);
});

test("the admin preview draws the same edge fades as the page", () => {
  for (const { background, layers } of PREVIEWS) {
    const gradients = background.split(/, (?=linear-gradient)/);
    assert.equal(gradients.length, layers.filter((layer) => layer.alpha > 0).length);
    for (const gradient of gradients) {
      // Full strength from the edge, then the eased fade to nothing.
      assert.match(gradient, /^linear-gradient\(to (right|bottom|top), rgb\(0 0 0 \/ 0\.\d+\) 0px, /);
      assert.match(gradient, /rgb\(0 0 0 \/ 0\) [\d.]+px\)$/);
    }
  }
});

test("the card and nav backing alone carry their text over a white photo", () => {
  const white = solid(SIZE.width, SIZE.height, [255, 255, 255]);
  const none = () => 0;
  for (const { viewport, texts } of PREVIEWS) {
    for (const text of texts.filter((t) => t.tint)) {
      const { contrast } = checkReadability(white, SIZE, viewport, text.box, 50, 50, none, text);
      assert.ok(contrast >= text.min, `${text.name}: ${contrast.toFixed(2)}`);
    }
  }
});
