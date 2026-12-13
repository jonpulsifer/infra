import { KubernetesApi, type KubernetesEndpoint } from './api.ts';

export interface Resources {
  readonly cpu: number;
  readonly memory: number;
}

export interface NodeUsage {
  readonly name: string;
  readonly ready: boolean;
  readonly capacity: Resources | null;
  readonly usage: Resources | null;
  readonly sampledAt: string | null;
}

const units = new Map([
  ['', 1],
  ['n', 1e-9],
  ['u', 1e-6],
  ['m', 1e-3],
  ['k', 1e3],
  ['M', 1e6],
  ['G', 1e9],
  ['T', 1e12],
  ['Ki', 1024],
  ['Mi', 1024 ** 2],
  ['Gi', 1024 ** 3],
  ['Ti', 1024 ** 4],
]);

function quantity(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const match = /^(\d+(?:\.\d+)?)([a-zA-Z]*)$/.exec(raw);
  if (!match) return null;
  const scale = units.get(match[2]!);
  if (scale === undefined) return null;
  const value = Number(match[1]) * scale;
  return Number.isFinite(value) ? value : null;
}

function resources(raw: unknown): Resources | null {
  if (!raw || typeof raw !== 'object' || !('cpu' in raw) || !('memory' in raw))
    return null;
  const cpu = quantity(raw.cpu);
  const memory = quantity(raw.memory);
  return cpu === null || memory === null ? null : { cpu, memory };
}

export async function clusterUsage(
  endpoint: KubernetesEndpoint,
  now: Date,
): Promise<NodeUsage[] | null> {
  const signal = AbortSignal.timeout(5000);
  const api = new KubernetesApi({
    ...endpoint,
    fetch: (request) =>
      (endpoint.fetch ?? fetch)(
        new Request(request, { signal, redirect: 'error' }),
      ),
  });
  const [nodes, metrics] = await Promise.all([
    api.list({ apiVersion: 'v1', plural: 'nodes' }).catch(() => null),
    api
      .list({ apiVersion: 'metrics.k8s.io/v1beta1', plural: 'nodes' })
      .catch(() => null),
  ]);
  if (!nodes?.length) return null;
  const samples = new Map(metrics?.map((item) => [item.metadata.name, item]));
  return nodes.map((node) => {
    const name = node.metadata.name;
    const status = node.status as
      | { conditions?: { type: string; status: string }[]; capacity?: unknown }
      | undefined;
    const ready =
      status?.conditions?.some(
        (c) => c.type === 'Ready' && c.status === 'True',
      ) ?? false;
    const capacity = resources(status?.capacity);
    const sample = samples.get(name);
    const timestamp =
      typeof sample?.timestamp === 'string' ? sample.timestamp : '';
    const age = now.getTime() - Date.parse(timestamp);
    const usage =
      age >= -30_000 && age <= 120_000 ? resources(sample?.usage) : null;
    return {
      name,
      ready,
      capacity: capacity?.cpu && capacity.memory ? capacity : null,
      usage,
      sampledAt: usage ? timestamp : null,
    };
  });
}
