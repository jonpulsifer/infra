import { useCallback, useEffect, useState } from 'react';
import { api } from './api.ts';
import type { AutomationCatalogue, AutomationInput } from './types.ts';

export const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

export function describeSchedule({
  time,
  timezone,
  weekday,
}: AutomationInput['schedule']): string {
  return `${weekday === null ? 'Daily' : `Every ${WEEKDAYS[weekday]}`} at ${time} ${timezone}`;
}

export function useAutomations(enabled: boolean) {
  const [catalogue, setCatalogue] = useState<AutomationCatalogue | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setCatalogue(await api.automations());
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)));
    }
  }, []);
  useEffect(() => {
    if (enabled) void load();
  }, [enabled, load]);
  return { catalogue, error, load };
}

export function nextRunDay(
  { time, timezone, weekday }: AutomationInput['schedule'],
  now: Date,
): string | null {
  if (!time || !/^[a-z]/i.test(timezone)) return null;
  try {
    const local = Object.fromEntries(
      new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
        .formatToParts(now)
        .map(({ type, value }) => [type, value]),
    );
    const date = new Date(
      Date.UTC(Number(local.year), Number(local.month) - 1, Number(local.day)),
    );
    let days = weekday === null ? 0 : (weekday - date.getUTCDay() + 7) % 7;
    if (!days && `${local.hour}:${local.minute}` >= time)
      days = weekday === null ? 1 : 7;
    if (!days) return 'Today';
    if (days === 1) return 'Tomorrow';
    date.setUTCDate(date.getUTCDate() + days);
    return date.toLocaleDateString(undefined, {
      timeZone: 'UTC',
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return null;
  }
}

export function useScheduleClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
