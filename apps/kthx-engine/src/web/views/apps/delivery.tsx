import {
  ArrowRight,
  Box,
  GitCommitHorizontal,
  Globe,
  Hammer,
  Rocket,
} from 'lucide-react';
import { useState } from 'react';
import {
  type DeployView,
  deployPhaseWord,
  isInFlight,
  type Revision,
  type StepStatus,
} from '../../../commands/views.ts';
import { runnerLabel } from '../../client/build-adapters.ts';
import { Octopus } from '../../components/identity.tsx';
import { StepGlyph } from '../../components/status.tsx';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, CardTitle, Eyebrow } from '../../ui/card.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '../../ui/dialog.tsx';
import { Tabs } from '../../ui/tabs.tsx';
import { cn, normaliseUrl } from '../../ui/utils.ts';

function short(value: string) {
  return value.replace(/^sha256:/, '').slice(0, 12);
}
export function targetLabel(target: string) {
  const [vessel, adapter] = target.split('/');
  const platforms: Record<string, string> = {
    kubernetes: 'Kubernetes',
    cloudrun: 'Cloud Run',
    static: 'Static hosting',
    vercel: 'Vercel',
    'cloudflare-pages': 'Cloudflare Pages',
  };
  return adapter && platforms[adapter]
    ? `${platforms[adapter]} on ${vessel}`
    : target;
}
export function buildWord(view: DeployView) {
  return view.build === null
    ? 'Imported'
    : {
        done: 'Succeeded',
        running: 'Building',
        failed: 'Failed',
        waiting: 'Queued',
      }[view.build.status];
}
export function lastRelease(view: DeployView) {
  return view.revisions?.find((r) => r.phase === 'LIVE');
}
function condition(r: Revision) {
  return r.orphaned
    ? 'Detached'
    : r.faulty
      ? 'Faulty'
      : r.drifted
        ? 'Drift detected'
        : null;
}
function nodeClass(selected = false) {
  return cn(
    'flex min-w-0 flex-col gap-1 rounded-xl border bg-card p-3 text-left text-sm transition-colors enabled:hover:border-brand [&:is(a)]:hover:border-brand @lg:p-4',
    selected && 'border-brand bg-accent ring-2 ring-brand/10',
  );
}
function RevisionCard({
  row,
  release,
  selected,
}: {
  row: Revision;
  release: boolean;
  selected: boolean;
}) {
  const Icon = release ? Globe : Rocket;
  return (
    <a
      className={nodeClass(selected)}
      aria-current={selected ? 'page' : undefined}
      href={`#/deploys/${row.id}${release ? '/release' : ''}`}
    >
      <Eyebrow>
        <span className="flex items-center gap-1.5">
          <Icon className="size-4" />
          {release ? 'Last live release' : 'Latest attempt'}
        </span>
      </Eyebrow>
      <span className="flex flex-wrap items-center gap-2">
        <strong className="text-lg tracking-tight">Deploy #{row.id}</strong>
        <Badge
          tone={
            condition(row) || row.phase === 'FAILED'
              ? 'destructive'
              : row.phase === 'LIVE'
                ? 'success'
                : 'warning'
          }
        >
          {condition(row) ??
            (row.phase === 'LIVE' && !release
              ? 'Succeeded'
              : deployPhaseWord(row.phase))}
        </Badge>
      </span>
      <span className="truncate font-mono text-xs text-muted-foreground">
        Build #{row.buildId} · {short(row.commit)}
      </span>
    </a>
  );
}
function buildMessage(view: DeployView, deployId: number | null) {
  const build = view.build;
  if (build?.status === 'running')
    return `Building on ${runnerLabel(build.runner, build.runnerAdapter)}.`;
  if (build?.status === 'waiting')
    return 'Queued. Waiting for a runner to start the build.';
  if (build?.status === 'failed')
    return 'The build failed. Check the failed step and runner output.';
  const intro = build ? 'Build succeeded.' : 'Output imported without a build.';
  if (deployId !== null)
    return `${intro} Deploy #${deployId} · ${view.phaseWord} · ${targetLabel(view.target)}.`;
  return `${intro} ${view.artifactDigest ? 'No deploy has started.' : 'No artifact was recorded.'}`;
}
function releaseMessage(view: DeployView, release: boolean) {
  const latest = view.revisions?.[0];
  const live = lastRelease(view);
  if (!latest) return view.headline;
  if (!release && view.id !== latest.id)
    return `Viewing an earlier attempt. ${view.headline}`;
  const attempt = `Deploy #${latest.id} ${latest.phase === 'FAILED' ? 'failed' : latest.phase === 'LIVE' ? 'reached live' : 'is rolling out'}.`;
  if (!live) return `${attempt} No release has reached live on this target.`;
  if (condition(live))
    return `${attempt} Deploy #${live.id} was last live. ${condition(live)} — serving status is uncertain.`;
  if (latest.id !== live.id)
    return `${attempt} Deploy #${live.id} is the last release to reach live.`;
  return `Deploy #${live.id} reached live on ${targetLabel(view.target)} with Build #${live.buildId}.`;
}
export function DeliveryFlow({
  view,
  deployId,
  release,
  select,
}: {
  view: DeployView;
  deployId: number | null;
  release: boolean;
  select: (tab: string) => void;
}) {
  const build = view.id === null;
  const latest = view.revisions?.[0];
  const live = lastRelease(view);
  const next = build ? deployId : release ? latest?.id : (live?.id ?? view.id);
  const moving = build
    ? view.build?.status === 'running'
    : isInFlight(latest?.phase ?? view.phase);
  const arrow = (
    <ArrowRight
      aria-hidden
      className="hidden size-4 shrink-0 text-muted-foreground @3xl:block"
    />
  );
  const source = view.source;
  const gates: readonly [string, StepStatus][] = latest
    ? [
        ['Queued', 'done'],
        [
          'Rollout',
          latest.phase === 'PENDING'
            ? 'waiting'
            : latest.phase === 'FAILED'
              ? 'failed'
              : moving
                ? 'running'
                : 'done',
        ],
        ['Live', latest.id === live?.id ? 'done' : 'waiting'],
      ]
    : [];
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <nav
        aria-label="Delivery"
        className="bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[14px_14px] p-3 @lg:p-5"
      >
        {build ? (
          <div className="grid grid-cols-2 items-stretch gap-2 @3xl:flex @3xl:items-center @3xl:[&>button]:flex-1 @3xl:[&>a]:flex-1">
            <button
              type="button"
              className={nodeClass()}
              onClick={() => select('Source')}
            >
              <span className="flex items-center gap-2 font-semibold">
                <GitCommitHorizontal className="size-4" />
                Source
              </span>
              <span className="truncate font-mono text-xs text-muted-foreground">
                {source.kind === 'repo'
                  ? short(source.commit)
                  : 'Uploaded archive'}
              </span>
            </button>
            {arrow}
            <button
              type="button"
              className={nodeClass(true)}
              onClick={() => select('Timeline')}
            >
              <span className="flex items-center gap-2 font-semibold">
                <Hammer className="size-4" />
                Build #{view.buildId}
              </span>
              <span className="flex items-center gap-1 text-xs">
                <StepGlyph status={view.build?.status ?? 'done'} />
                {buildWord(view)}
              </span>
            </button>
            {arrow}
            <button
              type="button"
              className={nodeClass()}
              disabled={!view.artifactDigest}
              onClick={() => select('Artifact')}
            >
              <span className="flex items-center gap-2 font-semibold">
                <Box className="size-4" />
                Artifact
              </span>
              <span className="truncate font-mono text-xs text-muted-foreground">
                {view.artifactDigest
                  ? short(view.artifactDigest)
                  : 'Not produced'}
              </span>
            </button>
            {arrow}
            <a
              className={nodeClass()}
              href={deployId === null ? undefined : `#/deploys/${deployId}`}
            >
              <span className="flex items-center gap-2 font-semibold">
                <Rocket className="size-4" />
                Deploy {deployId !== null ? `#${deployId}` : ''}
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {deployId === null ? 'Not started' : view.phaseWord}
              </span>
            </a>
          </div>
        ) : (
          <div className="grid grid-cols-2 items-center gap-3 @3xl:grid-cols-[1fr_0.78fr_1fr]">
            {latest ? (
              <RevisionCard
                row={latest}
                release={false}
                selected={!release && latest.id === view.id}
              />
            ) : (
              <strong>Deploy #{view.id}</strong>
            )}
            <div className="col-span-2 row-start-2 flex items-center justify-evenly gap-2 @3xl:col-span-1 @3xl:before:h-px @3xl:before:flex-1 @3xl:before:bg-border @3xl:after:h-px @3xl:after:flex-1 @3xl:after:bg-border @3xl:col-start-2 @3xl:row-start-1">
              {gates.map(([name, status]) => (
                <span
                  key={name}
                  className="flex items-center gap-1 text-xs text-muted-foreground @3xl:flex-col"
                >
                  <StepGlyph status={status} />
                  {name}
                </span>
              ))}
            </div>
            {live ? (
              <RevisionCard row={live} release selected={release} />
            ) : (
              <span className={nodeClass()}>
                {view.previousReleaseServing
                  ? 'Previous release'
                  : view.urlLive
                    ? 'Live'
                    : 'No live release yet'}
              </span>
            )}
          </div>
        )}
      </nav>
      <div className="flex flex-wrap items-center gap-3 border-t bg-gradient-to-r from-brand/10 to-transparent px-4 py-3 text-sm">
        <Octopus className={cn(moving && 'ink-swim')} />
        <p className="min-w-36 flex-1">
          {build ? buildMessage(view, deployId) : releaseMessage(view, release)}
        </p>
        {next != null ? (
          <a
            className="inline-flex items-center gap-1 font-medium text-brand hover:underline"
            href={`#/deploys/${next}${!release && !build ? '/release' : ''}`}
          >
            {build
              ? 'Inspect deploy'
              : release
                ? 'Latest attempt'
                : 'Inspect release'}{' '}
            <ArrowRight className="size-4" />
          </a>
        ) : null}
      </div>
    </Card>
  );
}

