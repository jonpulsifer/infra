import { ArrowRight, Sparkles } from 'lucide-react';
import type { WorkspaceView } from '../../../commands/views.ts';
import { Octopus } from '../../components/identity.tsx';
import { PhasePill } from '../../components/status.tsx';
import { useRead } from '../../poll.ts';
import { Button } from '../../ui/button.tsx';
import { Card } from '../../ui/card.tsx';
import { SkeletonRows } from '../../ui/skeleton.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { askMateHref } from '../mate/lib/links.ts';

function RecentDeploys({
  appId,
  showAll,
}: {
  readonly appId: string;
  readonly showAll: () => void;
}) {
  const read = useRead([['listDeploys', { app: appId, limit: 3 }]], 15_000, [
    appId,
  ]);
  return (
    <Card className="gap-1 px-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Recent deploys</h2>
        <Button variant="ghost" size="xs" onClick={showAll}>
          All releases <ArrowRight aria-hidden="true" />
        </Button>
      </div>
      {read.type === 'loading' ? (
        <SkeletonRows rows={3} />
      ) : read.type === 'error' ? (
        <div role="alert" className="text-xs text-destructive">
          {read.failure.message}{' '}
          <Button variant="outline" size="xs" onClick={read.reload}>
            Retry
          </Button>
        </div>
      ) : !read.value[0].deploys.length ? (
        <p className="py-2 text-xs text-muted-foreground">
          No deployments yet.
        </p>
      ) : (
        <ol className="divide-y">
          {read.value[0].deploys.map((row) => (
            <li key={row.id}>
              <a
                href={`#/deploys/${row.id}`}
                className="-mx-2 flex flex-col gap-1 rounded-lg px-2 py-2.5 hover:bg-secondary"
              >
                <span className="flex items-center gap-2">
                  <span className="font-mono text-xs">#{row.id}</span>
                  <span
                    className="truncate text-[13px] font-medium"
                    title={row.commitMessage ?? row.commit}
                  >
                    {row.commitMessage ||
                      row.commit.slice(0, 7) ||
                      row.component}
                  </span>
                </span>
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  <PhasePill
                    phase={row.phase}
                    faulty={row.faulty}
                    superseded={
                      !row.faulty && !row.current && row.phase === 'LIVE'
                    }
                  />
                  <span
                    className="truncate"
                    title={`${row.component} · ${row.target}`}
                  >
                    {row.component} · {row.target}
                  </span>
                  <Timestamp
                    at={row.at}
                    when={row.when}
                    className="ml-auto shrink-0"
                  />
                </span>
              </a>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

function question(view: WorkspaceView) {
  if (view.diagnosis)
    return `Investigate ${view.diagnosis.reason} on ${view.app}. What should I check first?`;
  if (view.drift)
    return `Compare ${view.app} with its desired release. What drifted?`;
  if (view.lock) return `Why is ${view.app} locked and what does that affect?`;
  if (view.source?.pending)
    return `Compare ${view.source.branch} with the latest deployment of ${view.app}.`;
  if (view.releaseBuildId !== undefined)
    return `Trace build #${view.releaseBuildId} for ${view.app} and explain its provenance.`;
  return `What does ${view.app} need before its first deploy?`;
}

export function WorkspaceAside({
  view,
  showAll,
  onNavigate,
}: {
  readonly view: WorkspaceView;
  readonly showAll: () => void;
  readonly onNavigate: (path: string) => void;
}) {
  const prompt = question(view);
  const component = view.components.find((c) => c.id === view.componentId);
  const context = [
    view.appId && `App ID: ${view.appId}`,
    component?.name,
    view.release,
    view.phase,
    view.url,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <aside aria-label="App shortcuts" className="flex min-w-0 flex-col gap-3">
      {view.appId && (
        <RecentDeploys appId={view.appId} key={view.appId} showAll={showAll} />
      )}
      <Card className="border-brand/25 bg-brand/10 px-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-brand">
          <Octopus className="size-5" />
          Crew
        </h2>
        <p className="text-[13px] leading-5">{prompt}</p>
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2 self-start text-brand"
          onClick={() =>
            onNavigate(
              askMateHref(prompt, {
                space: 'ops',
                profile: 'operator',
                context,
              }),
            )
          }
        >
          <Sparkles aria-hidden="true" />
          Ask Crew
        </Button>
      </Card>
    </aside>
  );
}
