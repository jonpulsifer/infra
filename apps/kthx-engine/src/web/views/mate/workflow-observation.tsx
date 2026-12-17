import type { WorkflowDetail } from './lib/workflow-console.ts';

type Observation = {
  package: string;
  from: string;
  to: string;
  sourceCommit: string;
  license: string;
  registry: string;
  hooks: string;
  advisoryCount: number | null;
  advisoryIds: string[];
  necessity: string;
  missing: string[];
};
const explain: Record<string, string> = {
  unknown: 'Unverified',
  'not-listed': 'Unchanged, outside license allowlist',
  'origin-missing': 'Lockfile omits registry origin',
  'integrity-missing': 'Lockfile omits integrity',
  'new-or-changed': 'New or changed',
};
export function WorkflowObservation({ detail }: { detail: WorkflowDetail }) {
  if (detail.run.name !== 'dependency-maintenance-shadow') return null;
  const found = detail.evidence.find(
    (item) =>
      item &&
      typeof item === 'object' &&
      'key' in item &&
      item.key === 'source-observation',
  ) as { data: Observation } | undefined;
  if (!found) return null;
  const d = found.data;
  return (
    <section className="rounded border p-4">
      <h3 className="font-semibold">
        {d.package} · {d.from} → {d.to}
      </h3>
      <p className="break-all text-xs">
        Source commit <code>{d.sourceCommit}</code> · report only
      </p>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt>License</dt>
        <dd>{explain[d.license] ?? d.license}</dd>
        <dt>Registry</dt>
        <dd>{explain[d.registry] ?? d.registry}</dd>
        <dt>Install hooks</dt>
        <dd>{explain[d.hooks] ?? d.hooks}</dd>
        <dt>Advisories</dt>
        <dd className="break-words">
          {d.advisoryCount === null
            ? 'Scan incomplete'
            : d.advisoryCount === 0
              ? 'No matching advisories'
              : `${d.advisoryCount} matching · ${d.advisoryIds.join(', ')}`}
        </dd>
        <dt>Alternative</dt>
        <dd>{explain[d.necessity] ?? d.necessity}</dd>
        {d.missing.length > 0 && (
          <>
            <dt>Missing evidence</dt>
            <dd>{d.missing.join(', ')}</dd>
          </>
        )}
      </dl>
    </section>
  );
}
