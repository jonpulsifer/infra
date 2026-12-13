import { useState } from 'react';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card.tsx';
import { ErrorState } from '../../ui/error-state.tsx';
import { Page, PageHeader } from '../../ui/page.tsx';
import { AutomationEditor } from './automation-editor.tsx';
import { SessionList } from './inventory.tsx';
import { isAutomationThread } from './lib/admin.ts';
import { ApiError, api } from './lib/api.ts';
import { describeSchedule, useAutomations } from './lib/automations.ts';
import { useSessionSnapshot } from './lib/sessions-store.ts';
import type { ScheduledAutomation } from './lib/types.ts';

export function AutomationsScreen({
  admin,
  editor,
  onNavigate,
}: {
  readonly admin: boolean;
  readonly editor?: string;
  readonly onNavigate: (path: string) => void;
}) {
  const { catalogue, error, load } = useAutomations(admin);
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
          admin && catalogue && !editor ? (
            <Button onClick={() => onNavigate('/mate/automations/new')}>
              New Automation
            </Button>
          ) : undefined
        }
      />
      {!admin || (error instanceof ApiError && error.status === 403) ? (
        <AdminRequired />
      ) : error ? (
        <ErrorState
          title="Could not load automations"
          message={error.message}
          onRetry={() => void load()}
        />
      ) : !catalogue ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading automations…
        </p>
      ) : editor ? (
        <AutomationEditor
          catalogue={catalogue}
          id={editor === 'new' ? undefined : editor}
          onNavigate={onNavigate}
        />
      ) : (
        <>
          <SavedSchedules
            automations={catalogue.automations}
            onNavigate={onNavigate}
          />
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
  automations,
  onNavigate,
}: {
  readonly automations: readonly ScheduledAutomation[];
  readonly onNavigate: (path: string) => void;
}) {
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
        {automations.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No saved schedules yet.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {automations.map((automation) => (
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
                    {automation.identityEmail ? (
                      <>
                        {' '}
                        ·{' '}
                        <span className="font-mono">
                          {automation.identityEmail}
                        </span>
                      </>
                    ) : null}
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

function RecentRuns({
  onNavigate,
}: {
  readonly onNavigate: (path: string) => void;
}) {
  const { threads, web } = useSessionSnapshot();
  const runs = threads
    .filter(isAutomationThread)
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
