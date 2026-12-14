import { REX_PROTOCOL } from '@repo/rex-client';
import RexSocket from 'rex-ws';
import type { TalkHandlers, TalkSocketData } from './web-call.ts';

export const REX_PATH = '/api/rex';
export const TALLBOY_PATH = '/api/rex/tallboy';

export interface RexSocketData {
  kind: 'rex';
  host: string;
  allowed(): boolean;
  peer?: RexSocket;
  hello?: string;
}

export function dialRex(host: string): RexSocket {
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
