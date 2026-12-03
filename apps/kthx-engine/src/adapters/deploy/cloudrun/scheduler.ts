import type { CloudRunAdapterConnection } from '../../../domain/target.ts';
import type { InvokerPolicy } from './service.ts';

export const TIME_ZONE = 'UTC';

const RUN_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

export interface SchedulerContext {
  readonly connection: CloudRunAdapterConnection;
  readonly name: string;
  readonly serviceAccount: string;
}

export function cloudSchedulerJob(
  schedule: string,
  context: SchedulerContext,
): Record<string, unknown> {
  return {
    name: context.name,
    schedule,
    timeZone: TIME_ZONE,
    httpTarget: {
      uri: `${context.connection.endpoint}/v2/${context.name}:run`,
      httpMethod: 'POST',
      oauthToken: {
        serviceAccountEmail: context.serviceAccount,
        scope: RUN_SCOPE,
      },
    },
  };
}

export function jobInvokerPolicy(serviceAccount: string | null): InvokerPolicy {
  return {
    policy: {
      bindings:
        serviceAccount === null
          ? []
          : [
              {
                role: 'roles/run.invoker',
                members: [`serviceAccount:${serviceAccount}`],
              },
            ],
    },
  };
}
