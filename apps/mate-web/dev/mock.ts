import type { ServerWebSocket } from 'bun';
import type {
  AdminOverview,
  CodexSnapshot,
  Message,
  Thread,
  ToolCall,
} from '../src/lib/types.ts';

const PORT = Number(process.env.MOCK_PORT ?? 8787);
const me = {
  person: {
    id: 'dev',
    name: 'Dev',
    profile: 'operator',
    voice: true,
    admin: true,
  },
  profiles: ['operator', 'investigator', 'default'],
  models: [
    'openai-codex/gpt-6-sol',
    'opencode-go/qwen3.8-max',
    'opencode-go/gpt-6-luna',
  ],
  profileModels: {
    operator: 'openai-codex/gpt-6-sol',
    investigator: 'opencode-go/qwen3.8-max',
    default: 'opencode-go/qwen3.8-max',
  },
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
let mockLoginTimer: ReturnType<typeof setTimeout> | null = null;
const mockCodex: CodexSnapshot = {
  enabled: true,
  usesPrimary: true,
  model: 'openai-codex/gpt-6-sol',
  signIn: {
    state: 'good',
    expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    expired: false,
  },
  route: {
    primary: 'openai-codex/gpt-6-sol',
    thinking: 'medium',
    fallback: { model: 'opencode-go/qwen3.8-max', thinking: 'medium' },
    now: me.fallback
      ? {
          route: 'fallback',
          reason: 'paused',
          message: 'ChatGPT is paused',
          since: new Date().toISOString(),
          retryAt: new Date(Date.now() + 3_600_000).toISOString(),
          status: null,
        }
      : { route: 'primary' },
    requests: { primary: 14, fallback: 2 },
  },
  pendingLogin: null,
  proof: { ok: true, ms: 420, at: new Date().toISOString() },
  lastError: null,
};
const defaultMockVoicePrompt =
  'Voice style:\n- Loyal, sharp, dryly witty partner — calm, direct, and never bubbly.\n\nOperating stance:\n- Delegate any homelab lookup or action via start_task.';
const mockSettings = {
  voiceTranscripts: false,
  voicePrompt: defaultMockVoicePrompt,
  defaultVoicePrompt: defaultMockVoicePrompt,
  custodianEnabled: true,
  dreamsEnabled: true,
  dreamMemory: '## About the lab\n\n- An example fact.',
};

function mockOverview(): AdminOverview {
  return {
    providers: {
      codex: mockCodex,
      opencodeGo: {
        configured: true,
        readable: true,
        models: ['opencode-go/qwen3.8-max', 'opencode-go/gpt-6-luna'],
      },
    },
    settings: { ...mockSettings },
    channels: {
      web: { enabled: true, peopleCount: 2, voiceEnabled: true },
      discord: {
        configured: true,
        allowedChannels: 2,
        voiceBridgeConnected: true,
        inCall: false,
      },
      slack: { configured: true, connected: true, allowedChannels: 3 },
    },
    automation: {
      custodian: {
        configured: true,
        enabled: mockSettings.custodianEnabled,
        surface: 'web',
        schedule: 'Daily at 18:00 America/Halifax',
        canTrigger: true,
      },
      dreams: {
        configured: true,
        enabled: mockSettings.dreamsEnabled,
        surface: 'web',
        schedule: 'Nightly at 03:00 America/Halifax',
        canTrigger: true,
      },
    },
    system: {
      storeUp: true,
      githubConfigured: true,
      mcpServers: ['kthx', 'weather'],
      maxConcurrent: 6,
      maxSandboxes: 4,
      turnMinutes: 45,
      voiceModel: 'opencode-go/gpt-6-luna',
    },
  };
}

async function api(req: Request, url: URL): Promise<Response> {
  if (process.env.MOCK_FORBIDDEN === '1') {
    return json({ error: 'You are not on the household list.' }, 403);
  }
  const parts = url.pathname.split('/').filter(Boolean);
  if (url.pathname === '/api/instructions') {
    if (req.method === 'PUT') instructions = (await req.json()).text;
    return json({ text: instructions });
  }
  if (url.pathname === '/api/me') return json(me);
  if (url.pathname === '/api/admin/overview' && req.method === 'GET') {
    return json(mockOverview());
  }
  if (url.pathname === '/api/admin/providers/openai-codex/login') {
    if (req.method === 'POST') {
      mockCodex.pendingLogin = {
        state: 'waiting',
        verificationUri: 'https://auth.openai.com/codex/device',
        userCode: 'MOCK-7429',
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      };
      if (mockLoginTimer) clearTimeout(mockLoginTimer);
      mockLoginTimer = setTimeout(() => {
        mockCodex.pendingLogin = null;
        mockCodex.signIn = {
          state: 'good',
          expiresAt: new Date(Date.now() + 10 * 86_400_000).toISOString(),
          expired: false,
        };
        mockCodex.proof = { ok: true, ms: 380, at: new Date().toISOString() };
      }, 4_000);
      return json({ codex: mockCodex });
    }
    if (req.method === 'DELETE') {
      if (mockLoginTimer) clearTimeout(mockLoginTimer);
      mockCodex.pendingLogin = null;
      return json({ codex: mockCodex });
    }
  }
  if (
    url.pathname === '/api/admin/providers/openai-codex/logout' &&
    req.method === 'POST'
  ) {
    mockCodex.pendingLogin = null;
    mockCodex.signIn = { state: 'none' };
    mockCodex.proof = null;
    return json({ codex: mockCodex });
  }
  if (
    url.pathname === '/api/admin/providers/openai-codex/test' &&
    req.method === 'POST'
  ) {
    mockCodex.proof = { ok: true, ms: 310, at: new Date().toISOString() };
    return json({ codex: mockCodex });
  }
  if (url.pathname === '/api/admin/routing/pause' && req.method === 'POST') {
    const body = (await req.json()) as { minutes?: number };
    const minutes = body.minutes ?? 60;
    me.fallback = true;
    if (mockCodex.route) {
      mockCodex.route.now = {
        route: 'fallback',
        reason: 'paused',
        message: 'ChatGPT is paused',
        since: new Date().toISOString(),
        retryAt: new Date(Date.now() + minutes * 60_000).toISOString(),
        status: null,
      };
    }
    return json({ codex: mockCodex });
  }
  if (url.pathname === '/api/admin/routing/resume' && req.method === 'POST') {
    me.fallback = false;
    if (mockCodex.route) mockCodex.route.now = { route: 'primary' };
    return json({ codex: mockCodex });
  }
  if (url.pathname === '/api/admin/settings' && req.method === 'PATCH') {
    const patch = (await req.json()) as Partial<typeof mockSettings>;
    if (patch.voicePrompt !== undefined) {
      patch.voicePrompt = patch.voicePrompt.trim() || defaultMockVoicePrompt;
    }
    Object.assign(mockSettings, patch);
    return json(mockOverview());
  }
  if (
    (url.pathname === '/api/admin/automation/custodian/run' ||
      url.pathname === '/api/admin/automation/dreams/run') &&
    req.method === 'POST'
  ) {
    const job = url.pathname.includes('custodian') ? 'custodian' : 'dreamer';
    const room = newRoom(
      job === 'custodian'
        ? `Daily homelab check · ${now().slice(0, 10)}`
        : `Nightly dream · ${now().slice(0, 10)}`,
      job,
    );
    setTimeout(() => void turn(room, `Mock ${job} report`), 300);
    return json({ started: true, threadId: room.thread.id }, 202);
  }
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
