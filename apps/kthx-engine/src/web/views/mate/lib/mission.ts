import type { SubagentSummary } from './types.ts';

export function needsAttention(item: SubagentSummary) {
  const status = item.handoff?.status;
  return (
    Boolean(item.pendingReview?.length) ||
    item.status === 'failed' ||
    Boolean(item.error) ||
    (item.status !== 'running' &&
      (status === 'failed' || status === 'partial' || status === 'blocked'))
  );
}

export function missionSummary(items: readonly SubagentSummary[]) {
  const groups = {
    All: items,
    Running: items.filter((item) => item.status === 'running'),
    Attention: items.filter(needsAttention),
    Artifacts: items.filter((item) => item.handoff?.artifacts?.length),
  };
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
