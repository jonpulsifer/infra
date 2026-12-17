import { useEffect, useState } from 'react';
import { consolePath } from '../../impersonation.ts';
import { Button } from '../../ui/button.tsx';
import type { WorkflowCatalogue } from './lib/workflow-console.ts';

type Target =
  | { kind: 'workflow'; name: string; version: number; input: unknown }
  | { kind: 'dependency'; repository: string; package: string; to: string };
type Schedule = {
  id: string;
  target: Target;
  time: string;
  state: 'active' | 'paused' | 'revoked' | 'expired';
  expiresAt: string | null;
  nextAt: string | null;
  lastAt: string | null;
  lastFailure: string | null;
  commit: string | null;
};

async function request<T>(
  id = '',
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(
    consolePath(
      `/api/mate/admin/workflows/schedules${id ? `/${encodeURIComponent(id)}` : ''}`,
    ),
    {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    },
  );
  const result = await response.json().catch(() => null);
  if (!response.ok || result === null)
    throw new Error(
      result?.error ?? `Schedule request failed (${response.status}).`,
    );
  return result as T;
}

const explain = (cause: unknown) =>
  cause instanceof Error ? cause.message : 'Schedule request failed.';

export function WorkflowSchedules({
  catalogue,
}: {
  catalogue: WorkflowCatalogue;
}) {
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [editing, setEditing] = useState<Schedule | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    void request<Schedule[]>('', 'GET', undefined, abort.signal).then(
      setSchedules,
      (cause) => {
        if (!abort.signal.aborted) setError(explain(cause));
      },
    );
    return () => abort.abort();
  }, []);

  async function act(action: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await action();
      setSchedules(await request());
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-2">
      <h2>Daily schedules</h2>
      <p>
        Schedules use UTC. After downtime, only the latest missed occurrence
        runs. Resuming starts at the next future occurrence.
      </p>
      {error && <p role="alert">{error}</p>}
      <ul className="flex flex-col gap-2">
        {schedules.map((schedule) => (
          <li key={schedule.id} className="flex flex-col gap-1">
            <span>
              {schedule.target.kind === 'workflow'
                ? `${schedule.target.name} v${schedule.target.version}`
                : `${schedule.target.package} → ${schedule.target.to} (${schedule.target.repository})`}
              {' · '}
              {schedule.time} UTC · {schedule.state}
            </span>
            {schedule.commit && (
              <span>
                Pinned source: <code>{schedule.commit}</code>
              </span>
            )}
            {schedule.expiresAt && <span>Expires: {schedule.expiresAt}</span>}
            {schedule.nextAt && <span>Next: {schedule.nextAt}</span>}
            {schedule.lastAt && <span>Last occurrence: {schedule.lastAt}</span>}
            {schedule.lastFailure && (
              <span>
                {schedule.state === 'revoked'
                  ? 'Revocation reason'
                  : 'Last failure'}
                : {schedule.lastFailure}
              </span>
            )}
            <div className="flex flex-wrap gap-2">
              {schedule.state !== 'expired' && schedule.state !== 'revoked' && (
                <>
                  <Button disabled={busy} onClick={() => setEditing(schedule)}>
                    Edit
                  </Button>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        await request(schedule.id, 'PATCH', {
                          paused: schedule.state === 'active',
                        });
                      })
                    }
                  >
                    {schedule.state === 'paused' ? 'Resume' : 'Pause'}
                  </Button>
                </>
              )}
              <Button
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    await request(schedule.id, 'DELETE');
                    if (editing?.id === schedule.id) setEditing(null);
                  })
                }
              >
                Delete schedule
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <ScheduleForm
        key={editing?.id ?? formKey}
        catalogue={catalogue}
        current={editing}
        busy={busy}
        cancel={() => setEditing(null)}
        save={(read) =>
          act(async () => {
            await request(editing?.id, editing ? 'PATCH' : 'POST', read());
            setEditing(null);
            setFormKey((key) => key + 1);
          })
        }
      />
      <Button disabled={busy} onClick={() => act(async () => {})}>
        Refresh schedules
      </Button>
    </section>
  );
}

function ScheduleForm({
  catalogue,
  current,
  busy,
  cancel,
  save,
}: {
  catalogue: WorkflowCatalogue;
  current: Schedule | null;
  busy: boolean;
  cancel: () => void;
  save: (read: () => { time: string; target: Target }) => Promise<void>;
}) {
  const initial = current?.target;
  const versions = catalogue.versions.filter((version) => version.runnable);
  const [kind, setKind] = useState<Target['kind']>(
    initial?.kind ??
      (!versions.length &&
      catalogue.repository &&
      catalogue.dependencyReportAvailable
        ? 'dependency'
        : 'workflow'),
  );
  const [choice, setChoice] = useState(
    initial?.kind === 'workflow' ? `${initial.name}/${initial.version}` : '',
  );
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void save(() => {
          const time = String(form.get('time'));
          if (kind === 'dependency' && catalogue.repository)
            return {
              time,
              target: {
                kind,
                repository: catalogue.repository,
                package: String(form.get('package')).trim(),
                to: String(form.get('to')).trim(),
              },
            };
          const chosen = versions.find(
            ({ name, version }) => `${name}/${version}` === choice,
          );
          if (!chosen) throw new Error('Select a runnable published version.');
          return {
            time,
            target: {
              kind: 'workflow',
              name: chosen.name,
              version: chosen.version,
              input: JSON.parse(String(form.get('input'))),
            },
          };
        });
      }}
    >
      <h3>{current ? 'Edit schedule' : 'Create schedule'}</h3>
      <label>
        Daily at (UTC){' '}
        <input
          type="time"
          name="time"
          defaultValue={current?.time ?? '09:00'}
          required
        />
      </label>
      <label>
        Trigger{' '}
        <select
          value={kind}
          onChange={(event) =>
            setKind(
              event.target.value === 'dependency' ? 'dependency' : 'workflow',
            )
          }
        >
          <option value="workflow">Published workflow</option>
          {catalogue.dependencyReportAvailable && (
            <option value="dependency">Dependency report</option>
          )}
        </select>
      </label>
      {kind === 'workflow' ? (
        <>
          <label>
            Published version{' '}
            <select
              value={choice}
              onChange={(event) => setChoice(event.target.value)}
              required
            >
              <option value="">Select a version</option>
              {versions.map(({ name, version }) => (
                <option key={`${name}/${version}`} value={`${name}/${version}`}>
                  {name} v{version}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col">
            Input (JSON){' '}
            <textarea
              name="input"
              rows={4}
              defaultValue={
                initial?.kind === 'workflow'
                  ? JSON.stringify(initial.input, null, 2)
                  : '{}'
              }
              required
            />
          </label>
        </>
      ) : (
        <>
          <span>
            Repository: {catalogue.repository ?? 'Unavailable'}. Saving pins the
            current commit. Each scheduled run checks the repository again and
            pins the commit it observes.
          </span>
          <label>
            Package{' '}
            <input
              name="package"
              defaultValue={
                initial?.kind === 'dependency' ? initial.package : ''
              }
              required
            />
          </label>
          <label>
            Exact target release{' '}
            <input
              name="to"
              defaultValue={initial?.kind === 'dependency' ? initial.to : ''}
              required
            />
          </label>
        </>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          disabled={busy || (kind === 'dependency' && !catalogue.repository)}
        >
          {current ? 'Save schedule' : 'Create schedule'}
        </Button>
        {current && (
          <Button type="button" disabled={busy} onClick={cancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
