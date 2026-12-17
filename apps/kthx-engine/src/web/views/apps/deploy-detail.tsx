import {
  ArrowLeft,
  Ban,
  ChevronRight,
  ExternalLink,
  FileText,
  RefreshCw,
  Rocket,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  type DeployPhase,
  type DeployView,
  isInFlight,
  type SourceView,
  type StepStatus,
} from '../../../commands/views.ts';
import { BUILD_ADAPTER, runnerLabel } from '../../client/build-adapters.ts';
import { command, type InputOf } from '../../client.ts';
import { DiagnosisPanel, DriftPanel } from '../../components/diagnosis.tsx';
import { EvidenceResults } from '../../components/evidence-results.tsx';
import { LogPane, Notice } from '../../components/log-pane.tsx';
import {
  type Stage as ProgressStage,
  StageProgress,
} from '../../components/progress.tsx';
import { BuildProof } from '../../components/release-flow.tsx';
import { flyover } from '../../components/roflcopter.tsx';
import { formatDuration, RunningTime } from '../../components/running-time.tsx';
import { PhasePill, StepGlyph, statusWord } from '../../components/status.tsx';
import { consolePath } from '../../impersonation.ts';
import { subscribeAttempt } from '../../stream-client.ts';
import { ATTEMPT_LOG_TEXT_PATH } from '../../stream-path.ts';
import {
  Plan,
  PlanAction,
  PlanContent,
  PlanHeader,
  PlanTitle,
  PlanTrigger,
} from '../../ui/ai-elements/plan.tsx';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, CardTitle, Eyebrow } from '../../ui/card.tsx';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../../ui/collapsible.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import { Logo } from '../../ui/logo.tsx';
import { Page } from '../../ui/page.tsx';
import { Tabs } from '../../ui/tabs.tsx';
import { notify } from '../../ui/toast.tsx';
import { cn, normaliseUrl } from '../../ui/utils.ts';
import { askMateHref } from '../mate/lib/links.ts';
import { DetailSkeleton, ScreenFailure, ScreenNotFound } from '../screen.tsx';
import {
  buildWord,
  Compare,
  DeliveryFlow,
  lastRelease,
  ReleaseHistory,
  type Rollback,
  targetLabel,
} from './delivery.tsx';

export interface AttemptActions {
  readonly onRedeploy?: () => void;
  readonly onRollback?: Rollback;
  readonly onDeployBuild?: () => void;
  readonly onCancel?: () => void;
  readonly onCancelDeploy?: () => void;
  readonly cancelRequested?: boolean;
  readonly busy?: 'redeploy' | 'rollback' | 'deploy' | 'cancel' | null;
}

