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

test("the scrim's numbers are the landing page's", () => {
  assert.equal(cssVar("scrim-base"), SCRIM.base);
  assert.equal(cssVar("scrim-band"), SCRIM.band);
  assert.equal(cssVar("scrim-foot"), SCRIM.foot);
  assert.equal(cssVar("scrim-feather"), SCRIM.feather);
  assert.equal(cssVar("scrim-foot-height"), SCRIM.footHeight);
  const phone = CSS.slice(CSS.indexOf("@media (max-width: 767px) {\n  /* One screen tall"));
  assert.equal(cssVar("scrim-feather", phone), SCRIM.phoneFeather);
  assert.equal(cssVar("scrim-foot-height", phone), SCRIM.phoneFootHeight);
});

test("the scrim is light away from the text, dark behind it and at the foot", () => {
  for (const { scrim, band } of PREVIEWS) {
    const middle = (band.top + band.bottom) / 2;
    assert.ok(Math.abs(scrimAlpha(middle, scrim) - (1 - (1 - SCRIM.base) * (1 - SCRIM.band))) < 1e-9);
    assert.ok(Math.abs(scrimAlpha(1, scrim) - (1 - (1 - SCRIM.base) * (1 - SCRIM.foot))) < 1e-9);
  }
  // Phones: the open photo above the text gets only the wash.
  assert.ok(Math.abs(scrimAlpha(0.3, PHONE.scrim) - SCRIM.base) < 1e-9);
  assert.match(scrimGradient(PHONE.scrim), /^linear-gradient\(to bottom, rgb\(0 0 0 \/ 0\.070\) 0\.0%/);
});

test("object-fit cover: the focal point picks which part of a wide photo a phone sees", () => {
  const left = visibleRect(SIZE, PHONE.viewport, 0, 50);
  const right = visibleRect(SIZE, PHONE.viewport, 100, 50);
  assert.equal(left.x, 0);
  assert.ok(right.x > 300, `right edge starts at ${right.x}`);
  assert.equal(left.y, 0, "a phone is taller than the photo: no vertical crop");
});

test("the band keeps the headline and subtext at AA even over a white photo", () => {
  const white = solid(SIZE.width, SIZE.height, [255, 255, 255]);
  const checks = heroTextChecks(white, SIZE, 50, 50).filter((c) => c.text === "headline" || c.text === "subtext");
  assert.equal(checks.length, 4);
  for (const check of checks) assert.ok(check.passes, `${check.preview} ${check.text}: ${check.contrast.toFixed(2)}`);
});

test("a white photo warns where the scrim is light, a dark one doesn't", () => {
  const white = readabilityWarnings(solid(SIZE.width, SIZE.height, [250, 250, 250]), SIZE, 50, 50);
  assert.ok(white.some((w) => /^On phone, the photo is bright behind the popular label/.test(w)), white.join(" | "));
  assert.ok(!white.some((w) => /headline|subtext/.test(w)));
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
  const { viewport, texts, scrim } = PHONE;
  const label = texts.find((t) => t.name === "popular label")!;
  const at = (x: number) => checkReadability(data, SIZE, viewport, label.box, x, 50, scrim, label.opacity).contrast;
  assert.ok(at(0) >= 4.5);
  assert.ok(at(100) < 4.5);
});

/** The built-in photos (both seasons) as the page crops them: phones at center 60% unless the photo says. */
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
    const phone = heroTextChecks(data, image, photo.position ? x : 50, photo.position ? y : 60, { credited }).filter(
      (c) => c.preview === "phone",
    );
    for (const check of [...desktop, ...phone]) {
      if (!check.passes) failures.push(`${photo.src} ${check.preview} ${check.text}: ${check.contrast.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(failures, []);
});
