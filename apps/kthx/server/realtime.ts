import { type SkySocketData, skyClose, skyMessage, skyOpen } from './sky.ts';

export const MAX_FRAME_BYTES = 16 * 1024;
export const MAX_FRAME_DOC_BYTES = 16 * 1024;
export const MAX_ROOMS = 32;
export const MAX_SUBSCRIPTIONS = 32;
export const MAX_ROOM_MEMBERS = 256;
export const MAX_SOCKETS_PER_VISITOR = 8;
export const MAX_SOCKETS_PER_ADDRESS = 32;
const FRAMES_PER_SECOND = 20;
const MAX_ROOM_CHARS = 128;

export interface SocketPerson {
  readonly id: string;
  readonly name: string;
}

export interface SocketData {
  readonly kind: 'kthx';
  readonly site: string;
  readonly me: string;
  readonly person?: SocketPerson;
  readonly address: string | null;
  readonly rooms: Set<string>;
  readonly subscriptions: Set<string>;
  budget: { tokens: number; at: number };
}

export type AnySocketData = SocketData | SkySocketData;

type Socket = Bun.ServerWebSocket<SocketData>;
type AnySocket = Bun.ServerWebSocket<AnySocketData>;

const collectionTopic = (site: string, collection: string) =>
  `kthx:${site}:c:${collection}`;
const roomTopic = (site: string, room: string) => `kthx:${site}:r:${room}`;

const presence = new Map<string, Map<string, number>>();
const peerPeople = new Map<string, Map<string, SocketPerson>>();
const sockets = new Map<string, number>();

function bump(key: string, by: number): number {
  const next = (sockets.get(key) ?? 0) + by;
  if (next <= 0) sockets.delete(key);
  else sockets.set(key, next);
  return next;
}

export function socketsFull(
  site: string,
  me: string,
  address: string | null,
): boolean {
  if ((sockets.get(`${site}:v:${me}`) ?? 0) >= MAX_SOCKETS_PER_VISITOR) {
    return true;
  }
  return (
    address !== null &&
    (sockets.get(`${site}:a:${address}`) ?? 0) >= MAX_SOCKETS_PER_ADDRESS
  );
}

export function publishDocument(
  server: Bun.Server<unknown> | undefined,
  site: string,
  frame: Record<string, unknown>,
  collection: string,
): void {
  server?.publish(collectionTopic(site, collection), JSON.stringify(frame));
}

export function framed(document: Record<string, unknown>): unknown {
  const text = JSON.stringify(document);
  return Buffer.byteLength(text) <= MAX_FRAME_DOC_BYTES ? document : undefined;
}

