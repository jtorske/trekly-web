/**
 * What the admin's landing hero upload sends (app/admin/landing-hero).
 *
 * A JPEG, PNG or WebP goes up as picked, every pixel of it: the API keeps
 * that original and makes the hero's files, up to 3840 px wide for big and
 * high-DPI screens, from it (backend app/landing_hero.py turns it upright,
 * converts it to sRGB and drops its metadata). Only a photo the API can't
 * read (HEIC), or one over HERO_MAX_EDGE on its longest side, is converted
 * here, as a large, high-quality JPEG: the API never has to hold more.
 */
import { HEAD_BYTES, PHOTO_PICK_MAX_BYTES, PhotoProblem, TOO_LARGE } from "./photoPrep.ts";
import { sniffImageType, type ImageType } from "./imageType.ts";

/** The longest side the API is sent (it also scales anything bigger down: MAX_EDGE in app/landing_hero.py). */
export const HERO_MAX_EDGE = 6000;
export const HERO_CONVERT_QUALITY = 0.95;

/** The type to send the picked file as unchanged, or null when it must be converted. */
export function heroPassThroughType(head: Uint8Array): ImageType | null {
  return sniffImageType(head);
}

/** Width and height of a picked photo (the browser's decoder; any orientation). */
export async function measurePhoto(file: File): Promise<[number, number]> {
  const bitmap = await createImageBitmap(file);
  try {
    return [bitmap.width, bitmap.height];
  } finally {
    bitmap.close();
  }
}

export async function heroUploadFile(
  file: File,
  convert: (file: File, options: { maxEdge: number; quality: number }) => Promise<File>,
  measure: (file: File) => Promise<[number, number]> = measurePhoto,
): Promise<File> {
  if (file.size > PHOTO_PICK_MAX_BYTES) throw new PhotoProblem(TOO_LARGE);
  const type = heroPassThroughType(new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer()));
  const options = { maxEdge: HERO_MAX_EDGE, quality: HERO_CONVERT_QUALITY };
  if (!type) return convert(file, options);
  // A photo the browser can't measure goes as it is: the API checks it.
  const [width, height] = await measure(file).catch(() => [0, 0]);
  if (Math.max(width, height) > HERO_MAX_EDGE) return convert(file, options);
  return file.type === type ? file : new File([file], file.name, { type });
}
