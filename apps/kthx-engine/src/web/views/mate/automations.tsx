import { useCallback, useEffect, useState } from 'react';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card.tsx';
import { ErrorState } from '../../ui/error-state.tsx';
import { Page, PageHeader } from '../../ui/page.tsx';
import { AutomationEditor } from './automation-editor.tsx';
import { SessionList } from './inventory.tsx';
import { ApiError, api } from './lib/api.ts';
import { describeSchedule, useAutomations } from './lib/automations.ts';
import { useSessionSnapshot } from './lib/sessions-store.ts';
import type { AdminOverview } from './lib/types.ts';

const JOBS = [
  {
    id: 'custodian',
    title: 'Custodian',
    enabledKey: 'custodianEnabled',
    profile: 'custodian',
  },
  {
    id: 'dreams',
    title: 'Nightly Dreams',
    enabledKey: 'dreamsEnabled',
    profile: 'dreamer',
  },
] as const;

type Job = (typeof JOBS)[number];

export function AutomationsScreen({
  admin,
  editor,
  onNavigate,
}: {
  readonly admin: boolean;
  readonly editor?: string;
  readonly onNavigate: (path: string) => void;
}) {
  return (
    <Page width="reading">
      <PageHeader
        eyebrow="Crew"
        title={
          !editor
            ? 'Automations'
            : editor === 'new'
              ? 'New Automation'
              : 'Edit Automation'
        }
        description={
          editor
            ? 'Start a new Crew session on a schedule.'
            : 'Scheduled Crew sessions.'
        }
        actions={
          admin && !editor ? (
            <Button onClick={() => onNavigate('/mate/automations/new')}>
              New Automation
            </Button>
          ) : undefined
        }
      />
      {!admin ? (
        <AdminRequired />
      ) : editor ? (
        <AutomationEditor
          id={editor === 'new' ? undefined : editor}
          onNavigate={onNavigate}
        />
      ) : (
        <>
          <SavedSchedules onNavigate={onNavigate} />
          <AutomationJobs onNavigate={onNavigate} />
          <RecentRuns onNavigate={onNavigate} />
        </>
      )}
    </Page>
  );
}

function AdminRequired() {
  return (
    <ErrorState
      title="Crew admin access required"
      message="Only Crew admins can manage automations."
    />
  );
}

function SavedSchedules({
  onNavigate,
}: {
  readonly onNavigate: (path: string) => void;
}) {
  const { catalogue, error, load } = useAutomations();
  const [running, setRunning] = useState<string | null>(null);
  const [runError, setRunError] = useState('');

  async function run(id: string) {
    setRunning(id);
    setRunError('');
    try {
      const result = await api.runAutomation(id);
      onNavigate(`/mate/${encodeURIComponent(result.threadId)}`);
    } catch (err) {
      setRunError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Your schedules</CardTitle>
      </CardHeader>
      <CardContent>
        {error ? (
          <ErrorState
            title="Could not load schedules"
            message={error}
            onRetry={() => void load()}
          />
        ) : !catalogue ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading schedules…
          </p>
        ) : catalogue.automations.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No saved schedules yet.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {catalogue.automations.map((automation) => (
              <li
                key={automation.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="break-words text-sm font-medium">
                      {automation.title}
                    </span>
                    <Badge tone={automation.enabled ? 'success' : 'idle'}>
                      {automation.enabled ? 'Enabled' : 'Paused'}
                    </Badge>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {describeSchedule(automation.schedule)} ·{' '}
                    {automation.profile}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={`Edit ${automation.title}`}
                    onClick={() =>
                      onNavigate(
                        `/mate/automations/${encodeURIComponent(automation.id)}`,
                      )
                    }
                  >
                    Edit
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-label={`Run ${automation.title} now`}
                    disabled={running !== null}
                    onClick={() => void run(automation.id)}
                  >
                    {running === automation.id ? 'Starting…' : 'Run now'}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {runError && (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {runError}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function AutomationJobs({
  onNavigate,
}: {
  readonly onNavigate: (path: string) => void;
}) {
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setOverview(await api.adminOverview());
    } catch (err) {
      setLoadError(err instanceof Error ? err : new Error(String(err)));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function change(job: Job, enabled?: boolean) {
    setBusy(enabled === undefined ? `run-${job.id}` : job.id);
    setError('');
    setMessage('');
    try {
      if (enabled !== undefined) {
        setOverview(
          await api.updateAdminSettings({ [job.enabledKey]: enabled }),
        );
        setMessage(`${job.title} ${enabled ? 'enabled' : 'paused'}.`);
        return;
      }
      const result = await api.triggerAutomation(job.id);
      if (result.threadId) {
        onNavigate(`/mate/${encodeURIComponent(result.threadId)}`);
      } else {
        setMessage(
          result.started
            ? `${job.title} started.`
            : `${job.title} already ran today.`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  if (loadError instanceof ApiError && loadError.status === 403)
    return <AdminRequired />;
  if (loadError)
    return (
      <ErrorState
        title="Could not load automations"
        message={loadError.message}
        onRetry={() => void load()}
      />
    );
  if (!overview)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading automations…
      </p>
    );

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Built-in schedules</CardTitle>
        </CardHeader>
        <CardContent className="divide-y divide-border">
          {JOBS.map((job) => {
            const schedule = overview.automation[job.id];
            return (
              <div
                key={job.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">{job.title}</span>
                    <Badge tone="idle">
                      {schedule.surface ?? 'Unconfigured'}
                    </Badge>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {schedule.schedule}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      aria-label={`Enable ${job.title}`}
                      checked={schedule.enabled}
                      disabled={busy !== null || !schedule.configured}
                      onChange={(event) =>
                        void change(job, event.target.checked)
                      }
                      className="size-4 accent-primary"
                    />
                    Enabled
                  </label>
                  {schedule.canTrigger && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`Run ${job.title} now`}
                      disabled={busy !== null}
                      onClick={() => void change(job)}
                    >
                      {busy === `run-${job.id}` ? 'Starting…' : 'Run now'}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="text-sm text-success">
          {message}
        </p>
      )}
    </>
  );
}

function RecentRuns({
  onNavigate,
}: {
  readonly onNavigate: (path: string) => void;
}) {
  const { threads, web } = useSessionSnapshot();
  const runs = threads
    .filter(
      (thread) =>
        thread.automationId ||
        JOBS.some((job) => job.profile === thread.profile),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 12);

  return (
    <section className="space-y-2">
      <h2 className="text-base font-medium">Recent runs</h2>
      {web === 'failed' && (
        <p role="alert" className="text-sm text-muted-foreground">
          Could not refresh runs. Retrying…
        </p>
      )}
      {runs.length > 0 ? (
        <SessionList
          label="Recent automation runs"
          threads={runs}
          onNavigate={onNavigate}
        />
      ) : web === 'loading' ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading runs…
        </p>
      ) : web === 'ready' ? (
        <p className="text-sm text-muted-foreground">No runs yet.</p>
      ) : null}
    </section>
  );
}
