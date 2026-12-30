import { REX_PROTOCOL } from '@repo/rex-client';
import RexSocket from 'rex-ws';
import type { WebConfig } from './config.ts';
import type { TalkHandlers, TalkSocketData } from './web-call.ts';

export const REX_PATH = '/api/rex';
export const TALLBOY_PATH = '/api/rex/tallboy';
export const REX_TARGET_PATH =
  /^\/api\/rex\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)$/;
const FLEET_REX_PORT = 7298;
const FLEET_DIRECT_PORT = 7297;

export interface RexTarget {
  readonly id: string;
  readonly label: string;
  readonly host: string;
  readonly directPort?: number;
  readonly service: string;
  readonly servicePort: number;
  readonly tls: boolean;
}

export type RexHosts = Pick<
  WebConfig,
  'rexHost' | 'rexTallboyHost' | 'rexFleetHosts'
>;

export function resolveRexTargets(hosts: RexHosts): RexTarget[] {
  if (!hosts.rexHost) return [];
  const tailnet = hosts.rexHost.slice('rex.'.length);
  const targets: RexTarget[] = [
    {
      id: 'rex',
      label: 'Rex',
      host: hosts.rexHost,
      service: 'rex',
      servicePort: 443,
      tls: true,
    },
  ];
  if (hosts.rexTallboyHost) {
    targets.push({
      id: 'tallboy',
      label: 'Tallboy',
      host: hosts.rexTallboyHost,
      service: 'tallboy-rex',
      servicePort: 443,
      tls: true,
    });
  }
  for (const id of hosts.rexFleetHosts ?? []) {
    if (id === 'rex' || id === 'tallboy') continue;
    targets.push({
      id,
      label: id,
      host: `${id}.${tailnet}`,
      directPort: FLEET_DIRECT_PORT,
      service: `rex-${id}`,
      servicePort: FLEET_REX_PORT,
      tls: false,
    });
  }
  return targets;
}

export function findRexTarget(
  hosts: RexHosts,
  id: string,
): RexTarget | undefined {
  return resolveRexTargets(hosts).find((target) => target.id === id);
}

export interface RexSocketData {
  kind: 'rex';
  host: string;
  allowed(): boolean;
  peer?: RexSocket;
  hello?: string;
}

export function dialRex(host: string): RexSocket {
  if (host.startsWith('rex.') || host.startsWith('tallboy-rex.')) {
    const service = host.startsWith('tallboy-rex.') ? 'tallboy-rex' : 'rex';
    const options: RexSocket.ClientOptions & { servername: string } = {
      headers: { host },
      servername: host,
      maxPayload: 1048576,
      perMessageDeflate: false,
    };
    return new RexSocket(
      `wss://${service}.tailscale.svc.cluster.local/api/control`,
      REX_PROTOCOL,
      options,
    );
  }
  return fleetSocket(host, 'rex');
}
export function fleetSocket(host: string, proxy: 'rex' | 'crew-rex') {
  const id = host.split('.')[0] ?? '';
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(id))
    throw Error('Invalid fleet target');
  return new RexSocket(
    `ws://${proxy}-${id}.tailscale.svc.cluster.local:${FLEET_REX_PORT}/api/control`,
    REX_PROTOCOL,
    {
      headers: { host: `${host}:${FLEET_REX_PORT}` },
      maxPayload: 1048576,
      perMessageDeflate: false,
    },
  );
}

export function consoleSockets(
  voice: TalkHandlers['websocket'],
  dial = dialRex,
): Bun.WebSocketHandler<TalkSocketData | RexSocketData> {
  return {
    maxPayloadLength: voice.maxPayloadLength,
    open(ws) {
      if (ws.data.kind === 'talk') return voice.open?.(ws as never);
      const state = ws.data;
      const peer = dial(state.host);
      state.peer = peer;
      const timeout = setTimeout(
        () => ws.close(4404, 'Rex unavailable'),
        12000,
      );
      peer.onopen = () => {
        clearTimeout(timeout);
        if (
          peer.protocol !== REX_PROTOCOL ||
          !state.allowed() ||
          ws.readyState !== 1
        ) {
          peer.close();
          ws.close(1008, 'Rex unavailable');
          return;
        }
        if (state.hello) peer.send(state.hello);
        delete state.hello;
      };
      peer.onmessage = ({ data }) => {
        if (!state.allowed()) return ws.close(1008, 'Terminal access expired');
        if (
          typeof data !== 'string' ||
          data.length > 1048576 ||
          ws.getBufferedAmount() > 1048576 ||
          ws.send(data) === 0
        )
          ws.close(1013, 'Terminal congested');
      };
      peer.once('unexpected-response', (_request, response) => {
        clearTimeout(timeout);
        if (response.statusCode === 403)
          ws.close(4403, 'Rex refused the connection');
        else ws.close(4404, 'Rex unavailable');
        response.destroy();
        peer.terminate();
      });
      peer.onerror = peer.onclose = () => {
        clearTimeout(timeout);
        if (ws.readyState === 1) ws.close(4404, 'Rex disconnected');
      };
    },
    message(ws, data) {
      if (ws.data.kind === 'talk') return voice.message(ws as never, data);
      const { peer, allowed } = ws.data;
      if (!allowed()) return ws.close(1008, 'Terminal access expired');
      if (typeof data !== 'string') return ws.close(1003, 'Text only');
      if (
        peer?.readyState === RexSocket.CONNECTING &&
        ws.data.hello === undefined
      ) {
        ws.data.hello = data;
        return;
      }
      if (peer?.readyState !== RexSocket.OPEN || peer.bufferedAmount > 262144)
        return ws.close(1013, 'Rex unavailable');
      peer.send(data);
    },
    close(ws, code, reason) {
      if (ws.data.kind === 'talk')
        return voice.close?.(ws as never, code, reason);
      ws.data.peer?.close();
    },
  };
}
