import type { SubagentSummary } from './types.ts';

export function assignmentState(item: SubagentSummary) {
  if (item.status === 'running') return 'Running';
  if (item.status === 'aborted')
    return item.error === 'subagent timed out' ? 'Needs you' : 'History';
  if (
    item.status === 'failed' ||
    item.error ||
    (item.handoff && item.handoff.status !== 'complete')
  )
    return 'Needs you';
  return 'History';
}

export function missionSummary(items: readonly SubagentSummary[]) {
  const groups: Record<
    ReturnType<typeof assignmentState>,
    SubagentSummary[]
  > = { Running: [], 'Needs you': [], History: [] };
  for (const item of items) groups[assignmentState(item)].push(item);
  const usage = items.reduce(
    (total, item) => ({
      costUsd: total.costUsd + Math.max(item.costUsd, 0),
      costEstimated:
        total.costEstimated || Boolean(item.costEstimated && item.costUsd > 0),
      totalTokens: total.totalTokens + (item.totalTokens ?? 0),
      toolCount: total.toolCount + item.toolCount,
    }),
    { costUsd: 0, costEstimated: false, totalTokens: 0, toolCount: 0 },
  );
  return { groups, usage };
}
