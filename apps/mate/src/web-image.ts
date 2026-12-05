import { z } from 'zod';

export const IMAGE_MAX_BYTES = 4 * 1024 * 1024;
const MIME = z.enum(['image/png', 'image/jpeg', 'image/webp']);

export const UploadImage = z.strictObject({
  name: z.string().trim().min(1).max(120),
  mimeType: MIME,
  data: z
    .string()
    .min(4)
    .max(Math.ceil(IMAGE_MAX_BYTES / 3) * 4),
});

export type WebImage = z.infer<typeof UploadImage>;

export function imageBytes(image: WebImage): Buffer | null {
  if (image.data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data))
    return null;
  const bytes = Buffer.from(image.data, 'base64');
  if (bytes.length > IMAGE_MAX_BYTES) return null;
  const valid = {
    'image/png': bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
    'image/jpeg': bytes.subarray(0, 3).toString('hex') === 'ffd8ff',
    'image/webp':
      bytes.subarray(0, 4).toString() === 'RIFF' &&
      bytes.subarray(8, 12).toString() === 'WEBP',
  };
  return valid[image.mimeType] ? bytes : null;
}
