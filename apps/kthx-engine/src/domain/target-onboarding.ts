import type {
  PendingTargetConnection,
  TargetConnectionProposal,
} from '../commands/views.ts';
import type { TargetAdapter } from '../config/manifest.schema.ts';
import {
  type KubernetesDelivery,
  type TargetConnection,
  targetLabel,
} from './target.ts';
import { surfacesToProbe, type VesselKind } from './vessel.ts';

function labelOf(row: OnboardingTargetRow | undefined): string | null {
  return row === undefined
    ? null
    : targetLabel({ vessel: row.vessel.name, adapter: row.adapter });
}

export interface OnboardingTargetRow {
  readonly adapter: TargetAdapter;
  readonly connection: TargetConnection | null;
  readonly health: 'healthy' | 'unhealthy';
  readonly vessel: {
    readonly id: string;
    readonly name: string;
    readonly kind: VesselKind;
  };
}

function donor(
  rows: readonly OnboardingTargetRow[],
  adapter: TargetAdapter,
): OnboardingTargetRow | undefined {
  const configured = rows.filter(
    (row) => row.adapter === adapter && row.connection !== null,
  );
  return configured.find((row) => row.health === 'healthy') ?? configured[0];
}

function kubernetesProposal(
  rows: readonly OnboardingTargetRow[],
): TargetConnectionProposal {
  const from = donor(rows, 'kubernetes');
  const connection = from?.connection;
  if (connection === undefined || connection?.adapter !== 'kubernetes') {
    return { carriedFrom: null };
  }
  return {
    carriedFrom: labelOf(from),
    namespace: connection.namespace,
    deliveryFlavour: connection.delivery.flavour,
    ...(connection.delivery.flavour === 'flux-helmrelease'
      ? { sourceRef: connection.delivery.sourceRef }
      : {}),
    ...(connection.chartValues === undefined
      ? {}
      : { chartValues: connection.chartValues }),
  };
}

function cloudProposal(
  rows: readonly OnboardingTargetRow[],
): TargetConnectionProposal {
  const run = donor(rows, 'cloudrun');
  const runConnection =
    run?.connection?.adapter === 'cloudrun' ? run.connection : null;
  const hosting = donor(rows, 'static');
  const hostingConnection =
    hosting?.connection?.adapter === 'static' ? hosting.connection : null;

  if (runConnection === null && hostingConnection === null) {
    return { carriedFrom: null };
  }
  return {
    carriedFrom: labelOf(run ?? hosting),
    ...(runConnection === null
      ? {}
      : {
          region: runConnection.region,
          ...(runConnection.policyEndpoint === undefined
            ? {}
            : { policyEndpoint: runConnection.policyEndpoint }),
        }),
  };
}

function vercelProposal(): TargetConnectionProposal {
  return { carriedFrom: null };
}

function pagesProposal(): TargetConnectionProposal {
  return { carriedFrom: null };
}

export function connectionProposal(
  rows: readonly OnboardingTargetRow[],
  kind: VesselKind,
): TargetConnectionProposal {
  switch (kind) {
    case 'cluster':
      return kubernetesProposal(rows);
    case 'gcp-project':
      return cloudProposal(rows);
    case 'vercel-team':
      return vercelProposal();
    case 'cloudflare-account':
      return pagesProposal();
  }
}

export function pendingConnections(
  rows: readonly OnboardingTargetRow[],
): readonly PendingTargetConnection[] {
  const unconfigured = rows.filter((row) => row.connection === null);
  const byVessel = new Map<string, OnboardingTargetRow[]>();

  for (const row of unconfigured) {
    const group = byVessel.get(row.vessel.id);
    if (group === undefined) byVessel.set(row.vessel.id, [row]);
    else group.push(row);
  }

  return [...byVessel.values()].map((group) => {
    const vessel = group[0]!.vessel;
    return {
      kind: vessel.kind,
      vessel: vessel.name,
      surfaces: surfacesToProbe(vessel.kind),
      proposal: connectionProposal(rows, vessel.kind),
    };
  });
}

type Reach = 'none' | 'private' | 'public';

export interface ClusterConnectChoices {
  readonly vessel: string;
  readonly apiServer: string;
  readonly namespace: string;
  readonly delivery: KubernetesDelivery;
  readonly gateway: {
    readonly name: string;
    readonly namespace: string;
    readonly privateAddress: string | null;
  } | null;
  readonly externalAuth: {
    readonly name: string;
    readonly namespace: string;
    readonly port: number;
  } | null;
  readonly secretStore: string | null;
  readonly tunnelHostname: string | null;
}

export interface ClusterConnectPlan {
  readonly kind: 'cluster';
  readonly vessel: string;
  readonly apiServer: string;
  readonly namespace: string;
  readonly delivery: KubernetesDelivery;
  readonly chartValues: Record<string, unknown>;
  readonly reaches: Reach[];
  readonly authReaches: Reach[];
}

export function clusterConnectPlan(
  choices: ClusterConnectChoices,
): ClusterConnectPlan {
  const allowedNamespaces = [
    ...new Set(
      [choices.gateway?.namespace, choices.externalAuth?.namespace].filter(
        (candidate): candidate is string =>
          (candidate ?? '') !== '' && candidate !== choices.namespace,
      ),
    ),
  ];
  const privateAddress = choices.gateway?.privateAddress ?? '';
  const tunnelHostname = choices.tunnelHostname ?? '';

  const reaches: Reach[] = [
    'none',
    ...(privateAddress === '' ? [] : (['private'] as const)),
    ...(tunnelHostname === '' ? [] : (['public'] as const)),
  ];

  return {
    kind: 'cluster',
    vessel: choices.vessel,
    apiServer: choices.apiServer,
    namespace: choices.namespace,
    delivery: choices.delivery,
    chartValues: {
      platform: {
        ...(choices.gateway === null
          ? {}
          : {
              gateway: {
                name: choices.gateway.name,
                namespace: choices.gateway.namespace,
              },
            }),
        ...(choices.externalAuth === null
          ? {}
          : { externalAuth: choices.externalAuth }),
        ...(choices.secretStore === null
          ? {}
          : {
              secretStore: {
                kind: 'ClusterSecretStore',
                name: choices.secretStore,
              },
            }),
        dns: { privateAddress, tunnelHostname },
        networkPolicy: { allowedNamespaces },
      },
    },
    reaches,
    authReaches:
      choices.externalAuth === null || !reaches.includes('private')
        ? []
        : ['private'],
  };
}

export function targetSeedOf(
  plan: ClusterConnectPlan,
): Record<string, unknown> {
  return {
    vessel: plan.vessel,
    adapter: 'kubernetes',
    ...(plan.reaches.length > 0 ? { reaches: plan.reaches } : {}),
    ...(plan.authReaches.length > 0 ? { authReaches: plan.authReaches } : {}),
    connection: {
      namespace: plan.namespace,
      delivery: plan.delivery,
      chartValues: plan.chartValues,
    },
  };
}

export function vesselSeedOf(
  plan: ClusterConnectPlan,
): Record<string, unknown> {
  return {
    name: plan.vessel,
    kind: 'cluster',
    location: { apiServer: plan.apiServer },
  };
}