export type Rollback = (buildId: number) => void;
export function Compare({
  from,
  to,
  rollback,
  busy,
  label = 'Compare revisions',
}: {
  from: Revision;
  to: Revision;
  rollback?: Rollback;
  busy?: boolean;
  label?: string;
}) {
  const [preview, setPreview] = useState(false);
  const allowed =
    rollback &&
    to.rollbackable &&
    from.id !== to.id &&
    to.buildId < from.buildId;
  return (
    <Dialog onOpenChange={() => setPreview(false)}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          {allowed && label === 'Compare revisions'
            ? 'Compare & roll back…'
            : label}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>
          {preview ? 'Rollback preview' : 'Compare revisions'}
        </DialogTitle>
        <DialogDescription>
          Deploy #{from.id} → Deploy #{to.id} on the same target
        </DialogDescription>
        <table className="w-full table-fixed text-left text-xs">
          <thead>
            <tr>
              <th>Revision</th>
              <th>#{from.id}</th>
              <th>#{to.id}</th>
            </tr>
          </thead>
          <tbody>
            {(['Build', 'Commit', 'Image', 'Config'] as const).map(
              (name, i) => {
                const get = (r: Revision) =>
                  [
                    String(r.buildId),
                    r.commit,
                    r.artifactDigest,
                    r.configVersion,
                  ][i];
                const left = get(from);
                const right = get(to);
                return (
                  <tr key={name} className="border-t">
                    <th className="py-3 font-medium">{name}</th>
                    {[left, right].map((v, j) => (
                      <td
                        key={j === 0 ? 'from' : 'to'}
                        title={v ?? undefined}
                        className={cn(
                          'break-all font-mono',
                          j === 1 && left !== right && 'text-brand',
                        )}
                      >
                        {v ? short(v) : '—'}
                      </td>
                    ))}
                  </tr>
                );
              },
            )}
          </tbody>
        </table>
        {allowed ? (
          preview ? (
            <>
              <p className="text-sm">
                This creates a new deploy with Build #{to.buildId} and its saved
                configuration. It locks the app until you unlock it. It does not
                rebuild the image.
              </p>
              <Button disabled={busy} onClick={() => rollback(to.buildId)}>
                Confirm rollback to Build #{to.buildId}
              </Button>
            </>
          ) : (
            <Button variant="outline" onClick={() => setPreview(true)}>
              Preview rollback
            </Button>
          )
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function ReleaseHistory({
  view,
  rollback,
  busy,
}: {
  view: DeployView;
  rollback?: Rollback;
  busy: boolean;
}) {
  const [tab, setTab] = useState('releases');
  const live = lastRelease(view);
  const rows = view.revisions ?? [];
  return (
    <div className="grid items-start gap-4 @3xl:grid-cols-[minmax(0,1.85fr)_minmax(250px,1fr)]">
      <Card className="min-w-0 gap-0 py-0">
        <div className="flex flex-wrap items-center justify-between gap-2 p-4">
          <CardTitle>Recent history</CardTitle>
          <Tabs
            variant="pill"
            label="Release history"
            current={tab}
            onSelect={setTab}
            items={[
              { id: 'releases', label: 'Releases' },
              { id: 'all', label: 'All attempts' },
            ]}
          />
        </div>
        {rows
          .filter((row) => tab === 'all' || row.phase === 'LIVE')
          .map((row) => (
            <div
              key={row.id}
              className="flex flex-wrap items-center gap-3 border-t p-4"
            >
              <div className="min-w-36 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    className="font-medium hover:text-brand"
                    href={`#/deploys/${row.id}`}
                  >
                    Deploy #{row.id}
                  </a>
                  <Badge
                    tone={
                      condition(row) || row.phase === 'FAILED'
                        ? 'destructive'
                        : row === live
                          ? 'success'
                          : 'idle'
                    }
                  >
                    {condition(row) ??
                      (row === live
                        ? 'Last live'
                        : deployPhaseWord(row.phase, row.phase === 'LIVE'))}
                  </Badge>
                </div>
                <p className="mt-1 truncate text-sm">{row.message}</p>
                <div className="text-xs text-muted-foreground">
                  Build #{row.buildId} · {short(row.commit)} ·{' '}
                  <time dateTime={row.at}>
                    {new Date(row.at).toLocaleString()}
                  </time>
                </div>
              </div>
              {live && live !== row ? (
                <Compare
                  key={live.id}
                  from={live}
                  to={row}
                  label="Compare"
                  rollback={rollback}
                  busy={busy}
                />
              ) : null}
            </div>
          ))}
        {!live && tab === 'releases' ? (
          <p className="p-4 text-sm">No live release recorded.</p>
        ) : null}
      </Card>
      <Card className="min-w-0 px-4 text-sm">
        <CardTitle>Release evidence</CardTitle>
        {live ? (
          <>
            <span>
              Deploy #{live.id} · {condition(live) ?? 'Reached live'}
            </span>
            <div className="flex items-center justify-between border-y py-3">
              Observed image
              <Badge
                tone={
                  !live.observedDigest
                    ? 'idle'
                    : live.observedDigest === live.artifactDigest
                      ? 'success'
                      : 'destructive'
                }
              >
                {!live.observedDigest
                  ? 'Not recorded'
                  : live.observedDigest === live.artifactDigest
                    ? 'Matches'
                    : 'Mismatch'}
              </Badge>
            </div>
            {live.url ? (
              <a
                className="break-all text-brand hover:underline"
                href={normaliseUrl(live.url)}
              >
                {live.url}
              </a>
            ) : null}
            <Eyebrow>Artifact</Eyebrow>
            <code className="break-all text-xs">
              {live.artifactDigest ?? 'Not recorded'}
            </code>
            <Eyebrow>Config version</Eyebrow>
            <code className="break-all text-xs">
              {live.configVersion ?? 'Not recorded'}
            </code>
            <a
              className="text-brand hover:underline"
              href={`#/builds/${live.buildId}`}
            >
              Inspect Build #{live.buildId} →
            </a>
            <a
              className="text-brand hover:underline"
              href={`#/deploys/${live.id}`}
            >
              Inspect deploy evidence →
            </a>
          </>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Last recorded by the controller, not a live traffic probe.
        </p>
      </Card>
    </div>
  );
}
