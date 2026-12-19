import { CalendarClock, History, Pencil, Play, Plus, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { Octopus } from '../../components/identity.tsx';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent } from '../../ui/card.tsx';
import { EmptyState } from '../../ui/empty-state.tsx';
import { ErrorState } from '../../ui/error-state.tsx';
import { Page, PageHeader } from '../../ui/page.tsx';
import { Tabs } from '../../ui/tabs.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { AgentMark } from './agent-mark.tsx';
import { AutomationEditor } from './automation-editor.tsx';
import { SessionList } from './inventory.tsx';
import { isAutomationThread } from './lib/admin.ts';
import { ApiError, api } from './lib/api.ts';
import {
  describeSchedule,
  nextRunDay,
  useAutomations,
  useScheduleClock,
} from './lib/automations.ts';
import { useSessionSnapshot } from './lib/sessions-store.ts';
import type {
  AutomationCatalogue,
  ScheduledAutomation,
  Thread,
} from './lib/types.ts';

type Navigate = { readonly onNavigate: (path: string) => void };

export function AgentSurfaces({
  current,
  onNavigate,
  canSchedule = true,
}: Navigate & {
  current: 'roster' | 'teams' | 'automations';
  canSchedule?: boolean;
}) {
  return (
    <Tabs
      label="Agent surfaces"
      current={current}
      items={[
        { id: 'roster', label: 'Agent Builder' },
        { id: 'teams', label: 'Team Builder' },
        ...(canSchedule ? [{ id: 'automations', label: 'Automations' }] : []),
      ]}
      onSelect={(id) => {
        onNavigate(
          id === 'teams'
            ? '/agents?section=teams'
            : id === 'roster'
              ? '/agents'
              : '/mate/automations',
        );
      }}
    />
  );
}

export function AutomationsScreen({
  admin,
  editor,
  initialProfile = '',
  onNavigate,
}: Navigate & {
  readonly admin: boolean;
  readonly editor?: string;
  readonly initialProfile?: string;
}) {
  const { me } = useSessionSnapshot();
  const { catalogue, error, load } = useAutomations(admin);
  return (
    <Page width="reading">
      {admin && me?.canManageAgents && me.person.admin && (
        <AgentSurfaces current="automations" onNavigate={onNavigate} />
      )}
      <PageHeader
        eyebrow="Agents"
        title={
          !editor
            ? 'Automations'
            : editor === 'new'
              ? 'New Automation'
              : 'Edit Automation'
        }
        description={
          editor
            ? 'Each run starts a fresh session with this prompt.'
            : 'Schedule work for your agents and follow each run in chat.'
        }
        actions={
          admin && !editor && (catalogue || me?.person.superAdmin) ? (
            <div className="flex flex-wrap gap-2">
              {me?.person.superAdmin && (
                <Button onClick={() => onNavigate('/mate/workflows')}>
                  Workflows
                </Button>
              )}
              {catalogue && (
                <Button onClick={() => onNavigate('/mate/automations/new')}>
                  <Plus aria-hidden="true" />
                  New Automation
                </Button>
              )}
            </div>
          ) : undefined
        }
      />
      {!admin || (error instanceof ApiError && error.status === 403) ? (
        <ErrorState
          title="Crew admin access required"
          message="Only Crew admins can manage automations."
        />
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
          initialProfile={initialProfile}
          onNavigate={onNavigate}
        />
      ) : (
        <RunBoard
          automations={catalogue.automations}
          profileSprites={catalogue.profileSprites}
          onNavigate={onNavigate}
        />
      )}
    </Page>
  );
}

function active(thread: Thread) {
  return thread.state === 'running' || thread.state === 'queued';
}

function RunBoard({
  automations,
  profileSprites,
  onNavigate,
}: Navigate & {
  readonly automations: readonly ScheduledAutomation[];
  readonly profileSprites?: AutomationCatalogue['profileSprites'];
}) {
  const { threads, web } = useSessionSnapshot();
  const [selected, setSelected] = useState<ScheduledAutomation | null>(null);
  const [live, setLive] = useState(false);
  const [limit, setLimit] = useState(12);
  const history = useRef<HTMLElement>(null);
  const runs = threads
    .filter(isAutomationThread)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const scoped = selected
    ? runs.filter((run) => run.automationId === selected.id)
    : runs;
  const current = scoped.filter(active);
  const visible = live ? current : scoped;
  const titles = new Map(automations.map(({ id, title }) => [id, title]));

  function showRuns(schedule: ScheduledAutomation | null) {
    setSelected(schedule);
    setLive(false);
    setLimit(12);
    history.current?.focus({ preventScroll: true });
    history.current?.scrollIntoView?.({ block: 'start' });
  }

  return (
    <div className="grid min-w-0 items-start gap-6 lg:grid-cols-2">
      <SavedSchedules
        profileSprites={profileSprites}
        automations={automations}
        runs={runs}
        onNavigate={onNavigate}
        selected={selected}
        onSelect={showRuns}
      />
      <section
        ref={history}
        tabIndex={-1}
        className="min-w-0 scroll-mt-20 space-y-3 outline-none"
      >
        <div className="flex min-h-8 items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Recent runs</h2>
          <Button
            size="sm"
            variant={live ? 'secondary' : 'ghost'}
            aria-label="In progress"
            aria-pressed={live}
            onClick={() => {
              setLive(!live);
              setLimit(12);
            }}
          >
            <Dot
              className={
                current.length ? 'text-status-live' : 'text-muted-foreground'
              }
              pulse={current.length > 0}
            />
            In progress · {current.length}
          </Button>
        </div>
        {selected && (
          <Button
            variant="outline"
            size="sm"
            className="max-w-full"
            aria-label="Show all schedules"
            onClick={() => showRuns(null)}
          >
            <span className="truncate">{selected.title}</span>
            <X aria-hidden="true" />
          </Button>
        )}
        {web === 'failed' && (
          <p role="alert" className="text-sm text-muted-foreground">
            Could not refresh runs. Retrying…
          </p>
        )}
        {web === 'refused' && <p role="alert">Sign in to see runs.</p>}
        {visible.length ? (
          <SessionList
            label="Recent automation runs"
            threads={visible.slice(0, limit)}
            onNavigate={onNavigate}
            scheduleTitles={titles}
          />
        ) : web === 'loading' ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading runs…
          </p>
        ) : (
          web === 'ready' && (
            <EmptyState
              icon={<Octopus />}
              title={live ? 'Nothing in progress' : 'No runs yet'}
            >
              {live
                ? 'Turn off the filter to see past sessions.'
                : 'Scheduled and manual runs appear here. Open a run to read the reply.'}
            </EmptyState>
          )
        )}
        {visible.length > limit && (
          <Button
            variant="outline"
            className="w-full"
            onClick={() => setLimit(limit + 12)}
          >
            Show older runs
          </Button>
        )}
      </section>
    </div>
  );
}

