import type { Config } from './env.ts';
import { addressOf } from './http.ts';

export type Door = 'public' | 'control';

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
    config.controlHost !== null && host === config.controlHost
      ? 'control'
      : 'public';
  const authorization = request.headers.get('authorization');
  return {
    door,
    authorization,
    bearer: BEARER.exec(authorization ?? '')?.[1] ?? null,
    login: null,
    bucket: addressOf(request, server, config.trustedProxies),
    control: door !== 'public' || config.controlHost === null,
  };
}
