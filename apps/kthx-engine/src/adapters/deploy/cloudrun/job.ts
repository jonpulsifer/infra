import type { DesiredState } from '../../../domain/desired-state.ts';
import {
  type CloudRunRenderContext,
  workloadContainer,
  workloadLabels,
} from './service.ts';

const MAX_RETRIES = 0;

export function cloudRunJob(
  desired: DesiredState,
  context: CloudRunRenderContext,
): Record<string, unknown> {
  const labels = workloadLabels(desired);

  return {
    labels,
    ...(context.useProjectAdmissionPolicy
      ? { binaryAuthorization: { useDefault: true } }
      : {}),
    template: {
      labels: { ...labels, 'kthx-engine-deploy': desired.deploy },
      template: {
        ...(context.serviceAccount === null
          ? {}
          : { serviceAccount: context.serviceAccount }),
        containers: [workloadContainer(desired, context)],
        maxRetries: MAX_RETRIES,
      },
    },
  };
}
