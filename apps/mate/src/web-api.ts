/**
 * The web surface's HTTP API, on a port of its own. Only this port believes
 * `Tailscale-User-Login`, and only from a peer in MATE_WEB_TRUSTED_PROXIES:
 * the tailnet Ingress's proxy, which overwrites any copy a client sends.
 */
import { z } from 'zod';
import type { Clock, Handle } from './clock.ts';
import type { WebConfig, WebVoiceConfig } from './config.ts';
import { INSTRUCTIONS_MAX, type PersonalInstructions } from './instructions.ts';
import { type Log, plain } from './log.ts';
import type { Instruments } from './metrics.ts';
import { PROFILE_UNKNOWN, STORE_DOWN } from './notices.ts';
import { type People, type PersonEntry, profilesFor } from './people.ts';
import {
  grantsWithin,
  PROFILES,
  type Profile,
  profileTag,
} from './profiles.ts';
import type { RecallSource } from './recall.ts';
import type { Turn, VoiceLane } from './speech-engine.ts';
import type { Inbound, Surface, SurfaceListener } from './surface.ts';
import { threadKey } from './surface.ts';
import type { ThreadRow, ThreadStore } from './thread-store.ts';
import { ceilingRefusal, type ThreadState, utcDay } from './threads.ts';
import {
  isVoiceProfile,
  VOICE_PROFILES,
  type VoiceProfile,
} from './voice-profiles.ts';
import { type WebEvent, WebSurface, webRef } from './web.ts';
import type { WebArchive } from './web-archive.ts';
import { TALK_PATH, talkHandlers, type WebCalls } from './web-call.ts';
import type { WebMessage, WebStore } from './web-store.ts';

export const LOGIN_HEADER = 'tailscale-user-login';
export const PING_MS = 15_000;
export const TITLE_MAX = 60;
export const PAGE_DEFAULT = 50;
export const PAGE_MAX = 200;
export const TEXT_MAX = 32_000;
export const ATTACHMENT_MAX_BYTES = 256 * 1024;
export const ATTACHMENTS_MAX = 4;
// Four attachments, the text and the JSON around them.
const BODY_MAX = 2 * 1024 * 1024;
// Longer than the ping, so an event stream outlives the idle timer.
const IDLE_TIMEOUT_S = 60;
const BINARY_TYPE =
  /^(image|audio|video|font)\/|^application\/(octet-stream|pdf|zip|gzip|x-tar|x-7z-compressed)$/;

/** What the engine gives the web surface: `Threads`, as the API sees it. */
export interface WebThreads {
  add(surface: Surface): Promise<void>;
  onMessage(message: Inbound): Promise<void>;
  onStop(key: string, userId: string, ack: () => Promise<void>): Promise<void>;
  stateOf(key: string): ThreadState | undefined;
}

export interface WebCore {
  readonly threads: WebThreads;
  readonly rows: ThreadStore;
  readonly messages: WebStore;
  readonly instructions?: PersonalInstructions;
  /** True while ChatGPT is out of reach and the fallback model answers. */
  fallback(): boolean;
  readonly models?: readonly string[];
  readonly modelFor?: (profile: string) => string;
  readonly recall?: RecallSource | null;
}

export interface WebApiDeps extends WebCore {
  readonly surface: WebSurface;
  readonly people: People;
  readonly trustedProxies: readonly string[];
  readonly clock: Clock;
  readonly log: Log;
  readonly metrics: Pick<Instruments, 'webMessage'>;
  readonly profiles?: ReadonlyMap<string, Profile>;
  readonly pingMs?: number;
  readonly defaultVoice?: () => boolean;
  readonly archive?: WebArchive;
}

/** Whether a web thread has a turn opening, queued or running, so its event bus must stay. */
export function busy(
  threads: Pick<WebThreads, 'stateOf'>,
  id: string,
): boolean {
  const state = threads.stateOf(threadKey(webRef(id)));
  return state === 'opening' || state === 'waiting' || state === 'turn';
}

