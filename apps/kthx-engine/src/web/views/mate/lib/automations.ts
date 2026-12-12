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

export function useAutomations() {
  const [catalogue, setCatalogue] = useState<AutomationCatalogue | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setError('');
    try {
      setCatalogue(await api.automations());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return { catalogue, error, load };
}
