import { isIPv4, isIPv6 } from 'node:net';
import { engineEnvVar, readEnv } from '../config/env.ts';
import { BOSUN_PATHS } from './bosun-route.ts';
import { MCP_PATH } from './mcp-route.ts';
import { HEALTH_PATH, READY_PATH } from './routes.ts';
import { STATUS_PATH } from './status-route.ts';
import { WEBHOOK_PATH } from './webhook-route.ts';

export const SERVICE_NAME_VAR = engineEnvVar('KTHX_ENGINE_SERVICE_NAME');
export const SERVICE_NAMESPACE_VAR = engineEnvVar(
  'KTHX_ENGINE_SERVICE_NAMESPACE',
);

export interface ServedHosts {
  readonly controlPlane: string;
  readonly tailnet?: string | readonly string[] | null;
  readonly public: string | null;
  readonly hooks?: string;
  readonly builds?: string;
  readonly inCluster: readonly string[];
}

export function inClusterHostnames(
  env: Record<string, string | undefined>,
): string[] {
  const service = readEnv(env, SERVICE_NAME_VAR)?.trim().toLowerCase();
  const namespace = readEnv(env, SERVICE_NAMESPACE_VAR)?.trim().toLowerCase();
  if (!service || !namespace) return [];
  const qualified = `${service}.${namespace}.svc`;
  return [
    service,
    `${service}.${namespace}`,
    qualified,
    `${qualified}.cluster.local`,
  ];
}

const MACHINE_PATHS: ReadonlySet<string> = new Set([
  WEBHOOK_PATH,
  ...BOSUN_PATHS,
  MCP_PATH,
]);

const PROBE_PATHS: ReadonlySet<string> = new Set([HEALTH_PATH, READY_PATH]);

type Handler = (request: Request, server: unknown) => unknown;

export function scopeToHost<T extends Record<string, unknown>>(
  routes: T,
  hosts: ServedHosts,
): T {
  const status = routes[STATUS_PATH] as Handler;
  const controlPlane = hosts.controlPlane.toLowerCase();
  const tailnets = new Set(
    (Array.isArray(hosts.tailnet) ? hosts.tailnet : [hosts.tailnet]).flatMap(
      (host) => (host ? [host.toLowerCase()] : []),
    ),
  );
  const machine = new Set(
    [hosts.public, ...hosts.inCluster].flatMap((host) =>
      host ? [host.toLowerCase()] : [],
    ),
  );

  const answers = (path: string, host: string | null) =>
    host !== null &&
    ((host === hosts.hooks && path === WEBHOOK_PATH) ||
      (host === hosts.builds && BOSUN_PATHS.some((p) => p === path)) ||
      host === controlPlane ||
      tailnets.has(host) ||
      (MACHINE_PATHS.has(path) && machine.has(host)) ||
      (PROBE_PATHS.has(path) && isAddress(host)));

  const scoped: Record<string, unknown> = {};
  for (const [path, route] of Object.entries(routes)) {
    if (path === STATUS_PATH) {
      scoped[path] = route;
      continue;
    }
    const handler = asHandler(path, route);
    scoped[path] = (request: Request, server: unknown) =>
      answers(path, hostOf(request))
        ? handler(request, server)
        : status(request, server);
  }
  return scoped as T;
}

function asHandler(path: string, route: unknown): Handler {
  if (route instanceof Response) return () => route.clone();
  if (typeof route === 'function') return route as Handler;
  throw new TypeError(`${path} is a route no handler can scope to a host`);
}

function hostOf(request: Request): string | null {
  const host = (request.headers.get('host') ?? '').toLowerCase();
  const match = /^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::\d+)?$/.exec(host);
  return match?.[1] ?? null;
}

function isAddress(host: string): boolean {
  return host.startsWith('[') ? isIPv6(host.slice(1, -1)) : isIPv4(host);
}
