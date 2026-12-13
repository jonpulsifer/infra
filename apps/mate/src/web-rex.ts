import type { TalkHandlers, TalkSocketData } from './web-call.ts';

export const REX_PATH = '/api/rex';

export interface RexSocketData {
  kind: 'rex';
  person: string;
  host: boolean;
  allowed(): boolean;
}

type Socket = Bun.ServerWebSocket<RexSocketData>;

export function consoleSockets(
  voice: TalkHandlers['websocket'],
): Bun.WebSocketHandler<TalkSocketData | RexSocketData> {
  const hosts = new Map<string, Socket>();
  const browsers = new Map<string, Socket>();
  const send = (peer: Socket, data: string) => {
    if (peer.getBufferedAmount() > 256 * 1024 || peer.send(data) === 0)
      peer.close(1013, 'Terminal congested');
  };
  return {
    maxPayloadLength: voice.maxPayloadLength,
    open(ws) {
      if (ws.data.kind === 'talk') return voice.open?.(ws as never);
      const { person, host } = ws.data;
      const peers = host ? hosts : browsers;
      if (peers.has(person)) return ws.close(4409, 'Already connected');
      if (!host && !hosts.has(person)) return ws.close(4404, 'Rex offline');
      peers.set(person, ws as Socket);
      if (!host) send(ws as Socket, '{"type":"ready"}');
    },
    message(ws, data) {
      if (ws.data.kind === 'talk') return voice.message(ws as never, data);
      const { person, host } = ws.data;
      if ((host ? hosts : browsers).get(person) !== ws) return;
      if (!ws.data.allowed()) return ws.close(1008, 'Terminal access expired');
      if (typeof data !== 'string') return ws.close(1003, 'Text only');
      const peer = (host ? browsers : hosts).get(person);
      if (peer) send(peer, data);
    },
    close(ws, code, reason) {
      if (ws.data.kind === 'talk')
        return voice.close?.(ws as never, code, reason);
      const { person, host } = ws.data;
      const peers = host ? hosts : browsers;
      if (peers.get(person) !== ws) return;
      peers.delete(person);
      if (host) browsers.get(person)?.close(4404, 'Rex disconnected');
      else {
        const bridge = hosts.get(person);
        if (bridge) send(bridge, '{"type":"detach"}');
      }
    },
  };
}
