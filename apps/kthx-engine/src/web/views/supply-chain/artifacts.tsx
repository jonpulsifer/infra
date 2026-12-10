import { Boxes, ShieldCheck } from 'lucide-react';
import type { OutputOf } from '../../client.ts';
import {
  DefinitionGrid,
  ExplorerPageHeader,
  type FilterLane,
  LedgerExplorer,
} from '../../components/object-explorer.tsx';
import {
  artifactPipelineStages,
  PipelineStrip,
} from '../../components/pipeline-strip.tsx';
import { useRead } from '../../poll.ts';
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
import { shortDigest } from './sources.tsx';
import { SupplyChainTabs } from './tabs.tsx';

export type ArtifactListItem = OutputOf<'listArtifacts'>['artifacts'][number];

const COLUMNS: readonly Column<ArtifactListItem>[] = [
  {
    id: 'digest',
    header: 'Digest',
    sortable: true,
    sortValue: (artifact) => artifact.digest,
    cell: (artifact) => <Ref value={artifact.digest} kind="digest" />,
  },
  {
    id: 'app',
    header: 'App',
    sortable: true,
    sortValue: (artifact) => `${artifact.app}/${artifact.component}`,
    cell: (artifact) => (
      <div className="min-w-0">
        <div className="truncate font-semibold text-foreground">
          {artifact.app}
        </div>
        <div className="truncate font-mono text-caption text-muted-foreground">
          {artifact.component}
        </div>
      </div>
    ),
  },
  {
    id: 'trust',
    header: 'Trust',
    sortable: true,
    sortValue: (artifact) =>
      artifact.provenanceLevel !== null
        ? `SLSA L${artifact.provenanceLevel}`
        : artifact.signed
          ? 'signed'
          : 'unsigned',
    cell: (artifact) => (
      <div className="flex flex-wrap items-center gap-1.5">
        {artifact.signed ? (
          <Badge tone="success">
            <ShieldCheck aria-hidden="true" />
            signed
          </Badge>
        ) : (
          <Badge tone="idle">unsigned</Badge>
        )}
        {artifact.provenanceLevel !== null ? (
          <Badge tone="accent">{`SLSA L${artifact.provenanceLevel}`}</Badge>
        ) : null}
      </div>
    ),
  },
  {
    id: 'refs',
    header: 'Image ref',
    cell: (artifact) =>
      artifact.refs[0] ? (
        <span className="block max-w-64 truncate font-mono text-caption text-subtle">
          {artifact.refs[0]}
        </span>
      ) : (
        <span className="text-muted-foreground">—</span>
      ),
  },
  {
    id: 'deploys',
    header: 'Placement',
    sortable: true,
    sortValue: (artifact) => artifact.deploys,
    cell: (artifact) =>
      artifact.deploys > 0 ? (
        <Badge tone="success">
          <Dot />
          {artifact.deploys} {artifact.deploys === 1 ? 'deploy' : 'deploys'}
        </Badge>
      ) : (
        <span className="text-muted-foreground">never placed</span>
      ),
  },
  {
    id: 'at',
    header: 'At',
    align: 'end',
    sortable: true,
    sortValue: (artifact) => artifact.at,
    cell: (artifact) => <Timestamp at={artifact.at} />,
  },
];

const LANES: readonly FilterLane<ArtifactListItem>[] = [
  { id: 'all', label: 'All', matches: () => true },
  {
    id: 'placed',
    label: 'Placed',
    matches: (artifact) => artifact.deploys > 0,
  },
  {
    id: 'unplaced',
    label: 'Never placed',
    matches: (artifact) => artifact.deploys === 0,
  },
  {
    id: 'signed',
    label: 'Signed',
    matches: (artifact) => artifact.signed,
  },
];

