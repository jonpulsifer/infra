const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function elapsedSince(when: Date, now: Date, compact = false): string {
  const delta = now.getTime() - when.getTime();
  if (delta < MINUTE) return compact ? 'now' : 'just now';
  const suffix = compact ? '' : ' ago';
  if (delta < HOUR) return `${Math.floor(delta / MINUTE)}m${suffix}`;
  if (delta < DAY) return `${Math.floor(delta / HOUR)}h${suffix}`;
  return `${Math.floor(delta / DAY)}d${suffix}`;
}
