/**
 * A stand-in for mate's web and talk ports, for `bun run dev`. It keeps
 * threads in memory, answers every message with a canned streamed turn, and
 * answers a call with a tone. MOCK_FORBIDDEN=1 serves the 403 page.
 */
import type { ServerWebSocket } from 'bun';
import type { Message, Thread, ToolCall } from '../src/lib/types.ts';

const PORT = Number(process.env.MOCK_PORT ?? 8787);
const me = {
  person: { id: 'dev', name: 'Dev', profile: 'operator', voice: true },
  profiles: ['operator', 'investigator', 'household'],
  turnsToday: 3,
  dailyTurns: 200,
  fallback: process.env.MOCK_FALLBACK === '1',
};

type Frame = { id: number; event: string; data: unknown };
type Room = {
  thread: Thread;
  messages: Message[];
  ring: Frame[];
  seq: number;
  listeners: Set<(frame: Frame) => void>;
  stop?: () => void;
};
const rooms = new Map<string, Room>();
const now = () => new Date().toISOString();
const json = (body: unknown, status = 200) => Response.json(body, { status });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function emit(room: Room, event: string, data: unknown) {
  const frame = { id: ++room.seq, event, data };
  room.ring = [...room.ring, frame].slice(-500);
  for (const listener of room.listeners) listener(frame);
}

function store(room: Room, message: Omit<Message, 'id' | 'createdAt'>) {
  const stored = { ...message, id: crypto.randomUUID(), createdAt: now() };
  room.messages.push(stored);
  room.thread.updatedAt = stored.createdAt;
  return stored;
}

function newRoom(title: string, profile: string): Room {
  const thread: Thread = {
    id: crypto.randomUUID(),
    title,
    profile,
    state: 'idle',
    updatedAt: now(),
  };
  const room: Room = {
    thread,
    messages: [],
    ring: [],
    seq: 0,
    listeners: new Set(),
  };
  rooms.set(thread.id, room);
  return room;
}

async function turn(room: Room, text: string) {
  let stopped = false;
  room.stop = () => {
    stopped = true;
  };
  room.thread.state = 'running';
  emit(room, 'working', {});
  const tool: ToolCall = {
    id: crypto.randomUUID(),
    title: 'search the wiki',
    state: 'in_progress',
  };
  emit(room, 'tool', tool);
  const words =
    `You said "${text.slice(0, 80)}". Here is a **mock** answer with a list:\n\n- one\n- two\n\nAnd a little \`code\`.`.split(
      ' ',
    );
  let answer = '';
  for (const [i, word] of words.entries()) {
    if (stopped) break;
    await sleep(120);
    answer += `${i ? ' ' : ''}${word}`;
    emit(room, 'live', {
      text: answer,
      status: i < 6 ? 'searching the wiki' : 'writing',
    });
    if (i === 6) {
      tool.state = 'complete';
      emit(room, 'tool', tool);
      emit(room, 'step', { text: 'read docs/apps/mate' });
    }
  }
  const final = store(room, {
    role: 'assistant',
    author: 'mate',
    text: answer,
    tools: [tool],
    steps: ['read docs/apps/mate'],
    outcome: stopped ? 'stopped' : 'done',
  });
  room.thread.state = 'idle';
  room.stop = undefined;
  emit(room, 'final', final);
}

function events(room: Room, lastId: number): Response {
  let close = () => {};
  const stream = new ReadableStream<string>({
    start(controller) {
      const send = (f: Frame) =>
        controller.enqueue(
          `id: ${f.id}\nevent: ${f.event}\ndata: ${JSON.stringify(f.data)}\n\n`,
        );
      const oldest = room.ring[0]?.id ?? room.seq + 1;
      if (lastId && lastId + 1 < oldest)
        controller.enqueue('event: reset\ndata: {}\n\n');
      else for (const f of room.ring) if (f.id > lastId && lastId) send(f);
      room.listeners.add(send);
      const ping = setInterval(() => controller.enqueue(': ping\n\n'), 15_000);
      close = () => {
        clearInterval(ping);
        room.listeners.delete(send);
      };
    },
    cancel: () => close(),
  });
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
    },
  });
}

let instructions = '';

