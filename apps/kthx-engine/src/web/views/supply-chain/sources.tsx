import { AlertTriangle, PackageOpen } from 'lucide-react';
import type { OutputOf } from '../../client.ts';
import {
  DefinitionGrid,
  ExplorerPageHeader,
  type FilterLane,
  LedgerExplorer,
} from '../../components/object-explorer.tsx';
import { useRead } from '../../poll.ts';
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert.tsx';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Eyebrow } from '../../ui/card.tsx';
import { Ref } from '../../ui/copy.tsx';
import type { Column } from '../../ui/data-table.tsx';
import { EmptyState } from '../../ui/empty-state.tsx';
import { Metric } from '../../ui/metric.tsx';
import { Page } from '../../ui/page.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { LedgerSkeleton, ScreenFailure } from '../screen.tsx';
import { SupplyChainTabs } from './tabs.tsx';

export type SourceListItem = OutputOf<'listSources'>['sources'][number];

export function shortDigest(digest: string): string {
  const [algorithm, hex] = digest.split(':');
  if (hex === undefined) return digest;
  return `${algorithm}:${hex.slice(0, 12)}`;
}

const COLUMNS: readonly Column<SourceListItem>[] = [
  {
    id: 'digest',
    header: 'Digest',
    sortable: true,
    sortValue: (source) => source.digest,
    cell: (source) => <Ref value={source.digest} kind="digest" />,
  },
  {
    id: 'app',
    header: 'App',
    sortable: true,
    sortValue: (source) => `${source.app}/${source.component}`,
    cell: (source) => (
      <div className="min-w-0">
        <div className="truncate font-semibold text-foreground">
          {source.app}
        </div>
        <div className="truncate font-mono text-caption text-muted-foreground">
          {source.component}
        </div>
      </div>
    ),
  },
  {
    id: 'kind',
    header: 'Kind',
    sortable: true,
    sortValue: (source) =>
      `${source.supplied ? 'supplied artifact' : source.origin} ${source.retention}`,
    cell: (source) => (
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={source.supplied ? 'accent' : 'idle'}>
          {source.supplied ? 'supplied artifact' : source.origin}
        </Badge>
        <Badge tone={source.fetchable ? 'success' : 'warning'}>
          <Dot />
          {source.retention}
        </Badge>
      </div>
    ),
  },
  {
    id: 'commit',
    header: 'Commit',
    cell: (source) => (
      <div className="min-w-0 max-w-xs">
        {source.commitMessage ? (
          <p className="truncate text-body font-medium text-foreground">
            {source.commitMessage}
          </p>
        ) : null}
        {source.commit ? (
          <Ref value={source.commit} kind="commit" />
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </div>
    ),
  },
  {
    id: 'builds',
    header: 'Builds',
    align: 'end',
    mono: true,
    sortable: true,
    sortValue: (source) => source.builds,
    cell: (source) => source.builds,
  },
  {
    id: 'at',
    header: 'At',
    align: 'end',
    sortable: true,
    sortValue: (source) => source.at,
    cell: (source) => <Timestamp at={source.at} />,
  },
];

const LANES: readonly FilterLane<SourceListItem>[] = [
  { id: 'all', label: 'All', matches: () => true },
  {
    id: 'durable',
    label: 'Durable',
    matches: (source) => source.retention === 'durable' && source.fetchable,
  },
  {
    id: 'warnings',
    label: 'Unfetchable',
    matches: (source) => !source.fetchable,
  },
  {
    id: 'supplied',
    label: 'Supplied',
    matches: (source) => source.supplied,
  },
];

export function SourceLedger({
  sources,
  limit,
  onNavigate,
}: {
  readonly sources: readonly SourceListItem[];
  readonly limit: number;
  readonly onNavigate: (path: string) => void;
}) {
  const durable = sources.filter(
    (source) => source.retention === 'durable' && source.fetchable,
  ).length;
  const warnings = sources.filter((source) => !source.fetchable).length;
  const supplied = sources.filter((source) => source.supplied).length;
  const totalBuilds = sources.reduce((sum, source) => sum + source.builds, 0);

  return (
    <Page width="wide" className="gap-5">
      <ExplorerPageHeader
        eyebrow="Supply chain / Sources"
        title="Sources"
        description="Distinct archive and supplied digests seen across builds. A Source stays immutable while the Builds that consume it record execution details."
      />
      <SupplyChainTabs
        current="sources"
        counts={{ sources: sources.length }}
        onNavigate={onNavigate}
      />

      {sources.length > 0 ? (
        <section
          aria-label="Source posture"
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
        >
          <Metric
            label="Durable"
            value={durable}
            tone={durable > 0 ? 'success' : 'idle'}
            footnote="Fetchable by any builder"
          />
          <Metric
            label="Unfetchable"
            value={warnings}
            tone={warnings > 0 ? 'warning' : 'idle'}
            footnote={
              warnings > 0
                ? 'No builder can fetch this'
                : 'All sources readable'
            }
          />
          <Metric
            label="Supplied"
            value={supplied}
            tone="idle"
            footnote="Uploaded finished outputs"
          />
          <Metric
            label="Total builds"
            value={totalBuilds}
            tone="idle"
            footnote={`Across ${sources.length} loaded Sources`}
          />
        </section>
      ) : null}

      <LedgerExplorer
        columns={COLUMNS}
        rows={sources}
        rowKey={(source) =>
          `source:${source.digest}:${source.app}:${source.component}`
        }
        rowSearch={(source) =>
          `${source.digest} ${source.app} ${source.component} ${source.origin} ${source.retention} ${source.commit} ${source.repository ?? ''} ${source.commitMessage ?? ''}`
        }
        filterPlaceholder="Filter Sources by digest, app, repo or commit…"
        caption="Source ledger"
        lanes={LANES}
        empty={
          <EmptyState
            icon={<PackageOpen />}
            title="No Sources yet."
            action={
              <Button variant="outline" onClick={() => onNavigate('/apps')}>
                Open Apps
              </Button>
            }
          >
            Sources appear as soon as an App builds or uploads an artifact.
          </EmptyState>
        }
        inspectorLabel={(source) => `Source ${shortDigest(source.digest)}`}
        renderInspector={(source) => (
          <div>
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0 flex-1">
                <Eyebrow>Source / {shortDigest(source.digest)}</Eyebrow>
                <h2 className="mt-1 text-title font-semibold tracking-tight">
                  {source.app} / {source.component}
                </h2>
                {source.commitMessage ? (
                  <p className="mt-1 text-body text-muted-foreground">
                    {source.commitMessage}
                  </p>
                ) : null}
              </div>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <Badge tone={source.supplied ? 'accent' : 'idle'}>
                  {source.supplied ? 'supplied artifact' : source.origin}
                </Badge>
                <Badge tone={source.fetchable ? 'success' : 'warning'}>
                  <Dot />
                  {source.retention}
                </Badge>
              </div>
            </div>

            {!source.fetchable ? (
              <Alert variant="warning" className="mt-4">
                <AlertTriangle aria-hidden="true" />
                <AlertTitle>Source cannot be fetched</AlertTitle>
                <AlertDescription>
                  No remote store is reachable or configured, so no builder can
                  fetch this Source right now.
                </AlertDescription>
              </Alert>
            ) : null}

            <DefinitionGrid
              entries={[
                {
                  label: 'Digest',
                  value: <Ref value={source.digest} kind="digest" />,
                  title: source.digest,
                },
                {
                  label: 'Commit',
                  value: source.commit ? (
                    <Ref value={source.commit} kind="commit" />
                  ) : (
                    'none'
                  ),
                  title: source.commit ?? undefined,
                },
                { label: 'Origin', value: source.origin },
                { label: 'Retention', value: source.retention },
                {
                  label: 'Location',
                  value: source.location ?? 'inline / unavailable',
                  mono: Boolean(source.location),
                },
                { label: 'Builds', value: source.builds, mono: true },
                {
                  label: 'Repository',
                  value: source.repository ?? 'none',
                  mono: Boolean(source.repository),
                },
                {
                  label: 'Author',
                  value: source.commitAuthor ?? 'unknown',
                },
              ]}
            />

            <div className="mt-6 flex flex-wrap gap-2">
              <Button
                onClick={() => onNavigate(`/builds/${source.latestBuildId}`)}
              >
                Open latest Build #{source.latestBuildId}
              </Button>
              <Button
                variant="outline"
                onClick={() => onNavigate(`/apps/${source.app}`)}
              >
                Open App
              </Button>
            </div>
          </div>
        )}
      />

      {sources.length === limit ? (
        <p className="text-caption text-muted-foreground">
          Showing the newest {limit} Sources. Older ones are reachable from the
          App or Build that consumed them.
        </p>
      ) : null}
    </Page>
  );
}

export function SourcesScreen({
  onNavigate,
}: {
  onNavigate: (path: string) => void;
}) {
  const read = useRead([['listSources', {}]], null);

  if (read.type === 'loading') return <LedgerSkeleton />;
  if (read.type === 'error') {
    return (
      <ScreenFailure
        title="Failed to load Sources"
        message={read.failure.message}
        onRetry={read.reload}
      />
    );
  }
  const [listed] = read.value;
  return (
    <SourceLedger
      sources={listed.sources}
      limit={listed.limit}
      onNavigate={onNavigate}
    />
  );
}
