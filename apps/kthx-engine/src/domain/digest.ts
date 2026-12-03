import { z } from 'zod';

export const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

export const digestSchema = z
  .string()
  .trim()
  .regex(DIGEST_PATTERN, 'must be a sha256 digest');

export function isDigest(value: string): boolean {
  return DIGEST_PATTERN.test(value.trim());
}
