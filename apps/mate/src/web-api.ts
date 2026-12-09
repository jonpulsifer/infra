import { z } from 'zod';
import type { McpBridge } from './brain-inputs.ts';
import { PAUSE_DEFAULT_MINUTES, PAUSE_MAX_MINUTES } from './chatgpt.ts';
import type { Clock, Handle } from './clock.ts';
import type { WebConfig, WebVoiceConfig } from './config.ts';
import { isDiscordCall } from './discord-call.ts';
import { INSTRUCTIONS_MAX, type PersonalInstructions } from './instructions.ts';
import type { LeetifyClient } from './leetify.ts';
import { type Log, plain } from './log.ts';
import type { Instruments } from './metrics.ts';
import { PROFILE_UNKNOWN, STORE_DOWN } from './notices.ts';
import { OidcTokenVerifier, type ProxyTokenVerifier } from './oidc.ts';
import { type People, type PersonEntry, profilesFor } from './people.ts';
import {
  grantsWithin,
  lists,
  PROFILES,
  type Profile,
  profileTag,
} from './profiles.ts';
import type { RecallSource } from './recall.ts';
import { EditableSettingsSchema } from './settings.ts';
import type {
  ArtifactEventPayload,
  ArtifactStore,
  KthxSitesClient,
  ThreadArtifact,
} from './site-tools.ts';
import { escapeSlack, SLACK_WEB_REPLY_MAX } from './slack.ts';
import type { Turn, VoiceLane } from './speech-engine.ts';
import type { Inbound, Surface, SurfaceListener } from './surface.ts';
import { threadKey } from './surface.ts';
import type { ThreadRow, ThreadStore } from './thread-store.ts';
import { cleanTopicText, type ThreadTopics } from './thread-topic.ts';
import { ceilingRefusal, type ThreadState, utcDay } from './threads.ts';
import {
  isVoiceProfile,
  VOICE_PROFILES,
  type VoiceProfile,
} from './voice-profiles.ts';
import type { RepoReader } from './wakes.ts';
import { type WebEvent, WebSurface, webRef } from './web.ts';
import { type AdminControl, AdminError } from './web-admin.ts';
import type { WebArchive } from './web-archive.ts';
import { TALK_PATH, talkHandlers, type WebCalls } from './web-call.ts';
import { imageBytes, UploadImage, type WebImage } from './web-image.ts';
import type { WebMessage, WebStore } from './web-store.ts';

export const LOGIN_HEADER = 'tailscale-user-login';
export const PROXY_AUTH_HEADER = 'x-mate-proxy-auth';
export const PROXY_PERSON_HEADER = 'x-mate-person';
export const PROXY_LOGIN_HEADER = 'x-mate-login';
export const PING_MS = 15_000;
export const TITLE_MAX = 60;
export const PAGE_DEFAULT = 50;
export const PAGE_MAX = 200;
export const TEXT_MAX = 32_000;
export const ATTACHMENT_MAX_BYTES = 256 * 1024;
export const ATTACHMENTS_MAX = 4;
const BODY_MAX = 8 * 1024 * 1024;
const IDLE_TIMEOUT_S = 60;
const BINARY_TYPE =
  /^(image|audio|video|font)\/|^application\/(octet-stream|pdf|zip|gzip|x-tar|x-7z-compressed)$/;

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
  readonly discordCalls?: WebStore;
  readonly topics?: ThreadTopics;
  readonly instructions?: PersonalInstructions;
  readonly admin?: AdminControl;
  fallback(): boolean;
  readonly models?: readonly string[];
  readonly modelFor?: (profile: string) => string;
  readonly recall?: RecallSource | null;
  readonly mcp?: McpBridge | null;
  readonly github?: RepoReader | null;
  readonly leetify?: LeetifyClient | null;
  readonly memory?: () => string;
  readonly voicePrompt?: () => string;
  readonly artifacts?: ArtifactStore | null;
  readonly kthxSites?: KthxSitesClient | null;
  readonly kthxPublicZone?: string;
}