export type ThreadView = {
  id: string;
  title: string;
  profile: string;
  model?: string | null;
  state: 'idle' | 'queued' | 'running' | 'closed';
  updatedAt: string;
  source?: 'slack' | 'discord';
};

const Attachment = z.strictObject({
  name: z.string().trim().min(1).max(200),
  type: z.string().max(200),
  text: z.string(),
});

const Post = z.strictObject({
  text: z.string().max(TEXT_MAX),
  attachments: z.array(Attachment).max(ATTACHMENTS_MAX).optional(),
});

const Create = Post.extend({
  profile: z.string().optional(),
  model: z.string().optional(),
});

type PostBody = z.infer<typeof Post>;

class Refusal extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 503,
    message: string,
  ) {
    super(message);
  }
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function failed(status: number, error: string): Response {
  return json({ error }, status);
}

export function title(text: string): string {
  const first = text.trim().split('\n')[0]?.trim() ?? '';
  if (!first) return 'mate';
  return first.length > TITLE_MAX ? `${first.slice(0, TITLE_MAX - 1)}…` : first;
}

function viewState(
  state: ThreadState | undefined,
  row: Pick<ThreadRow, 'state'>,
): ThreadView['state'] {
  switch (state) {
    case 'waiting':
      return 'queued';
    case 'opening':
    case 'turn':
      return 'running';
    case 'new':
    case 'idle':
    case 'rehydrating':
    case 'releasing':
      return 'idle';
    default:
      return row.state === 'open' ? 'idle' : 'closed';
  }
}

