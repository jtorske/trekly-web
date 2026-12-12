import test from "node:test";
import assert from "node:assert/strict";
import { HERO_MAX_EDGE, heroUploadFile } from "./heroUpload.ts";
import { PhotoProblem } from "./photoPrep.ts";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const HEIC = new Uint8Array([0, 0, 0, 24, ...[..."ftypheic"].map((c) => c.charCodeAt(0)), 0, 0, 0, 0]);
const never = async (): Promise<File> => assert.fail("should not convert");
const sized = (w: number, h: number) => async (): Promise<[number, number]> => [w, h];

test("hero upload: a JPEG goes up byte for byte, never resized", async () => {
  const file = new File([JPEG], "big.jpg", { type: "image/jpeg" });
  assert.equal(await heroUploadFile(file, never, sized(6000, 4000)), file);
});

test("hero upload: over 6000 px on the longest side is scaled down to 6000 first", async () => {
  let asked: { maxEdge: number; quality: number } | null = null;
  const out = new File([JPEG], "x.jpg", { type: "image/jpeg" });
  const sent = await heroUploadFile(new File([JPEG], "huge.jpg", { type: "image/jpeg" }), async (_f, o) => ((asked = o), out), sized(4000, 8000));
  assert.equal(sent, out);
  assert.equal(asked!.maxEdge, HERO_MAX_EDGE);
  assert.equal(HERO_MAX_EDGE, 6000);
});

test("hero upload: the type comes from the bytes, not the file name", async () => {
  const sent = await heroUploadFile(new File([JPEG], "photo.png", { type: "image/png" }), never, sized(3000, 2000));
  assert.equal(sent.type, "image/jpeg");
  assert.deepEqual(new Uint8Array(await sent.arrayBuffer()), JPEG);
});

test("hero upload: HEIC is converted, large and high quality", async () => {
  let asked: { maxEdge: number; quality: number } | null = null;
  const out = new File([JPEG], "x.jpg", { type: "image/jpeg" });
  const sent = await heroUploadFile(new File([HEIC], "x.heic"), async (_f, o) => ((asked = o), out));
  assert.equal(sent, out);
  assert.equal(asked!.maxEdge, HERO_MAX_EDGE);
  assert.ok(asked!.quality >= 0.95);
});

test("hero upload: over 25 MB is refused", async () => {
  const big = new File([new Uint8Array(25 * 1024 * 1024 + 1)], "x.jpg");
  await assert.rejects(heroUploadFile(big, never), PhotoProblem);
});