async function api(req: Request, url: URL): Promise<Response> {
  if (process.env.MOCK_FORBIDDEN === '1') {
    return json({ error: 'You are not on the household list.' }, 403);
  }
  const parts = url.pathname.split('/').filter(Boolean); // api, threads, id, verb
  if (url.pathname === '/api/instructions') {
    if (req.method === 'PUT') instructions = (await req.json()).text;
    return json({ text: instructions });
  }
  if (url.pathname === '/api/me') return json(me);
  if (url.pathname === '/api/threads' && req.method === 'GET') {
    const threads = [...rooms.values()]
      .map((r) => r.thread)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return json({ threads });
  }
  if (url.pathname === '/api/threads' && req.method === 'POST') {
    const body = (await req.json()) as { text: string; profile?: string };
    const room = newRoom(
      body.text.slice(0, 40) || 'New chat',
      body.profile ?? me.person.profile,
    );
    store(room, {
      role: 'user',
      author: me.person.id,
      text: body.text,
      tools: [],
      steps: [],
      outcome: null,
    });
    room.thread.state = 'queued';
    setTimeout(() => void turn(room, body.text), 300);
    return json({ thread: room.thread }, 201);
  }
  const room = rooms.get(parts[2] ?? '');
  if (!room) return json({ error: 'No such thread.' }, 404);
  const verb = parts[3];
  if (verb === 'messages' && req.method === 'GET') {
    const limit = Number(url.searchParams.get('limit') ?? 50);
    const before = url.searchParams.get('before');
    const end = before
      ? room.messages.findIndex((m) => m.id === before)
      : room.messages.length;
    return json({
      messages: room.messages.slice(Math.max(0, end - limit), end),
      hasEarlier: end > limit,
    });
  }
  if (verb === 'messages' && req.method === 'POST') {
    if (room.thread.state === 'running')
      return json({ error: 'A turn is already running.' }, 409);
    const body = (await req.json()) as { text: string };
    const message = store(room, {
      role: 'user',
      author: me.person.id,
      text: body.text,
      tools: [],
      steps: [],
      outcome: null,
    });
    emit(room, 'message', message);
    setTimeout(() => void turn(room, body.text), 300);
    return json({ message }, 202);
  }
  if (verb === 'stop' && req.method === 'POST') {
    room.stop?.();
    return json({}, 202);
  }
  if (verb === 'events') {
    return events(room, Number(req.headers.get('last-event-id') ?? 0));
  }
  return json({ error: 'Not found.' }, 404);
}

/** One second of a 330 Hz tone as PCM s16le mono 24 kHz, in 40 ms chunks. */
function tone(): Uint8Array[] {
  const samples = 24_000;
  const bytes = new DataView(new ArrayBuffer(samples * 2));
  for (let i = 0; i < samples; i++) {
    bytes.setInt16(
      i * 2,
      Math.sin((2 * Math.PI * 330 * i) / 24_000) * 6000,
      true,
    );
  }
  const all = new Uint8Array(bytes.buffer);
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < all.length; i += 1920)
    chunks.push(all.slice(i, i + 1920));
  return chunks;
}

type Talk = { room: Room; frames: number };

const server = Bun.serve<Talk>({
  port: PORT,
  fetch(req, srv) {
    const url = new URL(req.url);
    if (url.pathname === '/talk') {
      const id = url.searchParams.get('thread');
      const room = (id && rooms.get(id)) || newRoom('Call', me.person.profile);
      return srv.upgrade(req, { data: { room, frames: 0 } })
        ? undefined
        : json({ error: 'Expected a WebSocket.' }, 400);
    }
    if (url.pathname.startsWith('/api/')) return api(req, url);
    return json({ error: 'Not found.' }, 404);
  },
  websocket: {
    open(ws: ServerWebSocket<Talk>) {
      ws.send(
        JSON.stringify({ type: 'ready', thread: ws.data.room.thread.id }),
      );
    },
    async message(ws: ServerWebSocket<Talk>, data) {
      if (typeof data === 'string') {
        if (JSON.parse(data).type === 'hangup') {
          ws.send(JSON.stringify({ type: 'ended', reason: 'hangup' }));
          ws.close(1000);
        }
        return;
      }
      ws.data.frames++;
      if (ws.data.frames % 50 === 0) {
        ws.send(
          JSON.stringify({
            type: 'heard',
            text: `heard ${ws.data.frames / 50} s`,
            final: false,
          }),
        );
      }
      if (ws.data.frames % 250 === 0) {
        ws.send(
          JSON.stringify({
            type: 'heard',
            text: 'five seconds of you',
            final: true,
          }),
        );
        ws.send(JSON.stringify({ type: 'saying', text: 'Here is a tone.' }));
        for (const chunk of tone()) {
          ws.send(chunk);
          await sleep(35);
        }
      }
    },
  },
});

console.log(`mate-web mock on http://localhost:${server.port}`);