export interface WebApiDeps extends WebCore {
  readonly surface: WebSurface;
  readonly people: People;
  readonly trustedProxies: readonly string[];
  readonly proxyAuth?: ProxyTokenVerifier | null;
  readonly clock: Clock;
  readonly log: Log;
  readonly metrics: Pick<Instruments, 'webMessage'>;
  readonly profiles?: ReadonlyMap<string, Profile>;
  readonly pingMs?: number;
  readonly defaultVoice?: () => boolean;
  readonly archive?: WebArchive;
}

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
  summary?: string;
  topicPending?: boolean;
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
  image: UploadImage.optional(),
});

const Create = Post.extend({
  profile: z.string().optional(),
  model: z.string().optional(),
});

const PauseBody = z.strictObject({
  minutes: z
    .number()
    .int()
    .min(1)
    .max(PAUSE_MAX_MINUTES)
    .default(PAUSE_DEFAULT_MINUTES),
});

const ArtifactPatchBody = z.strictObject({
  title: z.string().max(120).nullable().optional(),
  visibility: z.enum(['household', 'unlisted', 'public']).optional(),
  pinnedToOps: z.boolean().optional(),
  pinnedTitle: z.string().max(120).nullable().optional(),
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

function decodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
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

function fence(text: string): string {
  const longest = Math.max(
    0,
    ...[...text.matchAll(/`+/g)].map((run) => run[0].length),
  );
  return '`'.repeat(Math.max(3, longest + 1));
}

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
  if (body.image) {
    if ((body.attachments?.length ?? 0) >= ATTACHMENTS_MAX)
      throw new Refusal(400, `attach at most ${ATTACHMENTS_MAX} files`);
    if (!imageBytes(body.image))
      throw new Refusal(400, 'the image is invalid or larger than 4 MiB');
  }
  if (!body.image && !withFiles(body))
    throw new Refusal(400, 'the message is empty');
}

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

export function fromMate(request: Request): boolean {
  const url = new URL(request.url);
  const expected =
    url.hostname === 'localhost' || url.hostname === '127.0.0.1'
      ? url.origin
      : `https://${url.hostname}`;
  return request.headers.get('origin') === expected;
}

const IMAGE_PATH = /^\/api\/threads\/([0-9a-f-]{36})\/images\/(\d{1,15})$/i;
const THREAD_PATH = /^\/api\/threads\/([^/]+)\/(messages|stop|events)$/;
const THREAD_ARTIFACTS_PATH = /^\/api\/threads\/([^/]+)\/artifacts$/;
const THREAD_ARTIFACT_PATH = /^\/api\/threads\/([^/]+)\/artifacts\/([^/]+)$/;
const SLACK_ARCHIVE_KEY = /^slack:[A-Z0-9]+:\d+\.\d+$/;

export class WebApi {
  private readonly profiles: ReadonlyMap<string, Profile>;
  private warned = false;
  private stopped = false;

  constructor(private readonly deps: WebApiDeps) {
    this.profiles = deps.profiles ?? PROFILES;
  }

  stop(): void {
    this.stopped = true;
  }

  async fetch(
    request: Request,
    server: Pick<Bun.Server<unknown>, 'requestIP'>,
  ): Promise<Response> {
    const { pathname } = new URL(request.url);
    const { method } = request;
    if (pathname === '/api/internal/people' && method === 'GET') {
      const ok = await this.verifyProxy(request);
      if (!ok) return failed(403, 'proxy credential required');
      return json({
        people: this.deps.people.list().map((person) => ({
          id: person.id,
          name: person.name,
          logins: person.logins,
          profile: person.profile,
          admin: this.deps.admin?.isAdmin(person) ?? person.admin ?? false,
        })),
      });
    }
    const who = await this.identify(request, server);
    if (who instanceof Response) return who;
    if (method !== 'GET' && method !== 'HEAD' && !fromMate(request))
      return failed(403, 'a change must come from mate');
    try {
      if (pathname === '/api/me' && method === 'GET') return await this.me(who);
      if (pathname.startsWith('/api/admin/')) {
        return await this.adminRoute(who, method, pathname, request);
      }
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
      if (pathname === '/api/artifacts/pinned' && method === 'GET') {
        const artifacts = await (this.deps.artifacts?.listPinned() ?? []);
        return json({
          artifacts: artifacts.map((item) => this.artifactView(item)),
        });
      }
      const threadArtifacts = THREAD_ARTIFACTS_PATH.exec(pathname);
      if (threadArtifacts && method === 'GET') {
        const [, encoded = ''] = threadArtifacts;
        const id = decodeSegment(encoded);
        if (id === null) return failed(404, 'no such thread');
        const row = await this.owned(who, id);
        const artifacts = await (this.deps.artifacts?.listForThread(row.key) ??
          []);
        return json({
          artifacts: artifacts.map((item) => this.artifactView(item)),
        });
      }
      const threadArtifact = THREAD_ARTIFACT_PATH.exec(pathname);
      if (threadArtifact) {
        const [, encodedThread = '', encodedSite = ''] = threadArtifact;
        const id = decodeSegment(encodedThread);
        const site = decodeSegment(encodedSite);
        if (id === null || site === null)
          return failed(404, 'no such artifact');
        const row = await this.owned(who, id);
        if (method === 'PATCH') {
          return await this.patchArtifact(who, row, site, request);
        }
        if (method === 'DELETE') {
          return await this.deleteArtifact(who, row, site);
        }
      }
      const imagePath = IMAGE_PATH.exec(pathname);
      if (method === 'GET' && imagePath) {
        const [, thread = '', id = ''] = imagePath;
        await this.owned(who, thread);
        const image = await this.deps.messages.image(thread, id);
        const bytes = image && imageBytes(image);
        if (!image || !bytes) return failed(404, 'no such image');
        return new Response(new Uint8Array(bytes), {
          headers: {
            'content-type': image.mimeType,
            'x-content-type-options': 'nosniff',
            'cache-control': 'private, no-store',
          },
        });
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
        const row =
          id.startsWith('discord:') || SLACK_ARCHIVE_KEY.test(id)
            ? await this.ownedArchive(who, id)
            : await this.owned(who, id);
        if (
          row.ref.surface !== 'web' &&
          (action !== 'messages' ||
            (method !== 'GET' &&
              !(row.ref.surface === 'slack' && method === 'POST')))
        )
          return failed(404, 'no such route');
        if (action === 'messages' && method === 'GET') {
          return await this.page(row, new URL(request.url).searchParams);
        }
        if (action === 'messages' && method === 'POST') {
          return row.ref.surface === 'slack'
            ? await this.replySlack(who, row, request)
            : await this.reply(who, row, request);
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
      if (error instanceof Refusal || error instanceof AdminError) {
        return failed(error.status, error.message);
      }
      this.deps.log.warn('a web request failed', {
        person: who.id,
        error: plain(error),
      });
      return failed(503, STORE_DOWN);
    }
  }

  private async adminRoute(
    person: PersonEntry,
    method: string,
    pathname: string,
    request: Request,
  ): Promise<Response> {
    const admin = this.deps.admin;
    if (!admin?.isAdmin(person)) {
      return failed(403, 'this action requires a mate admin');
    }
    if (method !== 'GET' && this.stopped) {
      return failed(503, 'mate is restarting');
    }
    if (pathname === '/api/admin/overview' && method === 'GET') {
      return json(await admin.overview());
    }
    if (pathname === '/api/admin/providers/openai-codex/login') {
      if (method === 'POST') {
        return json({ codex: await admin.startCodexLogin() });
      }
      if (method === 'DELETE') {
        return json({ codex: await admin.cancelCodexLogin() });
      }
    }
    if (
      pathname === '/api/admin/providers/openai-codex/logout' &&
      method === 'POST'
    ) {
      return json({ codex: await admin.logoutCodex() });
    }
    if (
      pathname === '/api/admin/providers/openai-codex/test' &&
      method === 'POST'
    ) {
      return json({ codex: await admin.testCodex() });
    }
    if (pathname === '/api/admin/routing/pause' && method === 'POST') {
      const body = await this.body(request, PauseBody);
      return json({ codex: await admin.pauseRouting(body.minutes) });
    }
    if (pathname === '/api/admin/routing/resume' && method === 'POST') {
      return json({ codex: await admin.resumeRouting() });
    }
    if (pathname === '/api/admin/settings' && method === 'PATCH') {
      const patch = await this.body(request, EditableSettingsSchema);
      return json(await admin.updateSettings(patch));
    }
    const triggerMatch =
      /^\/api\/admin\/automation\/(custodian|dreams)\/run$/.exec(pathname);
    if (triggerMatch && method === 'POST' && admin.triggerAutomation) {
      const job = triggerMatch[1] as 'custodian' | 'dreams';
      return json(await admin.triggerAutomation(job), 202);
    }
    return failed(404, 'no such route');
  }

  private async verifyProxy(request: Request): Promise<boolean> {
    const raw = request.headers.get(PROXY_AUTH_HEADER)?.trim();
    if (!raw || !this.deps.proxyAuth) return false;
    const bearer = raw.startsWith('Bearer ')
      ? raw.slice('Bearer '.length).trim()
      : null;
    return this.deps.proxyAuth.verify(bearer);
  }

  private async identify(
    request: Request,
    server: Pick<Bun.Server<unknown>, 'requestIP'>,
  ): Promise<PersonEntry | Response> {
    if (request.headers.has(PROXY_AUTH_HEADER)) {
      if (!(await this.verifyProxy(request))) {
        return failed(403, 'the proxy credential was refused');
      }
      const personId = request.headers.get(PROXY_PERSON_HEADER)?.trim();
      const login = request.headers
        .get(PROXY_LOGIN_HEADER)
        ?.trim()
        .toLowerCase();
      const person =
        (personId ? this.deps.people.get(personId) : undefined) ??
        (login ? this.deps.people.signedIn(login) : undefined);
      if (!person) return failed(403, 'mate does not know this person');
      return person;
    }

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
        admin: this.deps.admin?.isAdmin(person) ?? false,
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
    const views = rows.map((row) => {
      const first = firsts.get(row.ref.id) ?? '';
      const pending = this.queueTopic(row, first, () =>
        this.deps.messages.page(row.ref.id, { limit: 8 }),
      );
      return this.view(row, first, pending);
    });
    if (this.deps.discordCalls) {
      const calls = (
        await this.deps.rows.list({ surface: 'discord', person: person.id })
      ).filter((row) => isDiscordCall(row.ref));
      const titles = await this.deps.discordCalls.firsts(
        calls.map((row) => row.ref.id),
      );
      const store = this.deps.discordCalls;
      for (const row of calls) {
        const first = titles.get(row.ref.id) ?? '';
        const pending = this.queueTopic(row, first, () =>
          store.page(row.ref.id, { limit: 8 }),
        );
        views.push({
          ...this.view(row, first || 'Discord voice call', pending),
          id: row.key,
          source: 'discord',
        });
      }
    }
    if (this.deps.archive) {
      const archive = this.deps.archive;
      const others = await this.deps.rows.list({});
      const candidates = others
        .filter(
          (row) =>
            row.ref.surface !== 'web' &&
            !isDiscordCall(row.ref) &&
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
            const title = row.topic
              ? ''
              : await archive.title(row).catch(() => '');
            const pending = this.queueTopic(row, title, async () =>
              (await archive.page(row, undefined, 8)).messages.reverse(),
            );
            return {
              ...this.view(row, title, pending),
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

  private queueTopic(
    row: ThreadRow,
    first: string,
    recent: () => Promise<WebMessage[]>,
  ): boolean {
    if (
      row.topic ||
      !cleanTopicText(first) ||
      this.profiles.get(row.profile)?.mode !== 'interactive'
    )
      return false;
    return (
      this.deps.topics?.enqueue(row.key, async () => [
        first,
        ...(await recent())
          .filter((line) => line.role === 'user')
          .slice(0, 3)
          .map((line) => line.text),
      ]) ?? false
    );
  }

  private view(row: ThreadRow, first: string, pending = false): ThreadView {
    return {
      id: row.ref.id,
      title:
        row.topic?.title ??
        title(
          cleanTopicText(first.trim().split('\n', 1)[0] ?? '') ||
            (row.ref.surface === 'web' ? '' : 'Conversation'),
        ),
      ...(row.topic ? { summary: row.topic.summary } : {}),
      ...(pending ? { topicPending: true } : {}),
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
      ...(body.image ? { image: body.image } : {}),
    });
    this.deps.metrics.webMessage(person.id, 'thread');
    if (refusal) await this.deps.surface.post(ref, refusal);
    else await this.deliver(person, id, message, content, body.image);
    const row = await this.deps.rows.get(threadKey(ref));
    if (!row) throw new Error('a new web thread has no row');
    return json(
      { thread: this.view(row, content || (body.image ? 'Screenshot' : '')) },
      201,
    );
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
      ...(body.image ? { image: body.image } : {}),
    });
    this.deps.metrics.webMessage(person.id, 'reply');
    await this.deliver(person, row.ref.id, message, content, body.image);
    return json({ message }, 202);
  }

  private async replySlack(
    person: PersonEntry,
    row: ThreadRow,
    request: Request,
  ): Promise<Response> {
    if (this.stopped) throw new Refusal(503, 'mate is restarting');
    const profile = this.profiles.get(row.profile);
    const ceiling = this.profiles.get(person.profile);
    if (
      profile?.mode !== 'interactive' ||
      !ceiling ||
      !grantsWithin(profile.grants, ceiling.grants)
    ) {
      throw new Refusal(403, 'this Slack thread runs outside your profile');
    }
    const body = await this.body(request, Post);
    checkFiles(body);
    const content = withFiles(body);
    if (body.image)
      throw new Refusal(400, 'images can only be sent to web chats');
    if (escapeSlack(content).length > SLACK_WEB_REPLY_MAX)
      throw new Refusal(400, 'this message is too long to send to Slack');
    const sent = await this.deps.archive?.sendSlack?.(row, person.id, content);
    if (!sent) throw new Refusal(404, 'no such route');
    await this.deps.threads
      .onMessage({
        surface: 'slack',
        id: sent.id,
        channelId: row.ref.channelId,
        threadId: row.ref.id,
        authorId: sent.authorId,
        authorIsBot: false,
        content,
        mentionsMe: false,
      })
      .catch((error: unknown) =>
        this.deps.log.warn('posted web reply could not reach the Slack queue', {
          error: plain(error),
        }),
      );
    const message: WebMessage = {
      id: sent.id,
      role: 'user',
      author: person.id,
      text: content,
      createdAt: new Date(Number(sent.id) * 1_000).toISOString(),
      tools: [],
      steps: [],
      outcome: null,
    };
    return json({ message }, 202);
  }

  private async deliver(
    person: PersonEntry,
    threadId: string,
    message: WebMessage,
    content: string,
    image?: WebImage,
  ): Promise<void> {
    await this.deps.threads.onMessage({
      surface: 'web',
      id: message.id,
      channelId: webRef(threadId).channelId,
      threadId,
      authorId: person.id,
      authorIsBot: false,
      content,
      ...(image
        ? {
            image: {
              type: 'image',
              mimeType: image.mimeType,
              data: image.data,
            },
          }
        : {}),
      mentionsMe: false,
    });
  }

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
    const who = await this.identify(request, server);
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

  private async ownedArchive(
    person: PersonEntry,
    key: string,
  ): Promise<ThreadRow> {
    const row = await this.deps.rows.get(key);
    if (
      !row ||
      row.key !== key ||
      !(isDiscordCall(row.ref)
        ? this.deps.discordCalls && row.person === person.id
        : await this.deps.archive?.owns(row, person.id))
    )
      throw new Refusal(404, 'no such thread');
    return row;
  }

  private async owned(person: PersonEntry, id: string): Promise<ThreadRow> {
    const row = await this.deps.rows.get(threadKey(webRef(id)));
    if (!row || row.person !== person.id) {
      throw new Refusal(404, 'no such thread');
    }
    return row;
  }

  private artifactView(artifact: ThreadArtifact) {
    const zone = this.deps.kthxPublicZone ?? 'kthx.dev';
    const parts = artifact.threadKey.split(':');
    const threadId =
      parts.length >= 3 ? parts.slice(2).join(':') : artifact.threadKey;
    return {
      site: artifact.siteName,
      threadId,
      threadKey: artifact.threadKey,
      url: `https://${artifact.siteName}.${zone}`,
      title: artifact.title,
      visibility: artifact.visibility,
      version: artifact.version,
      pinnedToOps: artifact.pinnedToOps,
      pinnedTitle: artifact.pinnedTitle,
      createdBy: artifact.createdBy,
      updatedAt: new Date(artifact.updatedAt).toISOString(),
    };
  }

  private async patchArtifact(
    person: PersonEntry,
    row: ThreadRow,
    site: string,
    request: Request,
  ): Promise<Response> {
    const store = this.deps.artifacts;
    if (!store) return failed(503, STORE_DOWN);
    const existing = await store.get(row.key, site);
    if (!existing) return failed(404, 'no such artifact');
    const patch = await this.body(request, ArtifactPatchBody);
    if (
      patch.visibility !== undefined &&
      patch.visibility !== existing.visibility &&
      this.deps.kthxSites
    ) {
      await this.deps.kthxSites.setVisibility(
        {
          ownerLogin: person.logins[0] ?? 'kthx-deployer',
          role: this.deps.admin?.isAdmin(person) ? 'admin' : 'member',
        },
        site,
        patch.visibility,
      );
    }
    const updated = await store.patch(row.key, site, patch);
    if (!updated) return failed(404, 'no such artifact');
    const view = this.artifactView(updated);
    this.deps.surface.bus(row.ref.id).emit('artifact', {
      site: view.site,
      url: view.url,
      title: view.title,
      visibility: view.visibility,
      version: view.version,
      pinnedToOps: view.pinnedToOps,
      pinnedTitle: view.pinnedTitle,
    });
    return json({ artifact: view });
  }

  private async deleteArtifact(
    person: PersonEntry,
    row: ThreadRow,
    site: string,
  ): Promise<Response> {
    const store = this.deps.artifacts;
    if (!store) return failed(503, STORE_DOWN);
    const existing = await store.get(row.key, site);
    if (!existing) return failed(404, 'no such artifact');
    if (this.deps.kthxSites) {
      try {
        await this.deps.kthxSites.deleteSite(
          {
            ownerLogin: person.logins[0] ?? 'kthx-deployer',
            role: this.deps.admin?.isAdmin(person) ? 'admin' : 'member',
          },
          site,
        );
      } catch (error) {
        const msg = error instanceof Error ? error.message.toLowerCase() : '';
        if (!msg.includes('not found') && !msg.includes('not_found')) {
          throw error;
        }
      }
    }
    await store.delete(row.key, site);
    const view = this.artifactView(existing);
    this.deps.surface.bus(row.ref.id).emit('artifact', {
      site: view.site,
      url: view.url,
      title: view.title,
      visibility: view.visibility,
      version: view.version,
      pinnedToOps: false,
      deleted: true,
    });
    return json({ deleted: true, site });
  }

  private async page(
    row: ThreadRow,
    params: URLSearchParams,
  ): Promise<Response> {
    const before = params.get('before') ?? undefined;
    const local = isDiscordCall(row.ref)
      ? this.deps.discordCalls
      : row.ref.surface === 'web'
        ? this.deps.messages
        : undefined;
    const validBefore = local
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
    if (!local)
      return json(
        (await this.deps.archive?.page(row, before, limit)) ?? {
          messages: [],
          hasEarlier: false,
        },
      );
    const page = await local.page(row.ref.id, { before, limit });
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
        write(
          `event: state\ndata: ${JSON.stringify({ busy: busy(this.deps.threads, id) })}\n\n`,
        );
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
  readonly port: number | null;
  emitArtifact?(threadId: string, payload: ArtifactEventPayload): void;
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
        work: (person, thread) => {
          const entry = people.get(person.id);
          const profile = entry ? PROFILES.get(entry.profile) : undefined;
          return {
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
            recall: profile?.tools.recall ? (core.recall ?? null) : null,
            github: profile?.grants.github ? (core.github ?? null) : null,
            leetify: core.leetify ?? null,
            mcpTools: profile
              ? (core.mcp?.tools() ?? []).filter((tool) =>
                  lists(profile, tool.name),
                )
              : [],
            ownerName: person.name,
            memory: entry?.profile === 'operator' ? core.memory : undefined,
            voicePrompt: core.voicePrompt,
            now: () => clock.now(),
          };
        },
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
        proxyAuth: config.proxyAuth
          ? new OidcTokenVerifier(config.proxyAuth)
          : null,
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
        emitArtifact(threadId, payload) {
          surface.bus(threadId).emit('artifact', payload);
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
