import { REX_PROTOCOL } from '@repo/rex-client';
import type { TalkHandlers, TalkSocketData } from './web-call.ts';

export const REX_PATH = '/api/rex';
export const TALLBOY_PATH = '/api/rex/tallboy';

export interface RexSocketData {
  kind: 'rex';
  host: string;
  allowed(): boolean;
  peer?: WebSocket;
  hello?: string;
}

export function dialRex(host: string): WebSocket {
  const options: Bun.WebSocketOptions = {
    protocols: [REX_PROTOCOL],
    headers: { host },
    tls: { serverName: host },
  };
  const service = host.startsWith('tallboy-rex.') ? 'tallboy-rex' : 'rex';
  return new WebSocket(
    `wss://${service}.tailscale.svc.cluster.local/api/control`,
    options as never,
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
      peer.onerror = (event) => {
        clearTimeout(timeout);
        if (
          event instanceof ErrorEvent &&
          /Expected 101 status code: 403\b/.test(event.message)
        )
          ws.close(4403, 'Rex refused the connection');
        else ws.close(4404, 'Rex disconnected');
      };
      peer.onclose = () => {
        clearTimeout(timeout);
        ws.close(4404, 'Rex disconnected');
      };
    },
    message(ws, data) {
      if (ws.data.kind === 'talk') return voice.message(ws as never, data);
      const { peer, allowed } = ws.data;
      if (!allowed()) return ws.close(1008, 'Terminal access expired');
      if (typeof data !== 'string') return ws.close(1003, 'Text only');
      if (
        peer?.readyState === WebSocket.CONNECTING &&
        ws.data.hello === undefined
      ) {
        ws.data.hello = data;
        return;
      }
      if (peer?.readyState !== WebSocket.OPEN || peer.bufferedAmount > 262144)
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
