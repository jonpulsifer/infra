import { createHash, timingSafeEqual } from 'node:crypto';

function fingerprint(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

export function constantTimeEqual(a: string, b: string): boolean {
  return timingSafeEqual(fingerprint(a), fingerprint(b));
}

const BEARER = /^Bearer (.+)$/;

export function bearerMatches(
  header: string | null | undefined,
  expected: string,
): boolean {
  const match = header ? BEARER.exec(header) : null;
  return match ? constantTimeEqual(match[1] ?? '', expected) : false;
}
