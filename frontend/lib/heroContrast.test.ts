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
  scrimAlpha,
  scrimGradient,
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

const PHONE_CSS = CSS.slice(CSS.indexOf("@media (max-width: 639px) {"));

test("the scrim's numbers are the landing page's", () => {
  assert.equal(cssVar("scrim-base"), SCRIM.base);
  assert.equal(cssVar("scrim-top"), SCRIM.top);
  assert.equal(cssLength("scrim-top-solid"), SCRIM.topSolid);
  assert.equal(cssLength("scrim-top-height"), SCRIM.topHeight);
  assert.equal(cssVar("scrim-band"), SCRIM.band);
  assert.equal(cssLength("scrim-feather"), SCRIM.feather);
  assert.equal(cssVar("scrim-foot"), SCRIM.foot);
  assert.equal(cssLength("scrim-foot-solid"), SCRIM.footSolid);
  assert.equal(cssLength("scrim-foot-height"), SCRIM.footHeight);
  assert.equal(cssLength("scrim-feather", PHONE_CSS), SCRIM.phoneFeather);
  assert.equal(cssLength("scrim-spread"), SCRIM.spread);
  assert.equal(cssLength("scrim-spread", PHONE_CSS), SCRIM.phoneSpread);
  assert.equal(cssLength("scrim-foot-solid", PHONE_CSS), SCRIM.phoneFootSolid);
  assert.equal(cssLength("scrim-foot-height", PHONE_CSS), SCRIM.phoneFootHeight);
  // The CSS fades on the same eased stops as the model.
  for (const [, k] of EASE.slice(1, -1)) {
    for (const layer of ["top", "foot", "band"]) {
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

test("the scrim is dark behind the text and faint over the open photo", () => {
  const full = (alpha: number) => 1 - (1 - SCRIM.base) * (1 - alpha);
  for (const { scrim, band } of PREVIEWS) {
    const middle = (band.top + band.bottom) / 2;
    assert.ok(Math.abs(scrimAlpha(middle, scrim) - full(SCRIM.band)) < 1e-3);
    assert.ok(Math.abs(scrimAlpha(0, scrim) - full(SCRIM.top)) < 1e-3);
    assert.ok(Math.abs(scrimAlpha(1, scrim) - full(SCRIM.foot)) < 1e-3);
  }
  // Between the navbar and the band, and between the band and the foot: the wash only.
  assert.ok(Math.abs(scrimAlpha(0.2, DESKTOP.scrim) - SCRIM.base) < 1e-3);
  assert.ok(Math.abs(scrimAlpha(0.8, DESKTOP.scrim) - SCRIM.base) < 1e-3);
  assert.match(scrimGradient(PHONE.scrim), /^linear-gradient\(to bottom, rgb\(0 0 0 \/ 0\.620\) 0\.0%/);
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
  assert.equal(checks.length, 10);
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
  // Open photo (the wash only), between the navbar and the band.
  const open = { left: 0.1, top: 0.15, right: 0.9, bottom: 0.2 };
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

test("the admin preview draws the radial headline shade, placed on the text block", () => {
  for (const { background, viewport, band } of PREVIEWS) {
    const [radial] = background.split(" no-repeat, ");
    assert.match(radial, /^radial-gradient\(closest-side, rgb\(0 0 0 \/ 0\.56\) 0%, rgb\(0 0 0 \/ 0\.56\) 60%,/);
    const [, left, top, width, height] = radial.match(/\) (-?[\d.]+)px (-?[\d.]+)px \/ ([\d.]+)px ([\d.]+)px$/)!.map(Number);
    // The ellipse is centred on the block and reaches past it on every side.
    assert.ok(Math.abs(left + width / 2 - ((band.left + band.right) / 2) * viewport.width) < 1);
    assert.ok(Math.abs(top + height / 2 - ((band.top + band.bottom) / 2) * viewport.height) < 1);
    assert.ok(width > (band.right - band.left) * viewport.width && height > (band.bottom - band.top) * viewport.height);
    // Below it, the edge fades only: no full-width band.
    assert.match(background, /no-repeat, linear-gradient\(to bottom, rgb\(0 0 0 \/ 0\.620\) 0\.0%/);
    assert.ok(!background.includes(`/ ${SCRIM.band}) 50`), "no band in the edge gradient");
  }
});
