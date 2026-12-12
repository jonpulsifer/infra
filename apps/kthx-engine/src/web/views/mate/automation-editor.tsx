import { type FormEvent, useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent } from '../../ui/card.tsx';
import { ErrorState } from '../../ui/error-state.tsx';
import { Input } from '../../ui/input.tsx';
import { api } from './lib/api.ts';
import { useAutomations, WEEKDAYS } from './lib/automations.ts';
import type { AutomationInput, ScheduledAutomation } from './lib/types.ts';

const FIELD = 'grid gap-1.5 text-sm font-medium';
const CONTROL =
  'rounded-lg border border-input bg-background px-2.5 py-1.5 font-normal focus-visible:outline focus-visible:outline-primary';

export function AutomationEditor({
  id,
  onNavigate,
}: {
  readonly id?: string;
  readonly onNavigate: (path: string) => void;
}) {
  const { catalogue, error, load } = useAutomations();
  if (error)
    return (
      <ErrorState
        title="Could not load automations"
        message={error}
        onRetry={() => void load()}
      />
    );
  if (!catalogue)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading…
      </p>
    );
  const saved = catalogue.automations.find(
    (automation) => automation.id === id,
  );
  if (id && !saved)
    return (
      <ErrorState
        title="Automation not found"
        message="You can only edit automations you own."
      />
    );
  return (
    <ScheduleForm
      saved={saved}
      profiles={catalogue.profiles}
      onNavigate={onNavigate}
    />
  );
}

function ScheduleForm({
  saved,
  profiles,
  onNavigate,
}: {
  readonly saved?: ScheduledAutomation;
  readonly profiles: readonly string[];
  readonly onNavigate: (path: string) => void;
}) {
  const [title, setTitle] = useState(saved?.title ?? '');
  const [prompt, setPrompt] = useState(saved?.prompt ?? '');
  const [profile, setProfile] = useState(saved?.profile ?? '');
  const [time, setTime] = useState(saved?.schedule.time ?? '09:00');
  const [timezone, setTimezone] = useState(
    saved?.schedule.timezone ??
      Intl.DateTimeFormat().resolvedOptions().timeZone ??
      'UTC',
  );
  const [weekday, setWeekday] = useState<number | null>(
    saved?.schedule.weekday ?? null,
  );
  const [enabled, setEnabled] = useState(saved?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const input: AutomationInput = {
        title,
        prompt,
        profile,
        enabled,
        schedule: { time, timezone, weekday },
      };
      await api.saveAutomation(input, saved?.id);
      onNavigate('/mate/automations');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardContent>
        <form onSubmit={(event) => void submit(event)}>
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            <label className={FIELD} htmlFor="automation-name">
              Name
              <Input
                id="automation-name"
                autoComplete="off"
                required
                maxLength={60}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Weekly project summary"
              />
            </label>
            <label className={FIELD}>
              Prompt
              <textarea
                className={CONTROL}
                required
                rows={7}
                maxLength={32_000}
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                placeholder="What should Crew do each time?"
              />
            </label>
            <label className={FIELD}>
              Profile
              <select
                className={CONTROL}
                required
                value={profiles.includes(profile) ? profile : ''}
                onChange={(event) => setProfile(event.target.value)}
              >
                <option value="">Choose a profile</option>
                {profiles.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
            <fieldset className="grid gap-3 sm:grid-cols-3">
              <legend className="mb-2 text-sm font-semibold">Schedule</legend>
              <label className={FIELD}>
                Repeat
                <select
                  className={CONTROL}
                  value={weekday ?? 'daily'}
                  onChange={(event) =>
                    setWeekday(
                      event.target.value === 'daily'
                        ? null
                        : Number(event.target.value),
                    )
                  }
                >
                  <option value="daily">Daily</option>
                  {WEEKDAYS.map((day, index) => (
                    <option key={day} value={index}>
                      Every {day}
                    </option>
                  ))}
                </select>
              </label>
              <label className={FIELD} htmlFor="automation-time">
                Time
                <Input
                  id="automation-time"
                  type="time"
                  required
                  value={time}
                  onChange={(event) => setTime(event.target.value)}
                />
              </label>
              <label className={FIELD} htmlFor="automation-zone">
                Time zone
                <Input
                  id="automation-zone"
                  required
                  maxLength={100}
                  value={timezone}
                  onChange={(event) => setTimezone(event.target.value)}
                  placeholder="America/Halifax"
                />
              </label>
            </fieldset>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(event) => setEnabled(event.target.checked)}
                className="size-4 accent-primary"
              />
              Enabled
            </label>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="flex items-center gap-2">
              <Button type="submit">
                {busy
                  ? 'Saving…'
                  : saved
                    ? 'Save changes'
                    : 'Create automation'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => onNavigate('/mate/automations')}
              >
                Cancel
              </Button>
            </div>
          </fieldset>
        </form>
      </CardContent>
    </Card>
  );
}
