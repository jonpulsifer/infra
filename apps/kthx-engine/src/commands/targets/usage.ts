import { z } from 'zod';
import type { NodeUsage } from '../../adapters/deploy/kubernetes/usage.ts';
import { type Command, failed, ok } from '../types.ts';

export const getClusterUsageInput = z.strictObject({ targetId: z.uuid() });

export const getClusterUsage: Command<
  z.infer<typeof getClusterUsageInput>,
  { nodes: readonly NodeUsage[] | null }
> = async ({ targetId }, context) => {
  if (
    context.principal.kind !== 'human' ||
    (context.principal.role !== undefined && context.principal.role !== 'admin')
  ) {
    return failed('FORBIDDEN', 'Cluster metrics require an admin session.');
  }
  const target = await context.db.query.targets.findFirst({
    where: (row, { eq }) => eq(row.id, targetId),
    with: { vessel: true },
  });
  if (
    target?.status !== 'connected' ||
    target.adapter !== 'kubernetes' ||
    target.connection?.adapter !== 'kubernetes' ||
    target.vessel.location?.kind !== 'cluster'
  ) {
    return failed('NOT_FOUND', 'No connected cluster for this Target.');
  }
  const nodes = await context.adapters.clusterUsage?.(
    target.vessel.location.apiServer,
    context.clock.now(),
  );
  return ok({ nodes: nodes ?? null });
};
