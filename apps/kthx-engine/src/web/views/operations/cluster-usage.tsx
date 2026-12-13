import { ChevronDown, Cpu, MemoryStick, Server, Sparkles } from 'lucide-react';
import { useState } from 'react';
import type {
  NodeUsage,
  Resources,
} from '../../../adapters/deploy/kubernetes/usage.ts';
import { command } from '../../client.ts';
import { usePoll } from '../../poll.ts';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card } from '../../ui/card.tsx';
import { Progress } from '../../ui/progress.tsx';
import { Skeleton } from '../../ui/skeleton.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { askMateHref } from '../mate/lib/links.ts';

function Load({
  kind,
  used,
  total,
}: {
  kind: keyof Resources;
  used: number;
  total: number;
}) {
  const cpu = kind === 'cpu';
  const scale = cpu ? 1 : 1024 ** 3;
  const percent = Math.round((100 * used) / total);
  const Icon = cpu ? Cpu : MemoryStick;
  const label = cpu ? 'CPU' : 'Memory';
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
          <Icon className="size-4" aria-hidden="true" />
          {label}
        </span>
        <strong className="text-2xl font-semibold tracking-tight tabular-nums">
          {percent}%
        </strong>
      </div>
      <Progress
        aria-label={label}
        value={Math.min(percent, 100)}
        className={
          cpu ? 'bg-cool/15 [&>div]:bg-cool' : 'bg-brand/15 [&>div]:bg-brand'
        }
      />
      <p className="text-xs tabular-nums text-muted-foreground">
        {(used / scale).toFixed(1)} / {Number((total / scale).toFixed(1))}{' '}
        {cpu ? 'cores' : 'GiB'}
      </p>
    </div>
  );
}

function nodePercent(node: NodeUsage, kind: keyof Resources) {
  return node.usage && node.capacity
    ? `${Math.round((100 * node.usage[kind]) / node.capacity[kind])}%`
    : '—';
}

export function ClusterReadings({ nodes }: { nodes: readonly NodeUsage[] }) {
  const ready = nodes.filter((n) => n.ready).length;
  const measured = nodes.filter((n) => n.usage && n.capacity);
  const oldest = Math.min(...measured.map((n) => Date.parse(n.sampledAt!)));
  return (
    <>
      <Badge tone={ready === nodes.length ? 'success' : 'destructive'}>
        {ready}/{nodes.length} nodes ready
      </Badge>
      {measured.length > 0 ? (
        <div className="col-span-2 grid grid-cols-2 gap-5 sm:gap-8">
          {(['cpu', 'memory'] as const).map((kind) => (
            <Load
              key={kind}
              kind={kind}
              used={measured.reduce((sum, n) => sum + n.usage![kind], 0)}
              total={measured.reduce((sum, n) => sum + n.capacity![kind], 0)}
            />
          ))}
        </div>
      ) : (
        <p className="col-span-2 text-sm text-muted-foreground">
          No recent CPU or memory samples.
        </p>
      )}
      {measured.length > 0 && measured.length < nodes.length && (
        <p className="col-span-2 text-xs text-amber-700 dark:text-amber-400">
          Usage covers {measured.length} of {nodes.length} nodes.
        </p>
      )}
      <details className="group col-span-2 border-t pt-3 text-xs">
        <summary className="flex cursor-pointer items-center gap-1 font-medium hover:underline">
          <ChevronDown
            aria-hidden="true"
            className="size-4 group-open:rotate-180"
          />
          Node details
          {Number.isFinite(oldest) && (
            <span className="ml-auto font-normal text-muted-foreground">
              Sampled <Timestamp at={new Date(oldest).toISOString()} />
            </span>
          )}
        </summary>
        <table className="mt-2 w-full table-fixed text-right tabular-nums">
          <thead className="text-muted-foreground">
            <tr>
              <th scope="col" className="w-2/5 text-left">
                Node
              </th>
              <th scope="col">Ready</th>
              <th scope="col">CPU</th>
              <th scope="col">Memory</th>
            </tr>
          </thead>
          <tbody>
            {nodes.map((node) => (
              <tr key={node.name} className="border-t">
                <th
                  scope="row"
                  className="break-all py-2 text-left font-mono font-normal"
                >
                  {node.name}
                </th>
                <td className={node.ready ? '' : 'text-destructive'}>
                  {node.ready ? 'Yes' : 'No'}
                </td>
                <td>{nodePercent(node, 'cpu')}</td>
                <td>{nodePercent(node, 'memory')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  );
}

export function ClusterUsage({
  targetId,
  name,
  onNavigate,
}: {
  targetId: string;
  name: string;
  onNavigate: (path: string) => void;
}) {
  const [nodes, setNodes] = useState<readonly NodeUsage[] | null>();
  const [retry, setRetry] = useState(0);
  usePoll(
    async (signal) => {
      try {
        const result = await command('getClusterUsage', { targetId });
        if (!signal.aborted) setNodes(result.ok ? result.value.nodes : null);
      } catch {
        if (!signal.aborted) setNodes(null);
      }
    },
    30_000,
    [targetId, retry],
  );
  return (
    <Card className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 px-4">
      <h2 className="flex min-w-0 items-center gap-2 text-lg font-semibold tracking-tight">
        <Server
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="truncate" title={name}>
          {name}
        </span>
      </h2>
      {nodes === undefined ? (
        <Skeleton className="col-span-2 h-28" />
      ) : nodes?.length ? (
        <ClusterReadings nodes={nodes} />
      ) : (
        <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
          Node data unavailable.
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setNodes(undefined);
              setRetry((n) => n + 1);
            }}
          >
            Retry
          </Button>
        </div>
      )}
      <Button
        variant="ghost"
        size="sm"
        className="col-span-2 -my-1 justify-self-start text-muted-foreground"
        onClick={() =>
          onNavigate(
            askMateHref(
              `Check node readiness, CPU and memory pressure on ${name}.`,
              { space: 'ops', profile: 'investigator' },
            ),
          )
        }
      >
        <Sparkles aria-hidden="true" />
        Investigate in Crew
      </Button>
    </Card>
  );
}