/** A run of backticks longer than any inside `text`, so the block cannot end early. */
function fence(text: string): string {
  const longest = Math.max(
    0,
    ...[...text.matchAll(/`+/g)].map((run) => run[0].length),
  );
  return '`'.repeat(Math.max(3, longest + 1));
}

/** The message as the agent reads it: the text, then each attachment fenced under its name. */
export function withFiles(body: PostBody): string {
  const blocks = (body.attachments ?? []).map((file) => {
    const marks = fence(file.text);
    return `${file.name}:\n${marks}\n${file.text}\n${marks}`;
  });
  return [body.text.trim(), ...blocks].filter(Boolean).join('\n\n');
}

function checkFiles(body: PostBody): void {
  for (const file of body.attachments ?? []) {
    if (BINARY_TYPE.test(file.type) || file.text.includes('\u0000')) {
      throw new Refusal(400, `${file.name} is not a text file`);
    }
    if (Buffer.byteLength(file.text) > ATTACHMENT_MAX_BYTES) {
      throw new Refusal(400, `${file.name} is larger than 256 KiB`);
    }
  }
  if (!withFiles(body)) throw new Refusal(400, 'the message is empty');
}

// ponytail: CIDRs are IPv4 only and an IPv6 entry must match exactly, as in
// kthx; widen when the pod network goes dual-stack.
export function trustedPeer(peer: string, trusted: readonly string[]): boolean {
  const address = peer.startsWith('::ffff:') ? peer.slice(7) : peer;
  return trusted.some((entry) => {
    const [network = '', bits] = entry.split('/');
    if (bits === undefined) return network === address;
    const width = Number(bits);
    const left = v4(network);
    const right = v4(address);
    if (left === null || right === null) return false;
    if (!Number.isInteger(width) || width < 0 || width > 32) return false;
    const mask = width === 0 ? 0 : (-1 << (32 - width)) >>> 0;
    return (left & mask) >>> 0 === (right & mask) >>> 0;
  });
}

function v4(raw: string): number | null {
  const parts = raw.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    const byte = Number(part);
    if (part === '' || !Number.isInteger(byte) || byte < 0 || byte > 255) {
      return null;
    }
    value = value * 256 + byte;
  }
  return value;
}

function frame(event: WebEvent): string {
  return `id: ${event.id}\nevent: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

/**
 * The tailnet login is ambient: the proxy adds it to whatever the person's
 * browser sends, so a page on any other site could post to mate as them. A
 * browser names the page's origin on every non-GET request and every
 * WebSocket upgrade, and no page can forge it, so those must come from mate's
 * own origin. Tailscale terminates HTTPS and forwards HTTP to mate; only
 * loopback development serves the browser over HTTP directly.
 */
export function fromMate(request: Request): boolean {
  const url = new URL(request.url);
  const expected =
    url.hostname === 'localhost' || url.hostname === '127.0.0.1'
      ? url.origin
      : `https://${url.hostname}`;
  return request.headers.get('origin') === expected;
}

const THREAD_PATH = /^\/api\/threads\/([^/]+)\/(messages|stop|events)$/;
const ARCHIVE_KEY = /^(?:discord:\d{15,22}|slack:[A-Z0-9]+:\d+\.\d+)$/;

export class WebApi {
  private readonly profiles: ReadonlyMap<string, Profile>;
  private warned = false;
  private stopped = false;

  constructor(private readonly deps: WebApiDeps) {
    this.profiles = deps.profiles ?? PROFILES;
  }

  /** Takes no more messages; reads and event streams still answer. */
  stop(): void {
    this.stopped = true;
  }

  async fetch(
    request: Request,
    server: Pick<Bun.Server<unknown>, 'requestIP'>,
  ): Promise<Response> {
    const who = this.identify(request, server);
    if (who instanceof Response) return who;
    const { pathname } = new URL(request.url);
    const { method } = request;
    if (method !== 'GET' && method !== 'HEAD' && !fromMate(request))
      return failed(403, 'a change must come from mate');
    try {
      if (pathname === '/api/me' && method === 'GET') return await this.me(who);
      if (pathname === '/api/instructions') {
        const store = this.deps.instructions?.store;
        if (!store) return failed(503, STORE_DOWN);
        if (method === 'GET') return json({ text: await store.read(who.id) });
        if (method === 'PUT') {
          if (this.stopped) return failed(503, 'mate is restarting');
          const body: unknown = await request.json().catch(() => null);
          const text =
            typeof body === 'object' &&
            body !== null &&
            'text' in body &&
            typeof body.text === 'string'
              ? body.text.trim()
              : null;
          if (text === null || text.length > INSTRUCTIONS_MAX)
            return failed(400, `Enter up to ${INSTRUCTIONS_MAX} characters.`);
          await store.write(who.id, text);
          return json({ text });
        }
      }
      if (pathname === '/api/threads') {
        if (method === 'GET') return await this.list(who);
        if (method === 'POST') return await this.create(who, request);
      }
      const match = THREAD_PATH.exec(pathname);
      if (match) {
        const [, encoded = '', action] = match;
        let id: string;
        try {
          id = decodeURIComponent(encoded);
        } catch {
          return failed(404, 'no such thread');
        }
        const row = ARCHIVE_KEY.test(id)
          ? await this.ownedArchive(who, id)
          : await this.owned(who, id);
        if (
          row.ref.surface !== 'web' &&
          (action !== 'messages' || method !== 'GET')
        )
          return failed(404, 'no such route');
        if (action === 'messages' && method === 'GET') {
          return await this.page(row, new URL(request.url).searchParams);
        }
        if (action === 'messages' && method === 'POST') {
          return await this.reply(who, row, request);
        }
        if (action === 'stop' && method === 'POST') {
          await this.deps.threads.onStop(row.key, who.id, async () => {});
          return json({}, 202);
        }
        if (action === 'events' && method === 'GET') {
          return this.events(id, request);
        }
      }
      return failed(404, 'no such route');
    } catch (error) {
      if (error instanceof Refusal) return failed(error.status, error.message);
      this.deps.log.warn('a web request failed', {
        person: who.id,
        error: plain(error),
      });
      return failed(503, STORE_DOWN);
    }
  }

  private identify(
    request: Request,
    server: Pick<Bun.Server<unknown>, 'requestIP'>,
  ): PersonEntry | Response {
    const peer = server.requestIP(request)?.address ?? '';
    if (!peer || !trustedPeer(peer, this.deps.trustedProxies)) {
      if (!this.warned) {
        this.warned = true;
        this.deps.log.warn(
          'the web port refused a peer outside MATE_WEB_TRUSTED_PROXIES',
          { peer },
        );
      }
      return failed(403, 'this port answers only the tailnet proxy');
    }
    const login = request.headers.get(LOGIN_HEADER)?.trim().toLowerCase();
    if (!login) return failed(403, 'no tailnet login came with the request');
    const person = this.deps.people.signedIn(login);
    if (!person) return failed(403, 'mate does not know this tailnet login');
    return person;
  }

  private async me(person: PersonEntry): Promise<Response> {
    const { rows, clock } = this.deps;
    const defaultVoice = this.deps.defaultVoice?.() === true;
    return json({
      person: {
        id: person.id,
        name: person.name,
        profile: person.profile,
        voice: person.voiceId !== null || defaultVoice,
      },
      ...(defaultVoice
        ? {
            voiceProfiles: Object.entries(VOICE_PROFILES).map(
              ([id, { label }]) => ({ id, label }),
            ),
          }
        : {}),
      profiles: profilesFor(person, this.profiles),
      models: this.deps.models ?? [],
      ...(this.deps.modelFor
        ? {
            profileModels: Object.fromEntries(
              profilesFor(person, this.profiles).map((id) => [
                id,
                this.deps.modelFor?.(id) ?? '',
              ]),
            ),
          }
        : {}),
      turnsToday: await rows.personTurns(person.id, utcDay(clock.now())),
      dailyTurns: person.dailyTurns,
      fallback: this.deps.fallback(),
    });
  }

  private async list(person: PersonEntry): Promise<Response> {
    const rows = await this.deps.rows.list({
      surface: 'web',
      person: person.id,
    });
    const firsts = await this.deps.messages.firsts(rows.map((r) => r.ref.id));
    const views = rows.map((row) =>
      this.view(row, firsts.get(row.ref.id) ?? ''),
    );
    if (this.deps.archive) {
      const archive = this.deps.archive;
      const others = await this.deps.rows.list({});
      const candidates = others
        .filter(
          (row) =>
            row.ref.surface !== 'web' &&
            this.profiles.get(row.profile)?.mode === 'interactive',
        )
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 25);
      for (let offset = 0; offset < candidates.length; offset += 4) {
        const found = await Promise.all(
          candidates.slice(offset, offset + 4).map(async (row) => {
            if (
              row.ref.surface === 'web' ||
              !(await archive.owns(row, person.id))
            )
              return null;
            const title = await archive
              .title(row)
              .catch(() => `${row.ref.surface} conversation`);
            return {
              ...this.view(row, title),
              id: row.key,
              source: row.ref.surface,
            };
          }),
        );
        views.push(
          ...found.filter(
            (view): view is NonNullable<typeof view> => view !== null,
          ),
        );
      }
    }
    views.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return json({ threads: views });
  }

  private view(row: ThreadRow, first: string): ThreadView {
    return {
      id: row.ref.id,
      title: title(first),
      profile: row.profile,
      model: row.model ?? this.deps.modelFor?.(row.profile) ?? null,
      state: viewState(this.deps.threads.stateOf(row.key), row),
      updatedAt: new Date(row.updatedAt).toISOString(),
    };
  }

  private async body<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      throw new Refusal(400, 'the body is not JSON');
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Refusal(
        400,
        `${issue?.path.join('.') || 'the body'}: ${issue?.message ?? 'is invalid'}`,
      );
    }
    return parsed.data;
  }

  /** The profile a new thread runs as, or the line that refuses the one asked for. */
  private choose(
    person: PersonEntry,
    asked: string | null,
  ): { profile: string; refusal: string | null } {
    const own = { profile: person.profile, refusal: null };
    if (!asked) return own;
    const wanted = this.profiles.get(asked);
    if (wanted?.mode !== 'interactive') {
      const chat = profilesFor(person, this.profiles)
        .map((id) => `+${id}`)
        .join(', ');
      return {
        ...own,
        refusal: `${PROFILE_UNKNOWN} +${asked} — open one with ${chat}`,
      };
    }
    const ceiling = this.profiles.get(person.profile);
    if (!ceiling || !grantsWithin(wanted.grants, ceiling.grants)) {
      return { ...own, refusal: ceilingRefusal(asked, person.profile) };
    }
    return { profile: asked, refusal: null };
  }

  private async create(
    person: PersonEntry,
    request: Request,
  ): Promise<Response> {
    if (this.stopped) throw new Refusal(503, 'mate is restarting');
    const body = await this.body(request, Create);
    checkFiles(body);
    const tag = profileTag(body.text);
    if (body.profile && tag && tag.id !== body.profile) {
      throw new Refusal(
        400,
        `the message asks for +${tag.id} and the body for ${body.profile}`,
      );
    }
    const { profile, refusal } = this.choose(
      person,
      body.profile ?? tag?.id ?? null,
    );
    const id = crypto.randomUUID();
    const ref = webRef(id);
    if (body.model && !(this.deps.models ?? []).includes(body.model)) {
      throw new Refusal(400, 'this model is not available');
    }
    await this.deps.rows.create(ref, profile, person.id, body.model);
    const content = withFiles(body);
    const message = await this.deps.surface.store(id, {
      role: 'user',
      author: person.id,
      text: content,
    });
    this.deps.metrics.webMessage(person.id, 'thread');
    if (refusal) await this.deps.surface.post(ref, refusal);
    else await this.deliver(person, id, message, content);
    const row = await this.deps.rows.get(threadKey(ref));
    if (!row) throw new Error('a new web thread has no row');
    return json({ thread: this.view(row, content) }, 201);
  }

  private async reply(
    person: PersonEntry,
    row: ThreadRow,
    request: Request,
  ): Promise<Response> {
    if (this.stopped) throw new Refusal(503, 'mate is restarting');
    const body = await this.body(request, Post);
    checkFiles(body);
    const content = withFiles(body);
    const message = await this.deps.surface.store(row.ref.id, {
      role: 'user',
      author: person.id,
      text: content,
    });
    this.deps.metrics.webMessage(person.id, 'reply');
    await this.deliver(person, row.ref.id, message, content);
    return json({ message }, 202);
  }

  private async deliver(
    person: PersonEntry,
    threadId: string,
    message: WebMessage,
    content: string,
  ): Promise<void> {
    await this.deps.threads.onMessage({
      surface: 'web',
      id: message.id,
      channelId: webRef(threadId).channelId,
      threadId,
      authorId: person.id,
      authorIsBot: false,
      content,
      mentionsMe: false,
    });
  }

  /** Authenticate a call exactly as an API request, then bind it to its owner's thread. */
  async call(
    request: Request,
    server: Bun.Server<unknown>,
    upgrade: (
      person: PersonEntry,
      thread: string,
      voiceProfile: VoiceProfile | null,
      history: readonly Turn[],
    ) => Response | undefined,
  ): Promise<Response | undefined> {
    const who = this.identify(request, server);
    if (who instanceof Response) return who;
    if (this.stopped) return failed(503, 'mate is restarting');
    if (
      request.method !== 'GET' ||
      request.headers.get('upgrade')?.toLowerCase() !== 'websocket'
    )
      return failed(426, 'a call needs a WebSocket upgrade');
    if (!fromMate(request)) return failed(403, 'a call must come from mate');
    try {
      const params = new URL(request.url).searchParams;
      const voiceProfile = params.get('voiceProfile');
      if (voiceProfile !== null && !isVoiceProfile(voiceProfile))
        return failed(400, 'invalid voice profile');
      const raw = params.get('thread');
      if (raw && !/^[0-9a-f-]{36}$/i.test(raw))
        return failed(400, 'invalid thread');
      let thread = raw;
      if (thread) await this.owned(who, thread);
      else {
        thread = crypto.randomUUID();
        await this.deps.rows.create(webRef(thread), who.profile, who.id);
      }
      const history: Turn[] = raw
        ? (await this.deps.messages.page(thread, { limit: 30 }))
            .reverse()
            .filter(
              (line) =>
                line.text.trim() &&
                line.role !== 'notice' &&
                (line.role !== 'user' || line.author === who.id),
            )
            .map((line) => ({
              role: line.role === 'user' ? 'user' : 'agent',
              content: line.text.slice(0, 1_500),
            }))
        : [];
      return upgrade(who, thread, voiceProfile, history);
    } catch (error) {
      if (error instanceof Refusal) return failed(error.status, error.message);
      this.deps.log.warn('a web call failed', {
        person: who.id,
        error: plain(error),
      });
      return failed(503, STORE_DOWN);
    }
  }

  /** A direct archive read rechecks the platform root, even when the row was listed earlier. */
  private async ownedArchive(
    person: PersonEntry,
    key: string,
  ): Promise<ThreadRow> {
    const row = await this.deps.rows.get(key);
    if (
      !row ||
      row.key !== key ||
      !(await this.deps.archive?.owns(row, person.id))
    )
      throw new Refusal(404, 'no such thread');
    return row;
  }

  /** The person's own web thread, or a 404 that says nothing of anyone else's. */
  private async owned(person: PersonEntry, id: string): Promise<ThreadRow> {
    const row = await this.deps.rows.get(threadKey(webRef(id)));
    if (!row || row.person !== person.id) {
      throw new Refusal(404, 'no such thread');
    }
    return row;
  }

  private async page(
    row: ThreadRow,
    params: URLSearchParams,
  ): Promise<Response> {
    const before = params.get('before') ?? undefined;
    const validBefore =
      row.ref.surface === 'web'
        ? /^\d{1,15}$/.test(before ?? '')
        : row.ref.surface === 'slack'
          ? /^\d+\.\d+$/.test(before ?? '')
          : /^\d{15,22}$/.test(before ?? '');
    if (before !== undefined && !validBefore) {
      throw new Refusal(400, 'before must be a message id');
    }
    const rawLimit = params.get('limit');
    const limit = rawLimit === null ? PAGE_DEFAULT : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > PAGE_MAX) {
      throw new Refusal(
        400,
        `limit must be a whole number from 1 to ${PAGE_MAX}`,
      );
    }
    if (row.ref.surface !== 'web')
      return json(
        (await this.deps.archive?.page(row, before, limit)) ?? {
          messages: [],
          hasEarlier: false,
        },
      );
    const page = await this.deps.messages.page(row.ref.id, { before, limit });
    return json({ messages: page.reverse(), hasEarlier: page.length >= limit });
  }

  private events(id: string, request: Request): Response {
    const { clock } = this.deps;
    const bus = this.deps.surface.bus(id);
    const header = request.headers.get('last-event-id');
    const encoder = new TextEncoder();
    let cleanup = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        let ping: Handle | null = null;
        let unlisten = () => {};
        let open = true;
        const write = (text: string) => {
          if (!open) return;
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            cleanup();
          }
        };
        cleanup = () => {
          if (!open) return;
          open = false;
          unlisten();
          if (ping) clock.cancel(ping);
        };
        const tick = () => {
          write(': ping\n\n');
          ping = clock.after(this.deps.pingMs ?? PING_MS, tick);
        };
        write(': open\n\n');
        if (header !== null) {
          const last = Number(header.trim());
          const caught = Number.isSafeInteger(last)
            ? bus.since(last)
            : ({ reset: true, head: bus.last } as const);
          if (caught.reset) {
            write(frame({ id: caught.head, event: 'reset', data: {} }));
          } else {
            for (const event of caught.events) write(frame(event));
          }
        }
        unlisten = bus.listen((event) => write(frame(event)));
        ping = clock.after(this.deps.pingMs ?? PING_MS, tick);
        request.signal.addEventListener('abort', () => cleanup());
      },
      cancel: () => cleanup(),
    });
    return new Response(stream, {
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        'x-accel-buffering': 'no',
      },
    });
  }
}

