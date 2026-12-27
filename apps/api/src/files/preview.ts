import sharp from 'sharp';

export const PREVIEW_SIZES = ['thumb', 'view'] as const;
export type PreviewSize = (typeof PREVIEW_SIZES)[number];

/** Longest side in pixels, and WebP quality. The full-size original stays one tap away. */
const SPEC: Record<PreviewSize, { side: number; quality: number }> = {
  thumb: { side: 160, quality: 70 },
  view: { side: 1600, quality: 82 },
};
/** Enough for any phone camera; refuses files made to unpack into something enormous. */
const MAX_PIXELS = 120_000_000;

// One picture at a time and nothing kept in memory: the server is small and does other work too.
sharp.concurrency(1);
sharp.cache(false);

export const previewKey = (storageKey: string, size: PreviewSize) => `${storageKey}.${size}.webp`;
/** A stored file and every copy that may have been made of it: what to delete when it is erased. */
export const withPreviews = (storageKey: string) => [storageKey, ...PREVIEW_SIZES.map((s) => previewKey(storageKey, s))];

/** Upright, in sRGB and without the camera's metadata (which can hold the place it was taken). */
export function toWebp(image: Buffer, size: PreviewSize): Promise<Buffer> {
  const { side, quality } = SPEC[size];
  return sharp(image, { limitInputPixels: MAX_PIXELS })
    .rotate()
    .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
    .webp({ quality })
    .toBuffer();
}