function SavedSchedules({
  automations,
  profileSprites,
  runs,
  selected,
  onSelect,
  onNavigate,
}: Navigate & {
  readonly automations: readonly ScheduledAutomation[];
  readonly profileSprites?: AutomationCatalogue['profileSprites'];
  readonly runs: readonly Thread[];
  readonly selected: ScheduledAutomation | null;
  readonly onSelect: (schedule: ScheduledAutomation | null) => void;
}) {
  const [running, setRunning] = useState<string | null>(null);
  const [runError, setRunError] = useState<{
    id: string;
    message: string;
  } | null>(null);
  const now = useScheduleClock();

  async function run(id: string) {
    setRunning(id);
    setRunError(null);
    try {
      const result = await api.runAutomation(id);
      if (!result.started)
        throw new Error('This run did not start. Try again.');
      onNavigate(`/mate/${encodeURIComponent(result.threadId)}`);
    } catch (err) {
      setRunError({
        id,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRunning(null);
    }
  }

  return (
    <section className="min-w-0 space-y-3">
      <div className="flex min-h-8 items-center gap-2">
        <h2 className="text-base font-semibold">Your schedules</h2>
        <Badge tone="idle">{automations.length}</Badge>
        <Button
          variant="outline"
          size="sm"
          className="ml-auto lg:hidden"
          onClick={() => onSelect(null)}
        >
          <History aria-hidden="true" />
          Recent runs
        </Button>
      </div>
      {!automations.length && (
        <EmptyState icon={<CalendarClock />} title="No saved schedules yet">
          Start with a daily brief or a weekly recap. You can keep it paused
          while you try a manual run.
        </EmptyState>
      )}
      {automations.map((automation) => {
        const { id, title, enabled, profile, schedule } = automation;
        const latest = runs.find((run) => run.automationId === id);
        const inFlight = runs.find(
          (run) => run.automationId === id && active(run),
        );
        const next = enabled && nextRunDay(schedule, now);
        return (
          <Card
            key={id}
            className={
              selected === automation ? 'border-brand/60 bg-brand/5' : undefined
            }
          >
            <CardContent className="space-y-3">
              <div className="group flex items-start gap-3">
                <AgentMark
                  name={profile}
                  sprite={profileSprites?.[profile]}
                  live={!!inFlight}
                  className="size-11"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="[overflow-wrap:anywhere] text-sm font-semibold">
                      {title}
                    </h3>
                    <Badge tone={enabled ? 'success' : 'idle'}>
                      {enabled ? 'Enabled' : 'Paused'}
                    </Badge>
                  </div>
                  <p
                    title={automation.identityEmail}
                    className="mt-0.5 truncate text-xs text-muted-foreground"
                  >
                    {profile}
                    {automation.identityEmail &&
                      ` · ${automation.identityEmail}`}
                  </p>
                </div>
              </div>
              <p className="line-clamp-2 break-words text-sm">
                {automation.prompt}
              </p>
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <CalendarClock
                  aria-hidden="true"
                  className="size-4 text-primary"
                />
                <span className="break-words">
                  {describeSchedule(schedule)}
                </span>
                {next && (
                  <span className="font-medium text-primary">Next: {next}</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1 border-t pt-2">
                <Button
                  size="sm"
                  variant="ghost"
                  className="mr-auto -ml-2 text-primary"
                  aria-pressed={selected === automation}
                  aria-label={`Show runs for ${title}`}
                  onClick={() =>
                    onSelect(selected === automation ? null : automation)
                  }
                >
                  <History aria-hidden="true" />
                  Runs
                  {inFlight
                    ? inFlight.state === 'queued'
                      ? '· Queued'
                      : '· Running'
                    : latest && (
                        <>
                          {' '}
                          · <Timestamp at={latest.updatedAt} />
                        </>
                      )}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Edit ${title}`}
                  onClick={() =>
                    onNavigate(`/mate/automations/${encodeURIComponent(id)}`)
                  }
                >
                  <Pencil aria-hidden="true" />
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`Run ${title} now`}
                  disabled={running !== null}
                  onClick={() => void run(id)}
                >
                  <Play aria-hidden="true" />
                  {running === id ? 'Starting…' : 'Run now'}
                </Button>
              </div>
              {runError?.id === id && (
                <p role="alert" className="text-sm text-destructive">
                  {runError.message}
                </p>
              )}
            </CardContent>
          </Card>
        );
      })}
    </section>
  );
}