export interface WebListener extends SurfaceListener {
  /** The port it listens on once started. */
  readonly port: number | null;
}

export interface WebSideOptions {
  readonly config: WebConfig;
  readonly people: People;
  readonly clock: Clock;
  readonly log: Log;
  readonly metrics: Pick<Instruments, 'webMessage'>;
  readonly voice?: WebVoiceConfig | null;
  readonly archive?: WebArchive;
}

/** The web surface before the engine exists: the registry, and how to open it on the engine. */
export interface WebSide {
  readonly people: People;
  open(core: WebCore): WebListener;
  setLane(lane: VoiceLane | null): void;
}

export function webSide(options: WebSideOptions): WebSide {
  const { config, people, clock, log, metrics } = options;
  let lane: VoiceLane | null = null;
  let active: WebCalls | null = null;
  return {
    people,
    setLane(next) {
      lane = next;
      active?.setLane(next);
    },
    open(core) {
      const surface = new WebSurface({
        people,
        store: core.messages,
        clock,
        log,
        busy: (id) => busy(core.threads, id),
      });
      const handlers = talkHandlers({
        config: options.voice ?? null,
        clock,
        log,
        ...(core.instructions ? { instructions: core.instructions } : {}),
        work: (person, thread) => ({
          startTask: async (task, onResult) => {
            const message = await surface.store(thread, {
              role: 'user',
              author: person.id,
              text: `voice: ${task}`,
            });
            await core.threads.onMessage({
              surface: 'web',
              id: message.id,
              channelId: webRef(thread).channelId,
              threadId: thread,
              authorId: person.id,
              authorIsBot: false,
              content: task,
              onResult,
              mentionsMe: false,
            });
            return threadKey(webRef(thread));
          },
          threadState: (key) => core.threads.stateOf(key),
          recall: null,
          now: () => clock.now(),
        }),
        transcript: (person, thread, role, text) => {
          void surface
            .store(thread, {
              role: role === 'agent' ? 'assistant' : 'user',
              author: role === 'agent' ? 'mate' : person.id,
              text,
            })
            .catch((error: unknown) =>
              log.warn('a call line could not be stored', {
                person: person.id,
                error: plain(error),
              }),
            );
        },
      });
      const api = new WebApi({
        ...core,
        surface,
        people,
        trustedProxies: config.trustedProxies,
        clock,
        log,
        metrics,
        defaultVoice: () => handlers.available(),
        ...(options.archive ? { archive: options.archive } : {}),
      });
      active = handlers.calls;
      active?.setLane(lane);
      let server: Bun.Server<unknown> | null = null;
      return {
        get port() {
          return server?.port ?? null;
        },
        async start() {
          await core.threads.add(surface);
          server = Bun.serve({
            port: config.port,
            idleTimeout: IDLE_TIMEOUT_S,
            maxRequestBodySize: BODY_MAX,
            fetch: (request, served) =>
              new URL(request.url).pathname === TALK_PATH
                ? handlers.available()
                  ? api.call(
                      request,
                      served,
                      (person, thread, voiceProfile, history) =>
                        handlers.upgrade(
                          request,
                          served,
                          person,
                          thread,
                          voiceProfile,
                          history,
                        ),
                    )
                  : Response.json(
                      { error: 'Voice calls are off.' },
                      { status: 503 },
                    )
                : api.fetch(request, served),
            websocket: handlers.websocket,
          });
          log.info('the web surface is listening', {
            port: server.port,
            people: people.ids.size,
          });
        },
        stop() {
          api.stop();
          active?.stop();
          active = null;
        },
        async close() {
          await server?.stop(true);
        },
      };
    },
  };
}
