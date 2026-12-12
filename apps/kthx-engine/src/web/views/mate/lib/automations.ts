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
