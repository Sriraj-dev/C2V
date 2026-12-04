import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { FORM_IMAGE_MAX_BYTES, FormImageError, shrinkFormImage } from '../../src/catalog/form-image.js';

describe('shrinkFormImage (backlog #29)', () => {
  it('turns a transparent PNG into a JPEG on white, at most 1000 px wide', async () => {
    const png = await sharp({ create: { width: 1600, height: 400, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const out = await shrinkFormImage(png);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(1000);
    expect(out.length).toBeLessThanOrEqual(FORM_IMAGE_MAX_BYTES);
    const { data } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    expect(data[0]).toBeGreaterThan(240); // flattened on white, not black
  });

  it('does not enlarge a small image', async () => {
    const small = await sharp({ create: { width: 300, height: 100, channels: 3, background: '#c33' } }).jpeg().toBuffer();
    expect((await sharp(await shrinkFormImage(small)).metadata()).width).toBe(300);
  });

  it('rejects non-images and unsupported formats', async () => {
    await expect(shrinkFormImage(Buffer.from('hello'))).rejects.toBeInstanceOf(FormImageError);
    const gif = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).gif().toBuffer();
    await expect(shrinkFormImage(gif)).rejects.toThrow(/JPEG, PNG or WebP/);
  });
});