export function ArtifactLedger({
  artifacts,
  limit,
  onNavigate,
}: {
  readonly artifacts: readonly ArtifactListItem[];
  readonly limit: number;
  readonly onNavigate: (path: string) => void;
}) {
  const placed = artifacts.filter((artifact) => artifact.deploys > 0).length;
  const unplaced = artifacts.filter(
    (artifact) => artifact.deploys === 0,
  ).length;
  const signed = artifacts.filter((artifact) => artifact.signed).length;

  return (
    <Page width="wide" className="gap-5">
      <ExplorerPageHeader
        eyebrow="Supply chain / Artifacts"
        title="Artifacts"
        description="What a Build produced, newest first. An Artifact is immutable and outlives the attempt that made it — the same digest is what every Deploy of it places."
      />
      <SupplyChainTabs
        current="artifacts"
        counts={{ artifacts: artifacts.length }}
        onNavigate={onNavigate}
      />

      {artifacts.length > 0 ? (
        <section
          aria-label="Artifact posture"
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
        >
          <Metric
            label="Loaded artifacts"
            value={artifacts.length}
            tone="idle"
            footnote="Immutable content-addressed outputs"
          />
          <Metric
            label="Placed"
            value={placed}
            tone={placed > 0 ? 'success' : 'idle'}
            footnote="Admitted to a Target"
          />
          <Metric
            label="Never placed"
            value={unplaced}
            tone="idle"
            footnote="Built or uploaded, awaiting Deploy"
          />
          <Metric
            label="Signed"
            value={signed}
            tone={signed === artifacts.length ? 'success' : 'warning'}
            footnote="With cosign / provenance attestation"
          />
        </section>
      ) : null}

      <LedgerExplorer
        columns={COLUMNS}
        rows={artifacts}
        rowKey={(artifact) => `artifact:${artifact.buildId}`}
        rowSearch={(artifact) =>
          `${artifact.digest} ${artifact.app} ${artifact.component} ${artifact.type} ${artifact.commit} ${artifact.refs.join(' ')} ${artifact.provenanceLevel !== null ? `SLSA L${artifact.provenanceLevel}` : ''} ${artifact.signed ? 'signed' : 'unsigned'} ${artifact.deploys === 0 ? 'never placed' : 'placed'}`
        }
        filterPlaceholder="Filter Artifacts by digest, ref, app or provenance…"
        caption="Artifact ledger"
        lanes={LANES}
        empty={
          <EmptyState
            icon={<Boxes />}
            title="No Artifacts yet."
            action={
              <Button variant="outline" onClick={() => onNavigate('/builds')}>
                Open Builds
              </Button>
            }
          >
            Artifacts appear once a Build finishes producing a digest or an
            archive is supplied.
          </EmptyState>
        }
        inspectorLabel={(artifact) =>
          `Artifact ${shortDigest(artifact.digest)}`
        }
        renderInspector={(artifact) => (
          <div>
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0 flex-1">
                <Eyebrow>Artifact / {shortDigest(artifact.digest)}</Eyebrow>
                <h2 className="mt-1 text-title font-semibold tracking-tight">
                  {artifact.app} / {artifact.component}
                </h2>
              </div>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                {artifact.signed ? (
                  <Badge tone="success">
                    <ShieldCheck aria-hidden="true" />
                    signed
                  </Badge>
                ) : (
                  <Badge tone="idle">unsigned</Badge>
                )}
                {artifact.provenanceLevel !== null ? (
                  <Badge tone="accent">{`SLSA L${artifact.provenanceLevel}`}</Badge>
                ) : null}
                {artifact.deploys === 0 ? (
                  <Badge tone="idle">never placed</Badge>
                ) : null}
              </div>
            </div>

            <PipelineStrip
              stages={artifactPipelineStages(artifact)}
              className="mt-4"
            />

            <p className="mt-4 text-body leading-6 text-subtle">
              {artifact.supplied
                ? 'Uploaded finished output: no builder ran, and the staged digest is the artifact.'
                : `Built from commit ${artifact.commit.slice(0, 12)} by Build #${artifact.buildId}.`}{' '}
              {artifact.deploys > 0
                ? `${artifact.deploys} Deploy${artifact.deploys === 1 ? '' : 's'} placed this digest.`
                : 'Nothing has placed it.'}
            </p>

            <DefinitionGrid
              entries={[
                {
                  label: 'Digest',
                  value: <Ref value={artifact.digest} kind="digest" />,
                  title: artifact.digest,
                },
                { label: 'Type', value: artifact.type },
                {
                  label: 'Source digest',
                  value: artifact.sourceDigest ? (
                    <Ref value={artifact.sourceDigest} kind="digest" />
                  ) : (
                    'none'
                  ),
                  title: artifact.sourceDigest ?? undefined,
                },
                {
                  label: 'Commit',
                  value: <Ref value={artifact.commit} kind="commit" />,
                  title: artifact.commit,
                },
                {
                  label: 'Build',
                  value: `#${artifact.buildId}`,
                  mono: true,
                },
                {
                  label: 'Provenance',
                  value:
                    artifact.provenanceLevel !== null
                      ? `SLSA L${artifact.provenanceLevel}`
                      : 'none',
                },
              ]}
            />

            {artifact.refs.length > 0 ? (
              <div className="mt-4 rounded-lg border border-border-soft bg-card p-3.5">
                <Eyebrow>Registry references</Eyebrow>
                <ul className="mt-2 space-y-1 font-mono text-caption text-foreground">
                  {artifact.refs.map((ref) => (
                    <li key={ref} className="truncate" title={ref}>
                      {ref}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className="mt-6 flex flex-wrap gap-2">
              <Button onClick={() => onNavigate(`/builds/${artifact.buildId}`)}>
                Open Build #{artifact.buildId}
              </Button>
              <Button
                variant="outline"
                onClick={() => onNavigate(`/apps/${artifact.app}`)}
              >
                Open App
              </Button>
            </div>
          </div>
        )}
      />

      {artifacts.length === limit ? (
        <p className="text-caption text-muted-foreground">
          Showing the newest {limit} Artifacts. Older ones are reachable from
          the App or Build that made them.
        </p>
      ) : null}
    </Page>
  );
}

export function ArtifactsScreen({
  onNavigate,
}: {
  onNavigate: (path: string) => void;
}) {
  const read = useRead([['listArtifacts', {}]], null);

  if (read.type === 'loading') return <LedgerSkeleton />;
  if (read.type === 'error') {
    return (
      <ScreenFailure
        title="Failed to load Artifacts"
        message={read.failure.message}
        onRetry={read.reload}
      />
    );
  }
  const [listed] = read.value;
  return (
    <ArtifactLedger
      artifacts={listed.artifacts}
      limit={listed.limit}
      onNavigate={onNavigate}
    />
  );
}