export const websocket = {
  idleTimeout: 120,
  maxPayloadLength: MAX_FRAME_BYTES,

  open(socket: AnySocket): void {
    if (socket.data.kind === 'sky') {
      skyOpen(socket as Bun.ServerWebSocket<SkySocketData>);
      return;
    }
    const { site, me, address } = socket.data;
    bump(`${site}:v:${me}`, 1);
    if (address !== null) bump(`${site}:a:${address}`, 1);
  },

  message(socket: AnySocket, raw: string | Buffer): void {
    if (socket.data.kind === 'sky') {
      skyMessage(socket as Bun.ServerWebSocket<SkySocketData>, raw);
      return;
    }
    const state = socket.data;
    if (raw.length > MAX_FRAME_BYTES || !affordable(state)) return;
    let frame: unknown;
    try {
      frame = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (typeof frame !== 'object' || frame === null) return;
    const { t, room, collection, data } = frame as Record<string, unknown>;

    if (t === 'ping') {
      socket.send('{"t":"pong"}');
      return;
    }
    if (t === 'sub' || t === 'unsub') {
      if (typeof collection !== 'string' || collection === '') return;
      const topic = collectionTopic(state.site, collection);
      if (t === 'unsub') {
        state.subscriptions.delete(collection);
        socket.unsubscribe(topic);
        return;
      }
      if (
        state.subscriptions.has(collection) ||
        state.subscriptions.size < MAX_SUBSCRIPTIONS
      ) {
        state.subscriptions.add(collection);
        socket.subscribe(topic);
      }
      return;
    }
    if (
      typeof room !== 'string' ||
      room.length === 0 ||
      room.length > MAX_ROOM_CHARS
    ) {
      return;
    }
    if (t === 'join') {
      if (state.rooms.size < MAX_ROOMS || state.rooms.has(room)) {
        join(socket as Socket, state, room);
      }
    } else if (t === 'leave') {
      leave(socket as Socket, state, room);
    } else if (t === 'send' && state.rooms.has(room)) {
      socket.publish(
        roomTopic(state.site, room),
        JSON.stringify({
          t: 'msg',
          room,
          from: state.me,
          data,
          ...(state.person === undefined ? {} : { person: state.person }),
        }),
      );
    }
  },

  close(socket: AnySocket): void {
    if (socket.data.kind === 'sky') {
      skyClose(socket as Bun.ServerWebSocket<SkySocketData>);
      return;
    }
    const { site, me, address, rooms } = socket.data;
    for (const room of [...rooms]) leave(socket as Socket, socket.data, room);
    bump(`${site}:v:${me}`, -1);
    if (address !== null) bump(`${site}:a:${address}`, -1);
  },
};

function affordable(state: SocketData, now = Date.now()): boolean {
  const budget = state.budget;
  budget.tokens = Math.min(
    FRAMES_PER_SECOND,
    budget.tokens + ((now - budget.at) / 1000) * FRAMES_PER_SECOND,
  );
  budget.at = now;
  if (budget.tokens < 1) return false;
  budget.tokens -= 1;
  return true;
}

function join(socket: Socket, state: SocketData, room: string): void {
  const topic = roomTopic(state.site, room);
  const peers = presence.get(topic) ?? new Map<string, number>();
  presence.set(topic, peers);
  if (state.person !== undefined) {
    const people = peerPeople.get(topic) ?? new Map<string, SocketPerson>();
    peerPeople.set(topic, people);
    people.set(state.me, state.person);
  }
  if (!state.rooms.has(room)) {
    if (peers.size >= MAX_ROOM_MEMBERS && !peers.has(state.me)) return;
    state.rooms.add(room);
    socket.subscribe(topic);
    const count = (peers.get(state.me) ?? 0) + 1;
    peers.set(state.me, count);
    if (count === 1) {
      socket.publish(
        topic,
        JSON.stringify({
          t: 'join',
          room,
          peer: state.me,
          ...(state.person === undefined ? {} : { person: state.person }),
        }),
      );
    }
  }
  const people = peerPeople.get(topic);
  const peerInfo: Record<string, SocketPerson> = {};
  if (people !== undefined) {
    for (const peerId of peers.keys()) {
      const person = people.get(peerId);
      if (person !== undefined) peerInfo[peerId] = person;
    }
  }
  socket.send(
    JSON.stringify({
      t: 'peers',
      room,
      peers: [...peers.keys()],
      ...(Object.keys(peerInfo).length > 0 ? { peerInfo } : {}),
    }),
  );
}

function leave(socket: Socket, state: SocketData, room: string): void {
  if (!state.rooms.delete(room)) return;
  const topic = roomTopic(state.site, room);
  socket.unsubscribe(topic);
  const peers = presence.get(topic);
  if (peers === undefined) return;
  const count = (peers.get(state.me) ?? 1) - 1;
  if (count > 0) {
    peers.set(state.me, count);
    return;
  }
  peers.delete(state.me);
  if (peers.size === 0) presence.delete(topic);
  const people = peerPeople.get(topic);
  if (people !== undefined) {
    people.delete(state.me);
    if (people.size === 0) peerPeople.delete(topic);
  }
  socket.publish(topic, JSON.stringify({ t: 'leave', room, peer: state.me }));
}
