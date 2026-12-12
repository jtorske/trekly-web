/**
 * What the admin's landing hero upload sends (app/admin/landing-hero).
 *
 * A JPEG, PNG or WebP goes up as picked, every pixel of it: the API keeps
 * that original and makes the hero's files, up to 3840 px wide for big and
 * high-DPI screens, from it (backend app/landing_hero.py turns it upright,
 * converts it to sRGB and drops its metadata). Only a photo the API can't
 * read (HEIC) is converted here, as a large, high-quality JPEG.
 */
import { HEAD_BYTES, PHOTO_PICK_MAX_BYTES, PhotoProblem, TOO_LARGE } from "./photoPrep.ts";
import { sniffImageType, type ImageType } from "./imageType.ts";

/** HEIC is converted to a JPEG this big on its longest side (the API caps decoding at 30 MP). */
export const HERO_CONVERT_EDGE = 4800;
export const HERO_CONVERT_QUALITY = 0.95;

/** The type to send the picked file as unchanged, or null when it must be converted. */
export function heroPassThroughType(head: Uint8Array): ImageType | null {
  return sniffImageType(head);
}

export async function heroUploadFile(
  file: File,
  convert: (file: File, options: { maxEdge: number; quality: number }) => Promise<File>,
): Promise<File> {
  if (file.size > PHOTO_PICK_MAX_BYTES) throw new PhotoProblem(TOO_LARGE);
  const type = heroPassThroughType(new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer()));
  if (type) return file.type === type ? file : new File([file], file.name, { type });
  return convert(file, { maxEdge: HERO_CONVERT_EDGE, quality: HERO_CONVERT_QUALITY });
}