export function DeployDetail({
  view,
  actions = {},
  onNavigate,
  deployId = null,
  release = false,
}: {
  view: DeployView;
  actions?: AttemptActions;
  onNavigate?: (path: string) => void;
  deployId?: number | null;
  release?: boolean;
}) {
  const [tab, select] = useState('Timeline');
  const build = view.id === null;
  const live = lastRelease(view);
  const current = view.revisions?.find((r) => r.id === view.id);
  const busy = actions.busy != null;
  const moving = build
    ? view.build?.status === 'running' || view.build?.status === 'waiting'
    : isInFlight(view.phase);
  const compare =
    release || current?.id === live?.id
      ? view.revisions?.find((r) => r.phase === 'LIVE' && r.id !== live?.id)
      : current;
  const title = release
    ? 'Live release'
    : build
      ? `Build #${view.buildId}`
      : `Deploy #${view.id}`;
  const path = build
    ? `/builds/${view.buildId}`
    : `/deploys/${view.id}${release ? '/release' : ''}`;
  const url = live?.url ?? (view.urlLive && !view.superseded ? view.url : null);
  const focus =
    release && live ? `release from deploy ${live.id}` : attemptName(view);
  return (
    <Page className="@container max-w-[1220px]">
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <a
          href={`#/apps/${view.appId}`}
          className="font-medium text-foreground hover:text-brand"
        >
          {view.app}
        </a>{' '}
        / {view.component} / {focus}
        {onNavigate ? (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            onClick={() =>
              onNavigate(
                askMateHref(`Inspect ${focus} for ${view.app}.`, {
                  space: 'ops',
                  profile: 'operator',
                  context: [
                    view.component,
                    view.target,
                    view.phase,
                    sourceRef(view.source),
                    view.url,
                  ]
                    .filter(Boolean)
                    .join(' · '),
                }),
              )
            }
          >
            Ask Crew
          </Button>
        ) : null}
      </div>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
            {build ? (
              <Badge
                tone={
                  moving
                    ? 'warning'
                    : view.build?.status === 'failed'
                      ? 'destructive'
                      : 'success'
                }
              >
                <StepGlyph status={view.build?.status ?? 'done'} />
                {buildWord(view)}
              </Badge>
            ) : release ? (
              <Badge
                tone={
                  !live
                    ? 'idle'
                    : live.faulty || live.drifted || live.orphaned
                      ? 'destructive'
                      : 'success'
                }
              >
                {!live
                  ? 'No release'
                  : live.orphaned
                    ? 'Detached'
                    : live.faulty
                      ? 'Faulty'
                      : live.drifted
                        ? 'Drift detected'
                        : `Deploy #${live.id}`}
              </Badge>
            ) : (
              <PhasePill
                phase={view.phase}
                faulty={!!view.faultyAt}
                superseded={view.superseded}
              >
                {view.phaseWord}
              </PhasePill>
            )}
            {typeof window !== 'undefined' && window.location?.href ? (
              <CopyButton
                label="view link"
                value={`${window.location.href.split('#')[0]}#${path}`}
              />
            ) : null}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            {build ? <Builder view={view} /> : targetLabel(view.target)}
            {!release ? (
              <>
                {!build && view.superseded ? (
                  <span>replaced by a newer release</span>
                ) : null}
                <span>·</span>
                {moving ? (
                  <RunningTime since={view.at} active />
                ) : build && view.build?.duration ? (
                  duration(view.build.duration)
                ) : (
                  view.when
                )}
                {build && view.build?.runUrl ? (
                  <RunLink url={view.build.runUrl} />
                ) : null}
                {!build ? (
                  <a
                    className="text-brand hover:underline"
                    href={`#/builds/${view.buildId}`}
                  >
                    Build #{view.buildId}
                  </a>
                ) : null}
              </>
            ) : null}
            {!build && url ? (
              <a
                href={normaliseUrl(url)}
                className="break-all text-brand hover:underline"
              >
                {live ? 'Last live endpoint' : 'Serving'} · {url}
              </a>
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {live && compare ? (
            <Compare
              key={`${live.id}:${compare.id}`}
              from={compare.id > live.id ? compare : live}
              to={compare.id > live.id ? live : compare}
              rollback={actions.onRollback}
              busy={busy}
            />
          ) : null}
          {!release ? <Actions view={view} actions={actions} /> : null}
        </div>
      </header>
      <DeliveryFlow
        view={view}
        deployId={deployId}
        release={release}
        select={select}
      />
      {release ? (
        <ReleaseHistory view={view} rollback={actions.onRollback} busy={busy} />
      ) : (
        <>
          {view.diagnosis ? (
            <DiagnosisPanel
              diagnosis={view.diagnosis}
              previousReleaseServing={view.previousReleaseServing}
              url={url ?? view.url}
            />
          ) : null}
          {view.drift && !view.faultyAt ? (
            <DriftPanel
              drift={view.drift}
              url={view.url}
              {...(actions.onRedeploy
                ? { onRedeploy: actions.onRedeploy }
                : {})}
              busy={actions.busy === 'redeploy'}
            />
          ) : null}
          <div className="grid items-start gap-4 @3xl:grid-cols-[minmax(0,1.9fr)_minmax(260px,1fr)]">
            <Card className="min-w-0 gap-0 overflow-hidden py-0">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b p-4">
                <CardTitle>{build ? 'Build steps' : 'Rollout'}</CardTitle>
                <Tabs
                  label={build ? 'Build evidence' : 'Deploy evidence'}
                  items={(build
                    ? ['Timeline', 'Logs']
                    : ['Timeline', 'Resources', 'Events']
                  ).map((id) => ({ id, label: id }))}
                  variant="pill"
                  current={tab}
                  onSelect={select}
                />
              </div>
              {build ? (
                <BuildInspection view={view} tab={tab} select={select} />
              ) : (
                <DeployInspection view={view} tab={tab} select={select} />
              )}
            </Card>
            <Provenance view={view} onNavigate={onNavigate} />
          </div>
        </>
      )}
    </Page>
  );
}

function duration(text: string) {
  const seconds = /^(\d+)s$/.exec(text)?.[1];
  return seconds && Number(seconds) >= 60
    ? `${Math.floor(Number(seconds) / 60)}m ${Number(seconds) % 60}s`
    : text;
}

function BuildInspection({
  view,
  tab,
  select,
}: {
  view: DeployView;
  tab: string;
  select: (tab: string) => void;
}) {
  const build = view.build;
  if (tab === 'Source' || tab === 'Artifact')
    return (
      <div className="space-y-4 p-4">
        <CardTitle>{tab}</CardTitle>
        {tab === 'Source' ? (
          <SourceFacts source={view.source} />
        ) : (
          <>
            <Fact label="Artifact digest" value={view.artifactDigest} copy />
            {view.evidence ? (
              <BuildProof
                id={view.buildId}
                runner={
                  build ? runnerLabel(build.runner, build.runnerAdapter) : null
                }
                commit={view.commit}
                artifactDigest={view.artifactDigest}
                evidence={view.evidence}
              />
            ) : null}
          </>
        )}
        <Button size="sm" variant="outline" onClick={() => select('Timeline')}>
          Back to timeline
        </Button>
      </div>
    );
  if (!build) return <BuildDrawer view={view} />;
  if (tab === 'Logs')
    return (
      <div className="p-4">
        <BuildOutput view={view} expanded />
      </div>
    );
  const total = Math.max(
    1,
    ...(build.stepTimes ?? []).map((t) => t.endMs ?? t.startMs),
  );
  return (
    <>
      <div className="flex justify-between gap-2 px-4 py-3 text-xs text-muted-foreground">
        <span>
          {build.steps.filter((s) => s.status === 'done').length} /{' '}
          {build.steps.length} steps complete
        </span>
        <span>{build.duration && duration(build.duration)}</span>
      </div>
      {build.steps.map((step, i) => {
        const time = build.stepTimes?.[i];
        const label = step.name.replace(/^(?:build \/ )+/i, '');
        return (
          <details key={step.name} className="group border-t">
            <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm hover:bg-muted">
              <ChevronRight className="size-3 shrink-0 transition-transform group-open:rotate-90" />
              <StepGlyph status={step.status} />
              <span className="min-w-0 flex-1 break-words">{label}</span>
              {time ? (
                <span className="relative hidden h-1.5 w-1/3 rounded bg-muted @lg:block">
                  <span
                    className={cn(
                      'absolute -top-0.5 h-2.5 min-w-1 rounded-sm',
                      step.status === 'failed'
                        ? 'bg-destructive'
                        : step.status === 'running'
                          ? 'bg-status-building'
                          : 'bg-status-live/80',
                    )}
                    style={{
                      left: `${(100 * time.startMs) / total}%`,
                      width: `${(100 * Math.max(0, (time.endMs ?? time.startMs) - time.startMs)) / total}%`,
                    }}
                  />
                </span>
              ) : null}
              <span className="w-16 text-right font-mono text-xs text-muted-foreground">
                {step.detail?.match(/^\d+(\.\d+)?s$/)?.[0] ??
                  statusWord(step.status)}
              </span>
            </summary>
            <div className="space-y-1 bg-muted/40 px-6 py-3 text-xs text-muted-foreground">
              <p className="break-all">
                {step.name} · {statusWord(step.status)}
              </p>
              {time ? <p>Started at +{formatDuration(time.startMs)}</p> : null}
              {step.detail ? <p className="break-all">{step.detail}</p> : null}
            </div>
          </details>
        );
      })}
      {build.status === 'failed' || !build.log ? (
        <div className="p-4">
          <BuildOutput view={view} />
        </div>
      ) : null}
    </>
  );
}

function DeployInspection({
  view,
  tab,
  select,
}: {
  view: DeployView;
  tab: string;
  select: (tab: string) => void;
}) {
  if (tab === 'Events')
    return (
      <div className="space-y-2 p-4">
        <DeployOutput view={view} />
      </div>
    );
  if (tab === 'Resources')
    return view.resources.length ? (
      <EvidenceResults
        title={`Resources on ${view.target}`}
        suites={[{ name: 'Resources', items: view.resources }]}
      />
    ) : (
      <p className="p-4 text-sm text-muted-foreground">
        The controller has not reported any resources for this deploy.
      </p>
    );
  return (
    <div className="flex min-w-0 flex-col gap-4 p-4">
      <p className="break-words text-sm">{view.headline}</p>
      <StageProgress stages={stagesOf(view)} />
      {view.timeline?.length ? (
        <ol className="divide-y">
          {view.timeline.map((event) => (
            <li
              key={event.id}
              className="flex items-center justify-between gap-2 py-3 text-sm"
            >
              <span className="capitalize">{event.phase.toLowerCase()}</span>
              <time
                title={event.at}
                className="font-mono text-xs text-muted-foreground"
              >
                +{formatDuration(Date.parse(event.at) - Date.parse(view.at))}
              </time>
            </li>
          ))}
        </ol>
      ) : null}
      {view.resources.length ? (
        <button
          type="button"
          className="text-left text-xs text-brand hover:underline"
          onClick={() => select('Resources')}
        >
          Resources on {view.target} · {view.resources.length}{' '}
          {view.resources.length === 1 ? 'resource' : 'resources'}
        </button>
      ) : null}
      <BuildDrawer view={view} />
      <DeployDrawer view={view} />
    </div>
  );
}

function Builder({ view }: { view: DeployView }) {
  const build = view.build;
  if (build === null) return <>none · extracted</>;

  const platform =
    build.runnerAdapter === null
      ? undefined
      : BUILD_ADAPTER[build.runnerAdapter];

  return (
    <span className="flex items-center gap-1.5">
      {platform ? <Logo name={platform.logo} className="size-3.5" /> : null}
      <span>{runnerLabel(build.runner, build.runnerAdapter)}</span>
    </span>
  );
}

function attemptName(view: DeployView): string {
  return view.id === null ? `build ${view.buildId}` : `deploy ${view.id}`;
}

function sourceRef(source: SourceView): string {
  return source.kind === 'repo'
    ? shorten(source.commit)
    : `archive ${shorten(source.digest)}`;
}

function shorten(ref: string): string {
  const bare = ref.startsWith('sha256:') ? ref.slice('sha256:'.length) : ref;
  return bare.length > 12 ? bare.slice(0, 12) : bare;
}

function stagesOf(view: DeployView): readonly ProgressStage[] {
  const build = view.build;

  const deployStatus: StepStatus =
    view.id === null
      ? 'waiting'
      : view.phase === 'LIVE'
        ? 'done'
        : view.phase === 'FAILED'
          ? 'failed'
          : view.phase === 'PENDING'
            ? 'waiting'
            : 'running';

  return [
    {
      name: 'Source',
      status: 'done',
      detail: sourceRef(view.source),
    },
    build === null
      ? { name: 'Build', status: 'done', detail: 'extracted' }
      : {
          name: 'Build',
          status: build.status,
          ...(build.duration === undefined ? {} : { detail: build.duration }),
        },
    {
      name: 'Deploy',
      status: deployStatus,
      detail:
        view.id !== null && isInFlight(view.phase) && view.expectedDuration
          ? `usually about ${formatDuration(view.expectedDuration.p90Ms)}, from ${view.expectedDuration.samples} deploys`
          : view.target,
    },
    view.faultyAt !== undefined
      ? { name: 'Live', status: 'failed', detail: 'faulty' }
      : view.superseded === true
        ? { name: 'Live', status: 'done', detail: 'superseded' }
        : view.urlLive
          ? { name: 'Live', status: 'done', detail: 'serving' }
          : view.previousReleaseServing
            ? { name: 'Live', status: 'waiting', detail: 'previous release' }
            : {
                name: 'Live',
                status: view.phase === 'FAILED' ? 'failed' : 'waiting',
              },
  ];
}

function Actions({
  view,
  actions,
}: {
  view: DeployView;
  actions: AttemptActions;
}) {
  const {
    onRedeploy,

    onDeployBuild,
    onCancel,
    onCancelDeploy,
    cancelRequested,
    busy,
  } = actions;
  const buttons = [];

  const nothingToPlace =
    view.artifactDigest === null && view.build?.status === 'failed';

  if (view.id === null && onDeployBuild && !nothingToPlace) {
    const placeable = view.artifactDigest !== null;
    buttons.push(
      <Button
        key="deploy"
        size="sm"
        onClick={onDeployBuild}
        disabled={!placeable || (busy !== null && busy !== undefined)}
        title={placeable ? undefined : 'Available once an artifact exists'}
      >
        <Rocket aria-hidden="true" className="size-3.5" />
        {busy === 'deploy' ? 'Deploying…' : 'Deploy this build'}
      </Button>,
    );
  }

  if (onRedeploy) {
    buttons.push(
      <Button
        key="redeploy"
        variant="outline"
        size="sm"
        onClick={onRedeploy}
        disabled={busy !== null && busy !== undefined}
      >
        <RefreshCw
          aria-hidden="true"
          className={cn('size-3.5', busy === 'redeploy' && 'animate-spin')}
        />
        {busy === 'redeploy'
          ? view.build?.status === 'failed'
            ? 'Building…'
            : 'Redeploying…'
          : view.build?.status === 'failed'
            ? 'Build again'
            : 'Redeploy'}
      </Button>,
    );
  }

  if (
    onCancel &&
    (view.build?.status === 'waiting' || view.build?.status === 'running')
  ) {
    const requested =
      cancelRequested === true && view.build?.status === 'running';
    buttons.push(
      <Button
        key="cancel"
        variant="outline"
        size="sm"
        onClick={onCancel}
        disabled={requested || (busy !== null && busy !== undefined)}
        title={
          requested
            ? 'Cancel requested; the route reports the verdict'
            : undefined
        }
      >
        <Ban aria-hidden="true" className="size-3.5" />
        {requested || busy === 'cancel' ? 'Cancelling…' : 'Cancel build'}
      </Button>,
    );
  }

  if (onCancelDeploy && view.id !== null && isInFlight(view.phase)) {
    const requested = view.cancelRequestedBy !== undefined;
    buttons.push(
      <Button
        key="cancel-deploy"
        variant="outline"
        size="sm"
        onClick={onCancelDeploy}
        disabled={requested || (busy !== null && busy !== undefined)}
        title={
          requested
            ? `Cancel requested by ${view.cancelRequestedBy}`
            : undefined
        }
      >
        <Ban aria-hidden="true" className="size-3.5" />
        {requested || busy === 'cancel' ? 'Cancelling…' : 'Cancel deploy'}
      </Button>,
    );
  }

  if (buttons.length === 0) return null;
  return <div className="flex flex-wrap gap-2 self-start">{buttons}</div>;
}

function SourceFacts({ source }: { source: SourceView }) {
  return (
    <>
      {source.kind === 'repo' ? (
        <>
          <Fact label="Repository" value={source.repo} />
          <Fact
            label="Commit"
            value={source.commit}
            note={source.commitMessage ?? undefined}
            copy
          />
          {source.commitAuthor ? (
            <Fact
              label="Author"
              value={source.commitAuthor}
              note={source.commitAuthoredAt ?? undefined}
            />
          ) : null}
        </>
      ) : (
        <>
          <Fact
            label="Uploaded archive"
            value={source.digest}
            note={
              source.extracted
                ? 'finished output — recorded as-is, never built'
                : 'source — built through the same pipeline as a repo'
            }
          />
          <Fact label="Bundle location" value={source.location} />
        </>
      )}
      <Fact label="Scope" value={source.subpath} />
    </>
  );
}
function Provenance({
  view,
  onNavigate,
}: {
  view: DeployView;
  onNavigate?: (path: string) => void;
}) {
  const build = view.id === null;
  return (
    <Card className="min-w-0 gap-0 py-0">
      <CardTitle className="border-b p-4">
        {build ? 'Build details' : 'Deployment inputs'}
      </CardTitle>
      <div className="grid gap-3 p-4">
        {!build ? (
          <>
            <Eyebrow>Builder</Eyebrow>
            <div className="-mt-2 text-sm">
              <Builder view={view} />
            </div>
            <Fact label="Requested by" value={view.requestedBy ?? null} />
          </>
        ) : null}
        <Fact label="Created" value={view.at} />
        <SourceFacts source={view.source} />
        <Fact label="Artifact" value={view.artifactDigest} copy />
        {!build ? (
          <Fact label="Config version" value={view.configVersion} copy />
        ) : null}
        {view.previousDeployId !== null && onNavigate ? (
          <button
            type="button"
            onClick={() => onNavigate(`/deploys/${view.previousDeployId}`)}
            className="flex items-center gap-1 text-xs text-brand hover:underline"
          >
            <ArrowLeft className="size-3" />
            Previous attempt · Deploy #{view.previousDeployId}
          </button>
        ) : null}
      </div>
    </Card>
  );
}

function Fact({
  label,
  value,
  note,
  copy = false,
}: {
  label: string;
  value: string | null;
  note?: string;
  copy?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <Eyebrow>{label}</Eyebrow>
      <span className="flex min-w-0 items-center gap-1">
        <span
          className={cn(
            'truncate font-mono text-xs',
            value === null ? 'text-muted-foreground' : 'text-muted-foreground',
          )}
          title={value ?? undefined}
        >
          {value ?? '—'}
        </span>
        {copy && value !== null ? (
          <CopyButton value={value} label={label.toLowerCase()} />
        ) : null}
      </span>
      {note ? (
        <span className="text-[11px] text-muted-foreground">{note}</span>
      ) : null}
    </div>
  );
}

function BuildDrawer({ view }: { view: DeployView }) {
  const build = view.build;
  const autoOpen = build?.status === 'failed' || build?.status === 'running';
  const [open, setOpen] = useState(autoOpen);
  const priorStatus = useRef(build?.status ?? null);

  useEffect(() => {
    const status = build?.status ?? null;
    if (priorStatus.current === status) return;
    priorStatus.current = status;
    setOpen(status !== null && status !== 'done');
  }, [build?.status]);

  if (build === null) {
    return (
      <Notice label="NO BUILD">
        This release delivers uploaded output, digested over the bundle exactly
        as it arrived. No builder was involved, so there is no build log.
      </Notice>
    );
  }

  return (
    <Stage
      ordinal="1"
      name="Build"
      status={build.status}
      word={statusWord(build.status)}
      note={build.duration ?? null}
      open={open}
      onOpenChange={setOpen}
    >
      <EvidenceResults
        title="Build checkpoints"
        suites={[{ name: 'Steps', items: build.steps }]}
      />
      <BuildOutput view={view} />
    </Stage>
  );
}

function Stage({
  ordinal,
  name,
  status,
  word,
  note,
  open,
  onOpenChange,
  children,
}: {
  ordinal: string;
  name: string;
  status: 'done' | 'running' | 'failed' | 'waiting';
  word: string;
  note: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <Plan
      open={open}
      onOpenChange={onOpenChange}
      isStreaming={status === 'running'}
    >
      <PlanHeader>
        <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-2.5 text-left text-xs font-semibold uppercase tracking-[0.07em] text-muted-foreground hover:text-foreground">
          <span className="font-mono text-[11px] text-muted-foreground">
            {ordinal}
          </span>
          <StepGlyph status={status} />
          <PlanTitle className="gap-1.5 text-xs uppercase tracking-[0.07em]">
            {name}
          </PlanTitle>
          <span>· {word}</span>
          {note ? (
            <span className="text-muted-foreground">· {note}</span>
          ) : null}
        </CollapsibleTrigger>
        <PlanAction>
          <PlanTrigger label={`Toggle ${name}`} />
        </PlanAction>
      </PlanHeader>
      <PlanContent className="flex flex-col gap-3">{children}</PlanContent>
    </Plan>
  );
}

function BuildOutput({
  view,
  expanded = false,
}: {
  view: DeployView;
  expanded?: boolean;
}) {
  const build = view.build;
  if (build === null) return null;
  if (build.log !== null) {
    return (
      <Transcript build={build} buildId={view.buildId} expanded={expanded} />
    );
  }

  if (build.fidelity === 'LIVE_STATUS') {
    return (
      <Notice label="LIVE_STATUS">
        {runnerLabel(build.runner, build.runnerAdapter)} reports step status
        live, but its log text only arrives when the build finishes. The
        checklist above is the live view
        {build.runUrl === null ? (
          '.'
        ) : (
          <>
            {' — '}
            <RunLink url={build.runUrl} inline />
            {' for the text as it is written.'}
          </>
        )}
      </Notice>
    );
  }

  return (
    <Notice label={build.fidelity}>
      {runnerLabel(build.runner, build.runnerAdapter)} releases its log when the
      build finishes.
      {build.runUrl === null ? null : (
        <>
          {' '}
          <RunLink url={build.runUrl} inline />
          {' to watch it there.'}
        </>
      )}
    </Notice>
  );
}

function Transcript({
  expanded,
  build,
  buildId,
}: {
  expanded: boolean;
  build: NonNullable<DeployView['build']>;
  buildId: number;
}) {
  const lines = build.log ?? [];
  const [open, setOpen] = useState(expanded || build.status === 'failed');
  const priorStatus = useRef(build.status);

  useEffect(() => {
    if (priorStatus.current === build.status) return;
    priorStatus.current = build.status;
    setOpen(expanded || build.status === 'failed');
  }, [build.status, expanded]);

  const clipped = build.logTotal > lines.length;

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col">
      <CollapsibleTrigger className="flex items-center gap-2 self-start text-[12.5px] text-muted-foreground hover:text-foreground">
        <ChevronRight
          aria-hidden="true"
          className={cn('size-3.5 transition-transform', open && 'rotate-90')}
        />
        {open ? 'Hide' : 'Show'}{' '}
        {build.runner === 'hosted'
          ? runnerLabel(build.runner, build.runnerAdapter)
          : build.runner}{' '}
        output
        <span className="text-muted-foreground">
          {clipped
            ? `· last ${lines.length} of ${build.logTotal} lines`
            : `· ${build.logTotal} lines`}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="flex flex-col gap-2 pt-2">
          <SearchLog lines={lines} follow={build.status === 'running'} />
          {clipped ? (
            <p className="text-[11.5px] text-muted-foreground">
              Only the tail is kept here — a failure is at the end of a log, and
              the full transcript stays on the runner.
            </p>
          ) : null}
          <div className="flex flex-wrap gap-4">
            <PlainTextLink buildId={buildId} />
            <RunLink url={build.runUrl} />
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function PlainTextLink({
  buildId,
  deployId,
}: {
  buildId: number;
  deployId?: number;
}) {
  const query = new URLSearchParams({ buildId: String(buildId) });
  if (deployId !== undefined) query.set('deployId', String(deployId));
  return (
    <a
      href={consolePath(`${ATTEMPT_LOG_TEXT_PATH}?${query}`)}
      target="_blank"
      rel="noreferrer noopener"
      className="inline-flex items-center gap-1 self-start text-[12.5px] font-medium text-accent-foreground hover:underline"
    >
      <FileText aria-hidden className="size-3" />
      Plain text
    </a>
  );
}

function RunLink({ url, inline }: { url: string | null; inline?: boolean }) {
  if (url === null) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer noopener"
      className={cn(
        'inline-flex items-center gap-1 font-medium text-accent-foreground hover:underline',
        inline ? '' : 'self-start text-[12.5px]',
      )}
    >
      Open the run
      <ExternalLink aria-hidden className="size-3" />
    </a>
  );
}

function SearchLog({
  lines,
  follow,
}: {
  lines: NonNullable<DeployView['deployLog']>;
  follow: boolean;
}) {
  const [filter, setFilter] = useState('');
  const term = filter.trim().toLowerCase();
  const matches = term
    ? lines.filter((l) => l.text.toLowerCase().includes(term))
    : lines;
  return (
    <>
      <input
        type="search"
        aria-label="Filter log lines"
        placeholder="Filter log lines…"
        className="w-full rounded-lg border bg-background px-3 py-2 text-sm"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />
      {matches.length ? (
        <LogPane lines={matches} follow={follow && !term} />
      ) : (
        <p className="text-sm">No matching lines.</p>
      )}
    </>
  );
}
function DeployOutput({ view }: { view: DeployView }) {
  return view.deployLog === null ? (
    <Notice label="LIVE_STATUS">
      The controller reports deploy status live; no text line has arrived yet.
    </Notice>
  ) : (
    <>
      <SearchLog lines={view.deployLog} follow={isInFlight(view.phase)} />
      <PlainTextLink buildId={view.buildId} deployId={view.id ?? undefined} />
    </>
  );
}
function DeployDrawer({ view }: { view: DeployView }) {
  const autoOpen = view.phase !== 'LIVE';
  const [open, setOpen] = useState(autoOpen);
  const priorPhase = useRef(view.phase);

  useEffect(() => {
    if (priorPhase.current === view.phase) return;
    priorPhase.current = view.phase;
    setOpen(view.phase !== 'LIVE');
  }, [view.phase]);

  return (
    <Stage
      ordinal="2"
      name="Deploy"
      status={
        view.phase === 'LIVE'
          ? 'done'
          : view.phase === 'FAILED'
            ? 'failed'
            : 'running'
      }
      word={view.phase.toLowerCase()}
      note={view.target}
      open={open}
      onOpenChange={setOpen}
    >
      <DeployOutput view={view} />
    </Stage>
  );
}

export function enteredLive(
  previous: DeployPhase | undefined,
  next: DeployPhase,
): boolean {
  return previous !== undefined && previous !== 'LIVE' && next === 'LIVE';
}

export function deployRequestOf(
  view: DeployView,
  act: 'build' | 'newest' = 'newest',
): InputOf<'deployApp'> {
  return {
    name: view.appId,
    component: view.componentId,
    ...(view.targetId === '' ? {} : { target: view.targetId }),
    ...(act === 'build' ? { buildId: view.buildId } : {}),
  };
}

export function DeployScreen({
  release = false,
  deployId,
  onNavigate,
  isAdmin = true,
}: {
  isAdmin?: boolean;
  deployId: string;
  release?: boolean;
  onNavigate: (path: string) => void;
}) {
  const [state, setState] = useState<
    | { type: 'loading' }
    | { type: 'not-found'; message: string }
    | { type: 'error'; message: string }
    | { type: 'success'; deploy: DeployView }
  >({ type: 'loading' });

  const [busy, setBusy] = useState<'redeploy' | 'rollback' | 'cancel' | null>(
    null,
  );
  const [reloadToken, setReloadToken] = useState(0);
  const priorPhase = useRef<DeployPhase | undefined>(undefined);

  useEffect(() => {
    let live = true;
    let stopStream: (() => void) | null = null;
    let poll: ReturnType<typeof setInterval> | undefined;
    let serial = 0;
    if (!deployId) {
      setState({ type: 'not-found', message: 'No Deploy ID specified' });
      return;
    }
    const parsedId = Number.parseInt(deployId, 10);
    if (Number.isNaN(parsedId)) {
      setState({
        type: 'not-found',
        message: `Invalid Deploy ID '${deployId}'`,
      });
      return;
    }
    command('getDeployDetail', { id: parsedId })
      .then((result) => {
        if (!live) return;
        if (result.ok) {
          setState({ type: 'success', deploy: result.value.deploy });
          priorPhase.current = result.value.deploy.phase;
          const refresh = () => {
            const ticket = ++serial;
            void command('getDeployDetail', { id: parsedId })
              .then((fresh) => {
                if (!live || ticket !== serial) return;
                if (!fresh.ok) {
                  setState({ type: 'error', message: fresh.failure.message });
                  return;
                }
                if (enteredLive(priorPhase.current, fresh.value.deploy.phase))
                  flyover();
                priorPhase.current = fresh.value.deploy.phase;
                setState({ type: 'success', deploy: fresh.value.deploy });
              })
              .catch(() => {
                if (live && ticket === serial)
                  setState({
                    type: 'error',
                    message: 'Could not refresh the rollout.',
                  });
              });
          };
          stopStream = subscribeAttempt(
            { buildId: result.value.deploy.buildId, deployId: parsedId },
            refresh,
          );
          poll = setInterval(() => {
            if (!document.hidden) refresh();
          }, 15000);
        } else {
          if (result.failure.code === 'NOT_FOUND') {
            setState({ type: 'not-found', message: result.failure.message });
          } else {
            setState({ type: 'error', message: result.failure.message });
          }
        }
      })
      .catch((e: unknown) => {
        if (!live) return;
        setState({
          type: 'error',
          message: e instanceof Error ? e.message : 'Server failure',
        });
      });
    return () => {
      live = false;
      clearInterval(poll);
      stopStream?.();
    };
  }, [deployId, reloadToken]);

  const handleRedeploy = async () => {
    if (state.type !== 'success') return;
    setBusy('redeploy');
    try {
      const result = await command('deployApp', deployRequestOf(state.deploy));
      if (result.ok) {
        onNavigate(
          result.value.deployId === null
            ? `/builds/${result.value.buildId}`
            : `/deploys/${result.value.deployId}`,
        );
      } else {
        notify({
          tone: 'destructive',
          title: 'Redeploy refused',
          detail: result.failure.message,
        });
      }
    } catch (e: unknown) {
      notify({
        tone: 'destructive',
        title: 'Redeploy failed',
        detail: e instanceof Error ? e.message : 'Server failure',
      });
    } finally {
      setBusy(null);
    }
  };

  const handleRollback = async (buildId: number) => {
    if (state.type !== 'success') return;
    const view = state.deploy;
    setBusy('rollback');
    try {
      const result = await command('rollbackDeploy', {
        componentId: view.componentId,
        targetId: view.targetId,
        buildId,
      });
      if (result.ok) {
        notify({
          tone: 'success',
          title: `Rollback to Build #${buildId} requested`,
          detail: `Deploy #${result.value.deployId} will report the rollout result.`,
        });
        onNavigate(`/deploys/${result.value.deployId}`);
      } else {
        notify({
          tone: 'destructive',
          title: 'Rollback refused',
          detail: result.failure.message,
        });
      }
    } catch (cause: unknown) {
      notify({
        tone: 'destructive',
        title: 'Rollback refused',
        detail: cause instanceof Error ? cause.message : 'Rollback failed',
      });
    } finally {
      setBusy(null);
    }
  };

  const handleCancel = async () => {
    if (state.type !== 'success' || state.deploy.id === null) return;
    setBusy('cancel');
    try {
      const result = await command('cancelDeploy', { id: state.deploy.id });
      if (result.ok) {
        setReloadToken((token) => token + 1);
      } else {
        notify({
          tone: 'destructive',
          title: 'Cancel refused',
          detail: result.failure.message,
        });
      }
    } catch (cause: unknown) {
      notify({
        tone: 'destructive',
        title: 'Cancel failed',
        detail: cause instanceof Error ? cause.message : 'Server failure',
      });
    } finally {
      setBusy(null);
    }
  };

  if (state.type === 'loading') return <DetailSkeleton />;

  if (state.type === 'not-found') {
    return (
      <ScreenNotFound
        title={`Deploy #${deployId} not found`}
        message={state.message}
        onNavigate={onNavigate}
      />
    );
  }

  if (state.type === 'error') {
    return (
      <ScreenFailure
        title="Failed to load deploy detail"
        message={state.message}
        width="reading"
        onRetry={() => setReloadToken((token) => token + 1)}
      />
    );
  }

  return (
    <DeployDetail
      release={release}
      view={state.deploy}
      actions={
        isAdmin
          ? {
              onRedeploy: handleRedeploy,
              onRollback: handleRollback,
              onCancelDeploy: () => void handleCancel(),
              busy,
            }
          : {}
      }
      onNavigate={onNavigate}
    />
  );
}

export function BuildScreen({
  buildId,
  onNavigate,
  isAdmin = true,
}: {
  isAdmin?: boolean;
  buildId: string;
  onNavigate: (path: string) => void;
}) {
  const [state, setState] = useState<
    | { type: 'loading' }
    | { type: 'not-found'; message: string }
    | { type: 'error'; message: string }
    | { type: 'success'; attempt: DeployView; deployId: number | null }
  >({ type: 'loading' });
  const [busy, setBusy] = useState<'redeploy' | 'deploy' | 'cancel' | null>(
    null,
  );
  const [cancelRequested, setCancelRequested] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let live = true;
    let stopStream: (() => void) | null = null;
    const parsedId = Number.parseInt(buildId, 10);
    if (!buildId || Number.isNaN(parsedId)) {
      setState({ type: 'not-found', message: `Invalid Build ID '${buildId}'` });
      return;
    }

    let serial = 0;
    let poll: ReturnType<typeof setInterval> | undefined;
    const read = async () => {
      const ticket = ++serial;
      const result = await command('getBuildDetail', { id: parsedId });
      if (!live || ticket !== serial) return;
      if (!result.ok) {
        setState({
          type: result.failure.code === 'NOT_FOUND' ? 'not-found' : 'error',
          message: result.failure.message,
        });
        return;
      }
      setState({
        type: 'success',
        attempt: result.value.attempt,
        deployId: result.value.deployId,
      });
      if (result.value.attempt.build?.status !== 'running') {
        setCancelRequested(false);
      }
    };

    read()
      .then(() => {
        if (!live) return;
        const refresh = () => {
          void read().catch(() => {
            if (live)
              setState({
                type: 'error',
                message: 'Could not refresh the build.',
              });
          });
        };
        stopStream = subscribeAttempt({ buildId: parsedId }, refresh);
        poll = setInterval(() => {
          if (!document.hidden) refresh();
        }, 15000);
      })
      .catch((cause: unknown) => {
        if (!live) return;
        setState({
          type: 'error',
          message: cause instanceof Error ? cause.message : 'Server failure',
        });
      });

    return () => {
      live = false;
      clearInterval(poll);
      stopStream?.();
    };
  }, [buildId, reloadToken]);

  const act = async (kind: 'redeploy' | 'deploy') => {
    if (state.type !== 'success') return;
    const verb =
      kind === 'deploy'
        ? 'Deploy'
        : state.attempt.build?.status === 'failed'
          ? 'Build'
          : 'Redeploy';
    setBusy(kind);
    try {
      const result = await command(
        'deployApp',
        deployRequestOf(state.attempt, kind === 'deploy' ? 'build' : 'newest'),
      );
      if (result.ok) {
        onNavigate(
          result.value.deployId === null
            ? `/builds/${result.value.buildId}`
            : `/deploys/${result.value.deployId}`,
        );
      } else {
        notify({
          tone: 'destructive',
          title: `${verb} refused`,
          detail: result.failure.message,
        });
      }
    } catch (cause) {
      notify({
        tone: 'destructive',
        title: `${verb} failed`,
        detail: cause instanceof Error ? cause.message : 'Server failure',
      });
    } finally {
      setBusy(null);
    }
  };

  const cancel = async () => {
    const parsedId = Number.parseInt(buildId, 10);
    setBusy('cancel');
    try {
      const result = await command('cancelBuild', { id: parsedId });
      if (result.ok) {
        if (result.value.status === 'RUNNING') setCancelRequested(true);
        setReloadToken((token) => token + 1);
      } else {
        notify({
          tone: 'destructive',
          title: 'Cancel refused',
          detail: result.failure.message,
        });
      }
    } catch (cause) {
      notify({
        tone: 'destructive',
        title: 'Cancel failed',
        detail: cause instanceof Error ? cause.message : 'Server failure',
      });
    } finally {
      setBusy(null);
    }
  };

  if (state.type === 'loading') return <DetailSkeleton />;

  if (state.type === 'not-found') {
    return (
      <ScreenNotFound
        title={`Build #${buildId} not found`}
        message={state.message}
        onNavigate={onNavigate}
      />
    );
  }

  if (state.type === 'error') {
    return (
      <ScreenFailure
        title="Failed to load build"
        message={state.message}
        width="reading"
        onRetry={() => setReloadToken((token) => token + 1)}
      />
    );
  }

  return (
    <>
      <DeployDetail
        deployId={state.deployId}
        view={state.attempt}
        actions={
          isAdmin
            ? {
                onDeployBuild: () => void act('deploy'),
                onRedeploy: () => void act('redeploy'),
                onCancel: () => void cancel(),
                cancelRequested,
                busy,
              }
            : {}
        }
        onNavigate={onNavigate}
      />
    </>
  );
}
