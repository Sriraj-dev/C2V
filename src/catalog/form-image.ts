import sharp, { type Metadata } from 'sharp';

/**
 * Backlog #29. WhatsApp delivered form banners up to ~100 KB of base64 in our 2026-12-04 test and silently
 * dropped 341 KB ones, so the stored JPEG is kept at or under 75 KB (~100 KB as base64).
 */
export const FORM_IMAGE_MAX_BYTES = 75_000;
/** Largest upload accepted before shrinking (a phone photo is usually 2-6 MB). */
export const FORM_IMAGE_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const FORM_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

const WIDTHS = [1000, 800, 640];
const QUALITIES = [82, 72, 62, 52, 42];

export class FormImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FormImageError';
  }
}

/** Any JPEG/PNG/WebP → upright JPEG (no metadata, transparency on white) of at most FORM_IMAGE_MAX_BYTES. */
export async function shrinkFormImage(input: Buffer): Promise<Buffer> {
  let meta: Metadata;
  try {
    meta = await sharp(input).metadata();
  } catch {
    throw new FormImageError('Not a readable image');
  }
  if (!meta.format || !['jpeg', 'png', 'webp'].includes(meta.format)) throw new FormImageError('Use a JPEG, PNG or WebP image');
  for (const width of WIDTHS) {
    for (const quality of QUALITIES) {
      const out = await sharp(input)
        .rotate()
        .resize({ width, withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer();
      if (out.length <= FORM_IMAGE_MAX_BYTES) return out;
    }
  }
  throw new FormImageError('Image could not be made small enough; try a simpler picture');
}
