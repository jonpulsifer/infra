export const REASON_MAX_LEN = 200;

const NOT_PRINTABLE = /[^\x20-\x7E]/g;

export function sanitizeReason(raw: unknown, maxLen = REASON_MAX_LEN): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(NOT_PRINTABLE, '').trim().slice(0, maxLen);
}
