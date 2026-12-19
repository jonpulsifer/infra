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

export function missionSummary(
  items: readonly SubagentSummary[],
  warning: number | null = null,
) {
  const flagged = new Set(
    items.filter(
      (item) =>
        warning !== null &&
        Number.isFinite(item.costUsd) &&
        item.costUsd >= warning,
    ),
  );
  const groups = {
    All: items,
    Running: items.filter((item) => item.status === 'running'),
    Attention: items.filter(
      (item) => needsAttention(item) || flagged.has(item),
    ),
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
  return { groups, usage, flagged };
}

export function spendWarning(text: string | null) {
  const value = text?.trim();
  if (!value || !/^(?:\d+|\d*\.\d{1,4})$/.test(value)) return null;
  const usd = Number(value);
  return usd > 0 && usd <= Number.MAX_SAFE_INTEGER / 10000 ? usd : null;
}
