import type { Config } from './env.ts';
import { addressOf, prefix, trustedPeer } from './http.ts';

export type Door = 'public' | 'control' | 'identity';

export interface Caller {
  readonly door: Door;
  readonly authorization: string | null;
  readonly bearer: string | null;
  readonly login: string | null;
  readonly bucket: string | null;
  readonly control: boolean;
}

const BEARER = /^Bearer\s+(\S+)$/i;

export function callerOf(
  request: Request,
  server: Bun.Server<unknown> | undefined,
  config: Config,
  host: string,
): Caller {
  const door: Door =
    config.identityHost !== null && host === config.identityHost
      ? 'identity'
      : config.controlHost !== null && host === config.controlHost
        ? 'control'
        : 'public';
  const authorization = request.headers.get('authorization');
  const vouched = door === 'identity' && trustedHop(request, server, config);
  const login = vouched
    ? request.headers.get(config.identityHeader)?.trim().toLowerCase() || null
    : null;
  const forwarded = vouched ? forwardedFor(request) : null;
  return {
    door,
    authorization,
    bearer: BEARER.exec(authorization ?? '')?.[1] ?? null,
    login,
    bucket:
      login ?? forwarded ?? addressOf(request, server, config.trustedProxies),
    control: door !== 'public' || config.controlHost === null,
  };
}

function trustedHop(
  request: Request,
  server: Bun.Server<unknown> | undefined,
  config: Config,
): boolean {
  const peer = server?.requestIP(request)?.address?.trim() ?? null;
  if (peer === null || peer === '') return true;
  if (trustedPeer(peer, config.tailnetProxies)) return true;
  warnIgnored(peer);
  return false;
}

function forwardedFor(request: Request): string | null {
  const hops = request.headers.get('x-forwarded-for')?.split(',') ?? [];
  const nearest = hops.at(-1)?.trim();
  return nearest ? prefix(nearest) : null;
}

let warned = false;

function warnIgnored(peer: string): void {
  if (warned) return;
  warned = true;
  console.error(
    `identity headers from ${peer} ignored: not in KTHX_TAILNET_PROXIES`,
  );
}
