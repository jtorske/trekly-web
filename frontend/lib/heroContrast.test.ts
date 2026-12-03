import test from "node:test";
import assert from "node:assert/strict";
import { checkReadability, contrastRatio, PREVIEWS, readabilityWarnings, relativeLuminance, scrimAlpha, visibleRect } from "./heroContrast.ts";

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

test("luminance and contrast follow WCAG", () => {
  assert.equal(relativeLuminance(255, 255, 255), 1);
  assert.equal(relativeLuminance(0, 0, 0), 0);
  assert.equal(Math.round(contrastRatio(1, 0) * 10) / 10, 21);
});

test("the scrim is read from the landing page's gradient", () => {
  assert.equal(scrimAlpha(0), 0.45);
  assert.equal(scrimAlpha(0.5), 0.5);
  assert.ok(Math.abs(scrimAlpha(0.25) - 0.475) < 1e-9);
  assert.equal(scrimAlpha(1, PREVIEWS[1].scrim), 0.8);
});

test("object-fit cover: the focal point picks which part of a wide photo a phone sees", () => {
  const phone = PREVIEWS[1].viewport;
  const left = visibleRect(SIZE, phone, 0, 50);
  const right = visibleRect(SIZE, phone, 100, 50);
  assert.equal(left.x, 0);
  assert.ok(right.x > 400, `right edge starts at ${right.x}`);
  assert.equal(left.y, 0, "a phone is taller than the photo: no vertical crop");
});

test("a white photo warns, a dark one doesn't", () => {
  const white = readabilityWarnings(solid(SIZE.width, SIZE.height, [250, 250, 250]), SIZE, 50, 50);
  assert.equal(white.length, 2);
  assert.match(white[0], /bright behind the headline/);
  assert.deepEqual(readabilityWarnings(solid(SIZE.width, SIZE.height, [40, 50, 60]), SIZE, 50, 50), []);
});

test("busy texture warns", () => {
  const data = new Uint8ClampedArray(SIZE.width * SIZE.height * 4);
  for (let y = 0; y < SIZE.height; y++)
    for (let x = 0; x < SIZE.width; x++) {
      const v = (Math.floor(x / 5) + Math.floor(y / 5)) % 2 ? 160 : 10;
      data.set([v, v, v, 255], (y * SIZE.width + x) * 4);
    }
  const { viewport, text, scrim } = PREVIEWS[0];
  assert.equal(checkReadability(data, SIZE, viewport, text, 50, 50, scrim).tooBusy, true);
});

test("on a phone the warning follows the focal point", () => {
  const data = split(SIZE.width, SIZE.height, [20, 30, 30], [250, 250, 245]);
  const { viewport, text, scrim } = PREVIEWS[1];
  assert.equal(checkReadability(data, SIZE, viewport, text, 0, 50, scrim).tooBright, false);
  assert.equal(checkReadability(data, SIZE, viewport, text, 100, 50, scrim).tooBright, true);
});
