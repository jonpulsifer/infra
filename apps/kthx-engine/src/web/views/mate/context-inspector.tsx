import type { ContextInspector } from './lib/types.ts';

const tierLabels = {
  1: 'Guardrails',
  2: 'Environment & Harness',
  3: 'Repository Map',
  4: 'Skills',
  5: 'Agent & Session',
} as const;

export function ContextInspectorSummary({ data }: { data: ContextInspector }) {
  const rows = [
    [
      'Prompt tiers',
      data.tiers.map((tier) => tierLabels[tier]).join(', ') || 'None',
    ],
    ['Indexed skills', data.skills],
    ['Pinned repository instruction blocks', data.repositoryInstructions],
    ['Pinned repository skill blocks', data.repositorySkills],
    ['Agent memory', data.agentMemory],
    ['Shared memory', data.sharedMemory],
    ['Custom persona', data.customPersona],
    ['Agent instructions', data.agentInstructions],
    ['Tools offered', data.tools],
    ['Shell offered', data.shell],
    ['Delegation offered', data.delegation],
  ] as const;
  return (
    <div className="space-y-1.5 text-xs [overflow-wrap:anywhere]">
      <p className="font-medium">Last coordinator input</p>
      <dl className="space-y-0.5">
        {rows.map(([label, value]) => (
          <div className="flex flex-wrap justify-between gap-x-2" key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-right tabular-nums">
              {typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-muted-foreground">
        Offered capabilities do not indicate credential grants.
      </p>
    </div>
  );
}
