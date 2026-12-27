import type { ModelThinkingLevel } from '@earendil-works/pi-ai';
import { cast, type SpriteRecipe } from '@repo/agent-sprites/recipe';
import type { RealtimeModel } from '@repo/mate-voice-speech';
import { connectRex, REX_PROTOCOL } from '@repo/rex-client';
import { z } from 'zod';
import {
  type AgentCatalogue,
  AgentDefinitionSchema,
  flowHelpers,
  SpriteRecipeSchema,
  scopedVoice,
} from './agents.ts';
import type { AnalyticsReport, AnalyticsViewer } from './analytics.ts';
import {
  type AutomationConsole,
  isWorkflowConsolePath,
  workflowConsoleRoute,
} from './automation-console-rest.ts';
import { AutomationInput, type Automations } from './automations.ts';
import type { McpBridge } from './brain-inputs.ts';
import type { SubagentDetailView } from './brain-port.ts';
import type {
  Channel,
  ChannelListener,
  ThreadRef,
  ToolCall,
} from './channel.ts';
import { threadKey } from './channel.ts';
import { PAUSE_DEFAULT_MINUTES, PAUSE_MAX_MINUTES } from './chatgpt.ts';
import type { Clock, Handle } from './clock.ts';
import type { WebConfig, WebVoiceConfig } from './config.ts';
import { crewToolNames } from './crew-mcp.ts';
import {
  type CrewSessions,
  handleCrewSession,
  hasCrewAdminGrant,
} from './crew-sessions.ts';
import { deckhandPairing } from './deckhand.ts';
import { deliveryLookup, deliveryScope } from './delivery.ts';
import type { DeliveryRecords } from './delivery-store.ts';
import { DEVICE_TALK_PATH, deviceCall } from './device-call.ts';
import { DISCORD_WEB_REPLY_MAX } from './discord.ts';
import { isDiscordCall } from './discord-call.ts';
import { Impersonations } from './impersonation.ts';
import {
  type ChatIdentity,
  INSTRUCTIONS_MAX,
  identityRevision,
  type PersonalInstructions,
  SOUL_MAX,
} from './instructions.ts';
import type { SandboxState } from './lease.ts';
import type { LeetifyClient } from './leetify.ts';
import {
  isDefaultSuperAdmin,
  resolvePrincipalLimits,
  type SessionLimitsSettings,
} from './limits.ts';
import { type Log, plain } from './log.ts';
import type { McpOAuth } from './mcp-oauth.ts';
import type { Instruments } from './metrics.ts';
import { PROFILE_UNKNOWN, STORE_DOWN } from './notices.ts';
import { OidcTokenVerifier, type ProxyTokenVerifier } from './oidc.ts';
import {
  type People,
  type PersonEntry,
  personalChatFor,
  profilesFor,
} from './people.ts';
import { AccessChangeSchema } from './people-access.ts';
import { PersonalGithubChange } from './personal-github.ts';
import { PlaygroundSchema } from './playground.ts';
import { liveTool } from './private-inspector.ts';
import { privateMemoryRoute } from './private-memory.ts';
import {
  type Configured,
  effectiveGrants,
  type Grants,
  lists,
  type Profile,
  personalChatSlot,
  profileIdentities,
  profileTag,
} from './profiles.ts';
import { RADIO_PROFILE, RADIO_TOOL, type Radio } from './radio.ts';
import { privateRecall, type RecallSource } from './recall.ts';
import { type RepoSources, RepoSourcesUpdate } from './repo-source.ts';
import { RexHosts, registry } from './rex-hosts.ts';
import { grantRex, type RexGrant } from './rex-tool.ts';
import { type SandboxInventoryItem, SnapshotError } from './sandboxes.ts';
import type { ScopedMemoryStore } from './scoped-memory.ts';
import { SCOPED_MEMORY_PATH, scopedMemoryRoute } from './scoped-memory-rest.ts';
import {
  normalizeThreadKey,
  type SessionStreams,
  type SubagentStreamView,
} from './session-stream.ts';
import type { VoicePolicy } from './settings.ts';
import {
  DEFAULT_SPACES,
  EditableSettingsSchema,
  GuardrailsChangeSchema,
  SpaceSchema,
} from './settings.ts';
import type {
  ArtifactEventPayload,
  ArtifactStore,
  KthxSitesClient,
  ThreadArtifact,
} from './site-tools.ts';
import type { SnapshotRecord } from './snapshot-store.ts';
import type { Turn, VoiceLane } from './speech-engine.ts';
import { MemoryMemberStore } from './store.ts';
import { storedModel } from './stored-model.ts';
import { chatAddress } from './team-chat.ts';
import { type TeamRegistry, teamRoute } from './teams.ts';
import {
  canRunThreadProfile,
  sameThreadSession,
  type ThreadAccess,
  ThreadAccessPolicy,
} from './thread-access.ts';
import type {
  MemberStore,
  SpaceId,
  ThreadMemberRole,
  ThreadRow,
  ThreadStore,
  ThreadVisibility,
  TurnTraceStore,
} from './thread-store.ts';
import { cleanTopicText, type ThreadTopics } from './thread-topic.ts';
import {
  ceilingRefusal,
  type ThreadInput,
  type ThreadState,
  utcDay,
} from './threads.ts';
import type { VoiceTuning } from './voice-tuning.ts';
import { findVoiceById, type VoiceOption, voiceIdToOption } from './voices.ts';
import type { RepoReader } from './wakes.ts';
import { WebChannel, type WebEvent, webRef } from './web.ts';
import {
  type AdminControl,
  AdminError,
  managesConnectors,
} from './web-admin.ts';
import type { WebArchive } from './web-archive.ts';
import { type AudioTakes, audioResponse, TAKE_LIMIT } from './web-audio.ts';
import {
  type CallMode,
  type CallPeer,
  TALK_PATH,
  talkHandlers,
  type WebCalls,
} from './web-call.ts';
import {
  IMAGE_MAX_BYTES,
  imageBytes,
  UploadImage,
  type WebImage,
} from './web-image.ts';
import {
  consoleSockets,
  dialRex,
  findRexTarget,
  REX_PATH,
  REX_TARGET_PATH,
  resolveRexTargets,
} from './web-rex.ts';
import type { WebMessage, WebStore } from './web-store.ts';

export const LOGIN_HEADER = 'tailscale-user-login';
export const PROXY_AUTH_HEADER = 'x-mate-proxy-auth';
export const PROXY_PERSON_HEADER = 'x-mate-person';
export const PROXY_LOGIN_HEADER = 'x-mate-login';
export const PROXY_CREW_ROLE_HEADER = 'x-mate-crew-role';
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

export interface ThreadSnapshotService {
  list(threadKey: string): Promise<SnapshotRecord[]>;
  capture(ref: ThreadRef, label?: string | null): Promise<SnapshotRecord>;
  restore(ref: ThreadRef, snapshotId: string): Promise<SnapshotRecord>;
  remove(ref: ThreadRef, snapshotId: string): Promise<boolean>;
  suspend(ref: ThreadRef): Promise<'suspended' | 'snapshotted' | 'none'>;
}

export interface ThreadSubagentService {
  activeTeamProfile?(row: ThreadRow): Profile | undefined;
  setGate(
    row: ThreadRow,
    id: string,
    target: z.infer<typeof WorkerGateBody>,
    authorize: () => boolean,
  ): Promise<boolean>;
  list(
    row: ThreadRow,
    includePendingReview: boolean,
  ): Promise<SubagentStreamView[]>;
  transcript(
    row: ThreadRow,
    subagentId: string,
    includePendingReview: boolean,
  ): Promise<SubagentDetailView | null>;
  stop(
    row: ThreadRow,
    subagentId: string,
    authorize: () => boolean,
  ): Promise<boolean | 'stopping'>;
  message(
    row: ThreadRow,
    subagentId: string,
    text: string,
    steer?: boolean,
    retryRun?: number,
    retryCreatedAt?: string,
    steerRun?: number,
    steerCreatedAt?: string,
    authorize?: () => boolean,
  ): Promise<boolean>;
}

export interface WebThreads {
  add(channel: Channel): Promise<void>;
  onMessage(message: ThreadInput): Promise<void>;
  onStop(key: string, userId: string, ack: () => Promise<void>): Promise<void>;
  stateOf(key: string): ThreadState | undefined;
}

export interface WebCore {
  readonly radio?: Radio;
  readonly audio?: AudioTakes;
  readonly teams?: TeamRegistry;
  readonly crewSessions?: CrewSessions;
  readonly repoSources?: RepoSources;
  readonly analytics?: (
    days: number,
    viewer: AnalyticsViewer,
  ) => Promise<AnalyticsReport>;
  readonly configured?: Configured;
  readonly profiles?: ReadonlyMap<string, Profile>;
  readonly defaultAgent?: () => string;
  readonly threads: WebThreads;
  readonly rows: ThreadStore;
  readonly messages: WebStore;
  readonly discordCalls?: WebStore;
  readonly topics?: ThreadTopics;
  readonly instructions?: PersonalInstructions;
  readonly scopedMemory?: ScopedMemoryStore;
  readonly admin?: AdminControl;
  readonly automations?: Automations;
  readonly workflowConsole?: AutomationConsole;
  readonly deliveries?: DeliveryRecords;
  readonly capacity?: () => {
    turns: ReturnType<import('./threads.ts').Threads['capacity']>;
    workers: ReturnType<
      import('./sandbox-pools.ts').PoolMetricsAggregator['capacity']
    >;
  };
  readonly sandboxInventory?: () => Promise<readonly SandboxInventoryItem[]>;
  fallback(): boolean;
  readonly opencodeRetired?: boolean;
  readonly models?: readonly string[];
  readonly pickerModels?: readonly string[];
  readonly textOnlyModels?: readonly string[];
  readonly modelEfforts?: Readonly<
    Record<string, readonly ModelThinkingLevel[]>
  >;
  readonly modelFor?: (profile: string) => string;
  readonly modelDefaults?: () => Readonly<Record<string, string>>;
  readonly setModelDefault?: (
    person: string,
    model: string | null,
  ) => Promise<void>;
  readonly spriteDefaultFor?: (person: string) => SpriteRecipe | undefined;
  readonly setSpriteDefault?: (
    person: string,
    sprite: SpriteRecipe | null,
  ) => Promise<void>;
  readonly recall?: RecallSource | null;
  readonly oauth?: McpOAuth | null;
  readonly mcp?: McpBridge | null;
  readonly github?: (RepoReader & { readonly repositoryUrl?: string }) | null;
  readonly leetify?: LeetifyClient | null;
  readonly memory?: () => string;
  voicePolicy?: () => VoicePolicy;
  readonly voiceTuning?: () => VoiceTuning;
  readonly voicePrompt?: () => string;
  realtimeVoiceModel?: () => RealtimeModel | null;
  readonly discordVoice?: () => {
    readonly inCall: boolean;
    readonly voice: string | null;
  };
  readonly artifacts?: ArtifactStore | null;
  readonly members?: MemberStore | null;
  readonly kthxSites?: KthxSitesClient | null;
  readonly kthxPublicZone?: string;
  readonly streams?: SessionStreams;
  readonly traces?: TurnTraceStore;
  readonly spaces?: () => readonly string[];
  readonly limits?: () => SessionLimitsSettings;
  readonly snapshots?: ThreadSnapshotService | null;
  readonly subagents?: ThreadSubagentService | null;
}

export interface WebApiDeps extends WebCore {
  readonly rexHost?: string;
  readonly rexTallboyHost?: string;
  readonly rexFleetHosts?: readonly string[];
  readonly channel: WebChannel;
  readonly people: People;
  readonly trustedProxies: readonly string[];
  readonly proxyAuth?: ProxyTokenVerifier | null;
  readonly crewProxyAuth?: ProxyTokenVerifier | null;
  readonly clock: Clock;
  readonly log: Log;
  readonly metrics: Pick<Instruments, 'webMessage'>;
  readonly pingMs?: number;
  readonly previewAvailable?: () => boolean;
  readonly defaultVoice?: () => boolean;
  readonly voices?: readonly VoiceOption[];
  readonly defaultVoiceId?: string | null;
  readonly archive?: WebArchive;
  readonly webCalls?: WebCalls | null;
}

export function busy(
  threads: Pick<WebThreads, 'stateOf'>,
  id: string,
): boolean {
  const state = threads.stateOf(normalizeThreadKey(id));
  return state === 'opening' || state === 'waiting' || state === 'turn';
}

export type ThreadView = {
  sprite?: Profile['sprite'];
  id: string;
  title: string;
  summary?: string;
  topicPending?: boolean;
  profile: string;
  automationId?: string;
  model?: string | null;
  effort?: ThreadRow['effort'];
  sandbox?: string | null;
  sandboxState?: SandboxState;
  activeSnapshotId?: string | null;
  workerMetricsUrl?: string | null;
  state: 'idle' | 'queued' | 'running' | 'closed';
  turns?: number;
  updatedAt: string;
  source?: 'discord';
  archived?: boolean;
  favourite?: boolean;
  visibility?: ThreadVisibility;
  spaceId?: SpaceId | null;
  ownerId?: string | null;
  role?: ThreadMemberRole;
  canDrive: boolean;
  canReply: boolean;
  canStop: boolean;
  memberCount?: number;
  wait?: 'timer' | 'reply';
  callPeers?: CallPeer[];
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
  images: z.array(UploadImage).max(ATTACHMENTS_MAX).optional(),
});

const Create = Post.extend({
  profile: z.string().optional(),
  model: z.string().optional(),
  effort: z
    .enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
    .optional(),
  visibility: z.enum(['private', 'household', 'space']).optional(),
  spaceId: SpaceSchema.nullable().optional(),
});

const ThreadPatchBody = z.union([
  z.strictObject({ title: z.string().trim().min(1).max(120) }),
  z.strictObject({
    archived: z.boolean().optional(),
    visibility: z.enum(['private', 'household', 'space']).optional(),
    spaceId: SpaceSchema.nullable().optional(),
  }),
]);

const MemberPutBody = z.strictObject({
  personId: z.string().min(1),
  role: z.enum(['editor', 'viewer']).optional(),
});

const ForkBody = z.strictObject({
  profile: z.string().optional(),
});

const TypingBody = z.strictObject({
  typing: z.boolean(),
});

const AgentSiteHandoff = z.strictObject({
  site: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/),
  recipient: z.email().max(320),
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
  visibility: z.enum(['private', 'household', 'unlisted', 'public']).optional(),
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

function displayName(request: Request, person: PersonEntry): string {
  if (!request.headers.has(PROXY_AUTH_HEADER)) return person.name;
  return (
    Buffer.from(request.headers.get('x-mate-person-name') ?? '', 'latin1')
      .toString('utf8')
      .trim() || person.name
  );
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
  if (!first) return 'Crew';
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
  if (body.image && body.images)
    throw new Refusal(400, 'use image or images, not both');
  const images = body.images ?? (body.image ? [body.image] : []);
  if ((body.attachments?.length ?? 0) + images.length > ATTACHMENTS_MAX)
    throw new Refusal(400, `attach at most ${ATTACHMENTS_MAX} files`);
  let imageSize = 0;
  for (const image of images) {
    const bytes = imageBytes(image);
    if (!bytes)
      throw new Refusal(400, 'the image is invalid or larger than 4 MiB');
    imageSize += bytes.length;
  }
  if (imageSize > IMAGE_MAX_BYTES)
    throw new Refusal(400, 'images are larger than 4 MiB combined');
  if (!images.length && !withFiles(body))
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

export function fromCrew(request: Request): boolean {
  const url = new URL(request.url);
  const expected =
    url.hostname === 'localhost' || url.hostname === '127.0.0.1'
      ? url.origin
      : `https://${url.hostname}`;
  return request.headers.get('origin') === expected;
}

const AUDIO_PATH = /^\/api\/threads\/([^/]+)\/audio(?:\/([^/]+))?$/;
const IMAGE_PATH = /^\/api\/threads\/([0-9a-f-]{36})\/images\/(\d{1,15})$/i;
const THREAD_PATH =
  /^\/api\/threads\/([^/]+)\/(messages|stop|events|fork|typing|favourite)$/;
const THREAD_SINGLE_PATH = /^\/api\/threads\/([^/]+)$/;
const THREAD_MEMBERS_PATH = /^\/api\/threads\/([^/]+)\/members$/;
const THREAD_MEMBER_PATH = /^\/api\/threads\/([^/]+)\/members\/([^/]+)$/;
const THREAD_ARTIFACTS_PATH = /^\/api\/threads\/([^/]+)\/artifacts$/;
const THREAD_ARTIFACT_PATH = /^\/api\/threads\/([^/]+)\/artifacts\/([^/]+)$/;
const THREAD_SNAPSHOTS_PATH = /^\/api\/threads\/([^/]+)\/snapshots$/;
const THREAD_SNAPSHOT_RESTORE_PATH =
  /^\/api\/threads\/([^/]+)\/snapshots\/([^/]+)\/restore$/;
const THREAD_SNAPSHOT_PATH = /^\/api\/threads\/([^/]+)\/snapshots\/([^/]+)$/;
const THREAD_SANDBOX_SUSPEND_PATH =
  /^\/api\/threads\/([^/]+)\/sandbox\/suspend$/;
const THREAD_SUBAGENTS_PATH = /^\/api\/threads\/([^/]+)\/subagents$/;
const THREAD_SUBAGENT_PATH = /^\/api\/threads\/([^/]+)\/subagents\/([^/]+)$/;
const THREAD_SUBAGENT_ACTION_PATH =
  /^\/api\/threads\/([^/]+)\/subagents\/([^/]+)\/(stop|message|tool-gate)$/;
const WorkerGateBody = z.strictObject({
  createdAt: z.string().datetime(),
  run: z.number().int().positive(),
  revision: z.number().int().nonnegative(),
  held: z.boolean(),
});
const SubagentMessageBody = z.strictObject({
  text: z.string().trim().min(1).max(TEXT_MAX),
  steer: z.boolean().optional(),
  retryRun: z.number().int().positive().optional(),
  retryCreatedAt: z.string().datetime().optional(),
  steerRun: z.number().int().positive().optional(),
  steerCreatedAt: z.string().datetime().optional(),
});
const SnapshotCreateBody = z.strictObject({
  label: z.string().trim().max(120).nullable().optional(),
});

type PullDiff = { files: number; additions: number; deletions: number };

export class WebApi {
  private readonly profiles: ReadonlyMap<string, Profile>;
  private readonly members: MemberStore;
  private readonly sharingRevision = new WeakMap<object, symbol>();

  private invalidatePrivateStreams(key: string) {
    const streams = this.deps.streams ?? this.deps.channel.streams;
    this.sharingRevision.set(streams.bus(key), Symbol());
  }
  private readonly access: ThreadAccessPolicy;
  private readonly impersonations: Impersonations;
  private warned = false;
  private stopped = false;

  constructor(private readonly deps: WebApiDeps) {
    this.impersonations = new Impersonations(deps);
    this.access = new ThreadAccessPolicy(deps);
    this.profiles = deps.profiles ?? new Map<string, Profile>();
    this.members = deps.members ?? new MemoryMemberStore(deps.clock);
  }

  stop(): void {
    this.stopped = true;
    this.impersonations.shutdown();
  }

  async fetch(
    request: Request,
    server: Pick<Bun.Server<unknown>, 'requestIP'>,
  ): Promise<Response> {
    const { pathname, search } = new URL(request.url);
    const { method } = request;
    if (pathname.startsWith('/api/radio-folly/'))
      return (
        this.deps.radio?.feed(request) ?? new Response(null, { status: 404 })
      );
    if (pathname === '/api/internal/crew-session' && method === 'POST') {
      if (!(await this.verifyProxy(request, search === '')))
        return failed(403, 'proxy credential required');
      return handleCrewSession(
        request,
        this.deps.crewSessions,
        this.deps.people,
      );
    }
    if (pathname === '/api/internal/people' && method === 'GET') {
      const ok = await this.verifyProxy(request, search === '');
      if (!ok) return failed(403, 'proxy credential required');
      return json({
        people: this.deps.people.list().map((person) => ({
          id: person.id,
          name: person.name,
          logins: person.logins,
          profile: person.profile,
          admin: this.deps.admin?.isAdmin(person) ?? person.admin ?? false,
          crewAdmin: hasCrewAdminGrant(person),
        })),
      });
    }
    const who = await this.identify(request, server);
    if (who instanceof Response) return who;
    const viewId = request.headers.get('x-mate-member-view');
    if (
      viewId !== null &&
      (!request.headers.has(PROXY_AUTH_HEADER) ||
        !this.impersonations.allows(who, new URL(request.url).host, viewId))
    )
      return failed(403, 'Member view unavailable');
    if (method !== 'GET' && method !== 'HEAD' && !fromCrew(request))
      return failed(403, 'a change must come from Crew');
    try {
      const lookup = /^\/api\/internal\/impersonations\/([a-f0-9-]{36})$/.exec(
        pathname,
      );
      if (pathname === '/api/impersonations' || lookup) {
        if (
          this.stopped ||
          !request.headers.has(PROXY_AUTH_HEADER) ||
          !who.ownerLogin ||
          request.headers.get(PROXY_LOGIN_HEADER)?.trim().toLowerCase() !==
            who.ownerLogin ||
          this.deps.admin?.isSuperAdmin?.(who) !== true
        ) {
          return failed(
            403,
            'Only the signed-in installation owner can impersonate members.',
          );
        }
        const host = new URL(request.url).host;
        const headers = { 'cache-control': 'no-store' };
        if (lookup) {
          const target =
            method === 'GET' &&
            this.impersonations.resolve(who, host, lookup[1]!);
          return target
            ? Response.json(target, { headers })
            : failed(403, 'Member view unavailable');
        }
        if (method === 'GET')
          return Response.json(
            { members: this.impersonations.choices() },
            { headers },
          );
        if (method === 'POST') {
          const { target } = await this.body(
            request,
            z.strictObject({ target: z.string().min(1).max(31) }),
          );
          const view = this.impersonations.start(who, host, target);
          return view
            ? Response.json(view, { headers, status: 201 })
            : failed(
                403,
                'Choose a household member without administrator access.',
              );
        }
        if (method === 'DELETE') {
          const { id } = await this.body(
            request,
            z.strictObject({ id: z.uuid() }),
          );
          this.impersonations.stop(who, host, id);
          return new Response(null, { headers, status: 204 });
        }
        return failed(405, 'Unsupported method');
      }
      if (pathname === '/api/deckhand' && method === 'GET') {
        if (!this.deps.admin?.isAdmin(who))
          return failed(403, 'Crew admin required');
        const owner = new URL(request.url).searchParams.get('owner');
        if (owner === null) return deckhandPairing(who.id);
        if (owner !== who.id) return failed(403, 'Crew account changed');
        const rows = await this.accessibleWeb(who);
        const keys = rows
          .filter(({ row }) => !row.archived)
          .sort(
            (a, b) =>
              (b.row.chatAt ?? b.row.createdAt) -
              (a.row.chatAt ?? a.row.createdAt),
          )
          .map(({ row }) => ({
            id: row.ref.thread,
            title: row.topic?.title || `Session ${row.ref.thread.slice(0, 8)}`,
            state: viewState(this.deps.threads.stateOf(row.key), row),
            onCall: !!this.deps.webCalls?.peersFor(row.ref.thread).length,
          }));
        return Response.json(keys, {
          headers: { 'Cache-Control': 'no-store' },
        });
      }
      if (pathname === '/api/me' && method === 'GET')
        return await this.me(who, request);
      if (pathname === '/api/me/model' && method === 'PUT')
        return await this.setModel(who, request);
      if (pathname === '/api/me/sprite' && method === 'PUT')
        return await this.setSprite(who, request);
      if (pathname === '/api/discord/voice' && method === 'GET') {
        const voice = this.deps.discordVoice?.();
        return json({
          inCall: voice?.inCall ?? false,
          voice: voice?.voice ?? null,
        });
      }
      if (pathname === '/api/people' && method === 'GET') {
        return json({
          people: this.deps.people.list().map((p) => ({
            id: p.id,
            name: p.name,
            profile: p.profile,
            admin: this.deps.admin?.isAdmin(p) ?? p.admin ?? false,
            ...(this.deps.admin?.isSuperAdmin?.(p) ? { superAdmin: true } : {}),
          })),
        });
      }
      if (isWorkflowConsolePath(pathname)) {
        return await workflowConsoleRoute(
          request,
          pathname,
          who.id,
          this.deps.admin?.isSuperAdmin?.(who) === true,
          this.stopped,
          this.deps.workflowConsole,
        );
      }
      if (
        pathname === '/api/chat-identity' ||
        pathname === '/api/admin/new-user-template'
      ) {
        const template = pathname === '/api/admin/new-user-template';
        if (
          viewId !== null ||
          (template
            ? !this.deps.admin?.isSuperAdmin?.(who)
            : !personalChatFor(who, this.profiles))
        )
          return failed(403, 'Unavailable');
        const store = this.deps.instructions?.store;
        if (!store?.identity || !store.saveIdentity || this.stopped)
          return failed(503, STORE_DOWN);
        const key = template ? null : who.id;
        let identity: ChatIdentity;
        if (method === 'PUT') {
          const { revision, ...value } = await this.body(
            request,
            z.strictObject({
              revision: z.string().regex(/^[a-f0-9]{64}$/),
              name: z
                .string()
                .trim()
                .min(1)
                .max(64)
                .regex(/^[^\r\n]+$/),
              soul: z
                .string()
                .trim()
                .min(1)
                .max(template ? 8000 : SOUL_MAX),
            }),
          );
          if (!(await store.saveIdentity(key, value, revision)))
            return failed(
              409,
              'These instructions changed elsewhere. Reload before saving.',
            );
          identity = value;
        } else if (method === 'GET') identity = await store.identity(key);
        else return failed(405, 'Unsupported method');
        return Response.json(
          { ...identity, revision: identityRevision(identity) },
          {
            headers: { 'Cache-Control': 'no-store' },
          },
        );
      }
      if (pathname.startsWith('/api/admin/')) {
        return await this.adminRoute(who, method, pathname, request);
      }
      if (pathname === '/api/memories')
        return await privateMemoryRoute(
          request,
          who.id,
          this.deps.scopedMemory,
          viewId !== null,
          this.stopped,
        );
      if (pathname === SCOPED_MEMORY_PATH) {
        return await scopedMemoryRoute(request, {
          personId: who.id,
          superAdmin: this.deps.admin?.isSuperAdmin?.(who) === true,
          memberView: viewId !== null,
          stopped: this.stopped,
          ...(this.deps.scopedMemory ? { store: this.deps.scopedMemory } : {}),
        });
      }
      if (pathname === '/api/instructions') {
        if (viewId !== null) return failed(403, 'Unavailable');
        const store = this.deps.instructions?.store;
        if (!store) return failed(503, STORE_DOWN);
        if (method === 'GET') return json({ text: await store.read(who.id) });
        if (method === 'PUT') {
          if (this.stopped) return failed(503, 'Crew is restarting');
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
        if (method === 'GET') {
          const scope = new URL(request.url).searchParams.get('scope');
          return await this.list(who, scope);
        }
        if (method === 'POST') return await this.create(who, request);
      }
      if (pathname === '/api/artifacts/pinned' && method === 'GET') {
        const artifacts = await (this.deps.artifacts?.listPinned() ?? []);
        return json({
          artifacts: artifacts.map((item) => this.artifactView(item)),
        });
      }
      const audio = AUDIO_PATH.exec(pathname);
      if (audio)
        return await this.audioRoute(who, request, audio[1]!, audio[2]);
      const threadArtifacts = THREAD_ARTIFACTS_PATH.exec(pathname);
      if (threadArtifacts && method === 'GET') {
        const [, encoded = ''] = threadArtifacts;
        const id = decodeSegment(encoded);
        if (id === null) return failed(404, 'no such thread');
        const access = await this.resolveAccess(who, id);
        if (access.isCall) return failed(404, 'no such thread');
        const artifacts = await (this.deps.artifacts?.listForThread(
          access.row.key,
        ) ?? []);
        return json({
          artifacts: artifacts.map((item) => this.artifactView(item)),
        });
      }
      const threadSubagents = THREAD_SUBAGENTS_PATH.exec(pathname);
      if (threadSubagents && method === 'GET') {
        const [, encoded = ''] = threadSubagents;
        const id = decodeSegment(encoded);
        if (id === null) return failed(404, 'no such thread');
        const access = await this.resolveAccess(who, id);
        if (access.isCall) return failed(404, 'no such thread');
        const service = this.deps.subagents;
        if (!service) return json({ subagents: [] });
        return json({
          subagents: await service.list(access.row, access.authorize('reply')),
        });
      }
      const threadSubagentAction = THREAD_SUBAGENT_ACTION_PATH.exec(pathname);
      if (threadSubagentAction && method === 'POST') {
        const [, encodedThread = '', encodedSubagent = '', action] =
          threadSubagentAction;
        const id = decodeSegment(encodedThread);
        const subagentId = decodeSegment(encodedSubagent);
        if (id === null || subagentId === null) {
          return failed(404, 'no such subagent');
        }
        const access = await this.resolveAccess(who, id);
        if (access.isCall) return failed(404, 'no such subagent');
        const service = this.deps.subagents;
        const authorize = () =>
          access.authorize(action === 'stop' ? 'stop' : 'reply');
        if (action === 'tool-gate') {
          if (!authorize()) return failed(403, 'worker control unavailable');
          if (!service) return failed(503, 'subagents are unavailable');
          const target = await this.body(request, WorkerGateBody);
          if (!(await this.recheckReply(who, access.row)))
            return failed(403, 'worker control unavailable');
          return (await service.setGate(
            access.row,
            subagentId,
            target,
            authorize,
          ))
            ? json({ updated: true })
            : failed(
                409,
                'Worker changed or unavailable. Refresh and try again.',
              );
        }
        if (action === 'stop') {
          if (!authorize()) {
            return failed(403, 'viewer access cannot stop subagents');
          }
          if (!service) return failed(503, 'subagents are unavailable');
          const ok = await service.stop(access.row, subagentId, authorize);
          if (ok === 'stopping') return json({ stopping: true }, 202);
          return ok ? json({ stopped: true }) : failed(404, 'no such subagent');
        }
        if (action === 'message') {
          if (!authorize()) {
            return failed(403, 'viewer access cannot message subagents');
          }
          if (!service) return failed(503, 'subagents are unavailable');
          const body = await this.body(request, SubagentMessageBody);
          if (
            (body.retryRun === undefined) !==
            (body.retryCreatedAt === undefined)
          )
            return failed(400, 'incomplete retry target');
          if (body.retryRun !== undefined && body.steer)
            return failed(400, 'cannot steer a retry');
          if (
            (body.steerRun === undefined) !==
              (body.steerCreatedAt === undefined) ||
            (body.steerRun !== undefined) !== (body.steer === true)
          )
            return failed(400, 'Invalid steering target');
          if (!(await this.recheckReply(who, access.row)))
            return failed(403, 'worker control unavailable');
          const ok = await service.message(
            access.row,
            subagentId,
            body.text,
            body.steer,
            body.retryRun,
            body.retryCreatedAt,
            body.steerRun,
            body.steerCreatedAt,
            authorize,
          );
          if (!ok && body.steer)
            return failed(
              409,
              'This assignment is no longer available to steer.',
            );
          if (!ok && body.retryRun !== undefined)
            return failed(
              409,
              'Retry unavailable. Refresh the worker and check its status.',
            );
          return ok
            ? json({ sent: true }, 202)
            : failed(404, 'no such subagent');
        }
      }
      const threadSubagent = THREAD_SUBAGENT_PATH.exec(pathname);
      if (threadSubagent && method === 'GET') {
        const [, encodedThread = '', encodedSubagent = ''] = threadSubagent;
        const id = decodeSegment(encodedThread);
        const subagentId = decodeSegment(encodedSubagent);
        if (id === null || subagentId === null) {
          return failed(404, 'no such subagent');
        }
        const access = await this.resolveAccess(who, id);
        if (access.isCall) return failed(404, 'no such subagent');
        const service = this.deps.subagents;
        if (!service) return failed(404, 'no such subagent');
        const detail = await service.transcript(
          access.row,
          subagentId,
          access.authorize('reply'),
        );
        return detail ? json(detail) : failed(404, 'no such subagent');
      }
      const threadSnapshots = THREAD_SNAPSHOTS_PATH.exec(pathname);
      if (threadSnapshots) {
        const [, encoded = ''] = threadSnapshots;
        const id = decodeSegment(encoded);
        if (id === null) return failed(404, 'no such thread');
        const access = await this.resolveAccess(who, id);
        if (access.isCall) return failed(404, 'no such thread');
        const service = this.deps.snapshots;
        if (!service) return failed(503, 'snapshots are unavailable');
        if (method === 'GET') {
          const items = await service.list(access.row.key);
          return json({
            snapshots: items.map((item) => this.snapshotView(item)),
          });
        }
        if (method === 'POST') {
          if (!access.authorize('reply')) {
            return failed(403, 'viewer access cannot create snapshots');
          }
          if (busy(this.deps.threads, access.row.key)) {
            return failed(409, 'cannot snapshot while a turn is running');
          }
          const rawText = await request.text();
          let label: string | null = null;
          if (rawText.trim()) {
            let parsedRaw: unknown;
            try {
              parsedRaw = JSON.parse(rawText);
            } catch {
              return failed(400, 'the body is not JSON');
            }
            const parsed = SnapshotCreateBody.safeParse(parsedRaw);
            if (!parsed.success) {
              const issue = parsed.error.issues[0];
              return failed(
                400,
                `${issue?.path.join('.') || 'the body'}: ${issue?.message ?? 'is invalid'}`,
              );
            }
            label = parsed.data.label ?? null;
          }
          if (!(await this.recheckReply(who, access.row)))
            return failed(403, 'this thread is read-only');
          const created = await service.capture(access.row.ref, label);
          const view = this.snapshotView(created);
          (this.deps.streams ?? this.deps.channel.streams).snapshotEvent(
            access.row.key,
            { action: 'created', snapshot: view },
          );
          return json({ snapshot: view }, 201);
        }
      }
      const threadSnapshotRestore = THREAD_SNAPSHOT_RESTORE_PATH.exec(pathname);
      if (threadSnapshotRestore && method === 'POST') {
        const [, encodedThread = '', encodedSnap = ''] = threadSnapshotRestore;
        const id = decodeSegment(encodedThread);
        const sid = decodeSegment(encodedSnap);
        if (id === null || sid === null) {
          return failed(404, 'no such snapshot');
        }
        const access = await this.resolveAccess(who, id);
        if (access.isCall) return failed(404, 'no such snapshot');
        if (!access.authorize('reply')) {
          return failed(403, 'viewer access cannot restore snapshots');
        }
        if (busy(this.deps.threads, access.row.key)) {
          return failed(409, 'cannot restore while a turn is running');
        }
        const service = this.deps.snapshots;
        if (!service) return failed(503, 'snapshots are unavailable');
        const restored = await service.restore(access.row.ref, sid);
        const view = this.snapshotView(restored);
        (this.deps.streams ?? this.deps.channel.streams).snapshotEvent(
          access.row.key,
          { action: 'restored', snapshot: view },
        );
        return json({
          snapshot: view,
          thread: this.view(await this.resolveAccess(who, id), ''),
        });
      }
      const threadSnapshot = THREAD_SNAPSHOT_PATH.exec(pathname);
      if (threadSnapshot && method === 'DELETE') {
        const [, encodedThread = '', encodedSnap = ''] = threadSnapshot;
        const id = decodeSegment(encodedThread);
        const sid = decodeSegment(encodedSnap);
        if (id === null || sid === null) {
          return failed(404, 'no such snapshot');
        }
        const access = await this.resolveAccess(who, id);
        if (access.isCall) return failed(404, 'no such snapshot');
        if (!access.authorize('reply')) {
          return failed(403, 'viewer access cannot delete snapshots');
        }
        const service = this.deps.snapshots;
        if (!service) return failed(503, 'snapshots are unavailable');
        const removed = await service.remove(access.row.ref, sid);
        if (!removed) return failed(404, 'no such snapshot');
        (this.deps.streams ?? this.deps.channel.streams).snapshotEvent(
          access.row.key,
          { action: 'deleted', snapshotId: sid },
        );
        return json({ ok: true });
      }
      const threadSuspend = THREAD_SANDBOX_SUSPEND_PATH.exec(pathname);
      if (threadSuspend && method === 'POST') {
        const [, encoded = ''] = threadSuspend;
        const id = decodeSegment(encoded);
        if (id === null) return failed(404, 'no such thread');
        const access = await this.resolveAccess(who, id);
        if (access.isCall) return failed(404, 'no such thread');
        if (!access.authorize('reply')) {
          return failed(403, 'viewer access cannot suspend workers');
        }
        if (busy(this.deps.threads, access.row.key)) {
          return failed(409, 'cannot suspend while a turn is running');
        }
        const service = this.deps.snapshots;
        if (!service) return failed(503, 'snapshots are unavailable');
        const sandboxState = await service.suspend(access.row.ref);
        return json({ sandboxState });
      }
      const threadArtifact = THREAD_ARTIFACT_PATH.exec(pathname);
      if (threadArtifact) {
        const [, encodedThread = '', encodedSite = ''] = threadArtifact;
        const id = decodeSegment(encodedThread);
        const site = decodeSegment(encodedSite);
        if (id === null || site === null)
          return failed(404, 'no such artifact');
        const access = await this.resolveAccess(who, id);
        if (access.isCall) return failed(404, 'no such artifact');
        if (!access.authorize('reply')) {
          return failed(403, 'you do not have edit permission on this thread');
        }
        if (method === 'PATCH') {
          return await this.patchArtifact(who, access.row, site, request);
        }
        if (method === 'DELETE') {
          return await this.deleteArtifact(who, access.row, site);
        }
      }
      const threadMembers = THREAD_MEMBERS_PATH.exec(pathname);
      if (threadMembers) {
        const [, encoded = ''] = threadMembers;
        const id = decodeSegment(encoded);
        if (id === null) return failed(404, 'no such thread');
        const access = await this.accessible(who, id);
        if (method === 'GET') return await this.listMembers(access);
        if (method === 'POST')
          return await this.addMember(who, access, request);
      }
      const threadMember = THREAD_MEMBER_PATH.exec(pathname);
      if (threadMember && method === 'DELETE') {
        const [, encodedThread = '', encodedPerson = ''] = threadMember;
        const id = decodeSegment(encodedThread);
        const personId = decodeSegment(encodedPerson);
        if (id === null || personId === null)
          return failed(404, 'no such member');
        const access = await this.accessible(who, id);
        return await this.removeMember(who, access, personId);
      }
      const imagePath = IMAGE_PATH.exec(pathname);
      if (method === 'GET' && imagePath) {
        const [, thread = '', id = ''] = imagePath;
        await this.accessible(who, thread);
        const index = new URL(request.url).searchParams.get('index') ?? '0';
        if (!/^[0-9]$/.test(index) || Number(index) >= ATTACHMENTS_MAX)
          return failed(404, 'no such image');
        const image = await this.deps.messages.image(thread, id, Number(index));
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
        const access = await this.resolveAccess(who, id);
        const { row } = access;
        if (action === 'favourite' && method === 'PUT') {
          if (this.stopped) throw new Refusal(503, 'Crew is restarting');
          const { favourite } = await this.body(
            request,
            z.strictObject({ favourite: z.boolean() }),
          );
          await this.members.setFavourite(row.key, who.id, favourite);
          return json({ favourite });
        }
        if (action === 'messages' && method === 'GET') {
          return await this.page(who, row, new URL(request.url).searchParams);
        }
        if (action === 'messages' && method === 'POST') {
          if (row.ref.channel === 'web') {
            return await this.reply(who, access, request);
          }
          if (!access.isCall) {
            return await this.replyExternal(who, access, request);
          }
          return failed(404, 'no such route');
        }
        if (action === 'stop' && method === 'POST') {
          if (access.isCall) return failed(404, 'no such route');
          const { channelUserId } = access;
          if (!access.authorize('stop')) {
            return failed(403, 'viewer access cannot stop turns');
          }
          if (!channelUserId) {
            return failed(403, 'no linked account on this channel');
          }
          await this.deps.threads.onStop(
            row.key,
            channelUserId,
            async () => {},
          );
          return json({}, 202);
        }
        if (action === 'events' && method === 'GET') {
          if (access.isCall) return failed(404, 'no such route');
          return await this.events(row, who, request);
        }
        if (row.ref.channel !== 'web') {
          return failed(404, 'no such route');
        }
        if (action === 'fork' && method === 'POST') {
          return await this.forkThread(who, row, request);
        }
        if (action === 'typing' && method === 'POST') {
          const body = await this.body(request, TypingBody);
          if (!access.authorize('reply'))
            return failed(403, 'this thread is read-only');
          this.deps.channel.setTyping(
            row.ref.thread,
            { ...who, name: displayName(request, who) },
            body.typing,
          );
          return json({ ok: true });
        }
      }
      const singleThread = THREAD_SINGLE_PATH.exec(pathname);
      if (singleThread && method === 'PATCH') {
        const [, encoded = ''] = singleThread;
        const id = decodeSegment(encoded);
        if (id === null) return failed(404, 'no such thread');
        const access = await this.accessible(who, id);
        return await this.patchThread(who, access, request);
      }
      return failed(404, 'no such route');
    } catch (error) {
      if (error instanceof SnapshotError) {
        if (error.status >= 500) {
          this.deps.log.warn('a snapshot request failed', {
            person: who.id,
            status: error.status,
            error: error.message,
          });
        }
        return failed(error.status, error.message);
      }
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

  private async audioAccess(who: PersonEntry, request: Request, id: string) {
    const row = await this.deps.rows.get(threadKey(webRef(id)));
    if (
      !row ||
      row.person !== who.id ||
      row.ref.channel !== 'web' ||
      row.ref.chat !== webRef(id).chat ||
      row.ref.thread !== id ||
      row.archived ||
      row.automationId ||
      row.automationOrigin ||
      row.visibility !== 'private' ||
      row.spaceId != null ||
      (await this.members.listForThread(row.key)).some(
        (m) => m.personId !== who.id,
      )
    )
      return;
    const actor = this.deps.people.get(who.id);
    if (
      !actor ||
      this.stopped ||
      request.headers.has('x-mate-member-view') ||
      this.deps.webCalls?.peersFor(id).length ||
      (actor.ownerLogin &&
        (!this.directOwner(who, request) || !this.directOwner(actor, request)))
    )
      return;
    const current = this.access.web(who, row);
    if (current?.role === 'owner') return { actor, current };
  }

  private async audioRoute(
    who: PersonEntry,
    request: Request,
    thread: string,
    take?: string,
  ): Promise<Response> {
    const { audio, radio } = this.deps;
    const { method } = request;
    const missing = () => failed(404, 'No such audio preview.');
    if (!audio || !z.uuid().safeParse(thread).success) return missing();
    const access = await this.audioAccess(who, request, thread);
    if (!access) return missing();
    const { row } = access.current;
    const scope = { owner: who.id, thread: row.key };
    const studio = async (): Promise<boolean> => {
      if (!radio || row.profile !== RADIO_PROFILE) return false;
      const live = await this.audioAccess(who, request, thread);
      if (!live) return false;
      const { actor, current } = live;
      const { admin } = this.deps;
      return !!(
        this.directOwner(actor, request) &&
        this.profiles.get(RADIO_PROFILE)?.radio &&
        sameThreadSession(row, current.row) &&
        current.authorize('reply') &&
        admin &&
        managesConnectors(admin, actor) &&
        admin.isScopedAgent?.(RADIO_PROFILE) &&
        admin.scopedOptions?.(actor).tools.includes(RADIO_TOOL)
      );
    };
    if (!take && method === 'GET') {
      const listing = await audio.list(scope);
      const proposal =
        radio && (await studio()) ? await radio.pending(row) : null;
      return Response.json(
        { ...listing, proposal: proposal ?? null },
        {
          headers: { 'Cache-Control': 'private, no-store' },
        },
      );
    }
    if (take === 'approve' && method === 'POST') {
      const { id } = await this.body(request, z.strictObject({ id: z.uuid() }));
      if (!radio || !(await studio()))
        return failed(403, 'Studio access required.');
      try {
        await radio.approve(row, id, studio);
        return json({ ok: true });
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === 'Invalid or stale radio programming'
        )
          return failed(409, 'This proposal is stale. Request a new preview.');
        throw error;
      }
    }
    if (!take && method === 'POST') {
      if (request.headers.get('content-type')?.toLowerCase() !== 'audio/mpeg')
        return failed(415, 'Upload an MP3 as audio/mpeg.');
      const name = new URL(request.url).searchParams.get('name') ?? '';
      if (!request.body) return failed(400, 'Missing audio.');
      if (Number(request.headers.get('content-length')) > TAKE_LIMIT)
        return failed(413, 'Upload up to 4 MiB.');
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of request.body) {
        size += chunk.byteLength;
        if (size > TAKE_LIMIT) return failed(413, 'Upload up to 4 MiB.');
        chunks.push(chunk);
      }
      if (!(await this.audioAccess(who, request, thread))) return missing();
      const result = await audio.add(
        scope,
        name,
        Buffer.concat(chunks, size),
        'upload',
      );
      if (result === 'invalid')
        return failed(400, 'Choose a valid MP3 up to 10 minutes long.');
      if (result === 'full')
        return failed(409, 'Audio storage is full. Delete unused takes.');
      if (result === 'inactive') return missing();
      return json({ ok: true });
    }
    if (!take || !z.uuid().safeParse(take).success) return missing();
    if (method === 'GET') {
      const data = await audio.read(scope, take);
      return data
        ? audioResponse(data, request.headers.get('range'))
        : missing();
    }
    if (method === 'PUT') {
      const { saved } = await this.body(
        request,
        z.strictObject({ saved: z.boolean() }),
      );
      if (await audio.save(scope, take, saved)) return json({ ok: true });
    }
    if (method === 'DELETE' && (await audio.delete(scope, take)))
      return json({ ok: true });
    return missing();
  }

  private async adminRoute(
    person: PersonEntry,
    method: string,
    pathname: string,
    request: Request,
  ): Promise<Response> {
    const admin = this.deps.admin;
    if (!admin?.isAdmin(person)) {
      return failed(403, 'this action requires a Crew admin');
    }
    if (method !== 'GET' && this.stopped) {
      return failed(503, 'Crew is restarting');
    }
    if (
      pathname === '/api/admin/teams' ||
      pathname.startsWith('/api/admin/teams/')
    ) {
      if (
        request.headers.has('x-mate-member-view') ||
        !admin.canManageAgents?.(person)
      )
        return failed(403, 'Team management unavailable');
      if (!this.deps.teams) return failed(503, STORE_DOWN);
      return teamRoute(request, {
        registry: this.deps.teams,
        actor: person.id,
        superAdmin: admin.isSuperAdmin?.(person) === true,
      });
    }
    if (pathname === '/api/admin/connectors' && method === 'GET') {
      const { mcp, oauth } = this.deps;
      const manage = managesConnectors(admin, person);
      const directOwner = manage && this.directOwner(person, request);
      const inventory = (mcp?.status?.(directOwner) ?? []).filter(
        (server) => server.name !== 'elevenlabs' || (oauth && directOwner),
      );
      if (!inventory.some((s) => s.name === 'kthx'))
        inventory.push({ name: 'kthx', online: true, tools: [] });
      const servers = inventory.map((server) =>
        oauth && server.name === oauth.provider.name
          ? {
              ...server,
              connected: oauth.connected,
              reviewAgentTools:
                !oauth.agentTools &&
                scopedVoice.some(
                  (name) =>
                    server.tools.includes(name) && oauth.enabled.includes(name),
                ),
              flowHelpers: flowHelpers.filter((name) =>
                server.tools.includes(name),
              ),
              scopedTools: scopedVoice.filter((name) =>
                server.tools.includes(name),
              ),
              enabled: oauth.enabled.filter((name) =>
                server.tools.includes(name),
              ),
              signInHost: new URL(oauth.provider.redirect).host,
            }
          : server.name === 'kthx'
            ? {
                ...server,
                tools: [...new Set([...server.tools, ...crewToolNames])],
                localTools: crewToolNames,
                grantHint:
                  'Engine role and app limits apply. Crew management requires a qualified administrator.',
              }
            : server,
      );
      return json({
        servers,
        canAddMcp: false,
        canManageMcp: false,
        canGrantPrivateMcp: manage,
        canManageRepoSources:
          admin.isSuperAdmin?.(person) === true && !!this.deps.repoSources,
        endpoints: [
          {
            title: 'Sites',
            access: 'Owner only · replace the site name',
            url: `https://<site>.${this.deps.kthxPublicZone ?? 'kthx.dev'}/api/mcp`,
          },
        ],
      });
    }
    const oauth = this.deps.oauth;
    const prefix = `/api/admin/connectors/${oauth?.provider.name}/`;
    if (oauth && pathname.startsWith(prefix)) {
      if (
        !this.directOwner(person, request) ||
        !managesConnectors(admin, person)
      )
        return failed(403, 'Owner required');
      const action = pathname.slice(prefix.length);
      const name = oauth.provider.name;
      const bridge = this.deps.mcp;
      if (method === 'GET' && action === 'callback') {
        let result = 'failed';
        try {
          if (!this.stopped) {
            await oauth.finish(person.id, new URL(request.url).searchParams);
            result = 'connected';
            await bridge?.reload?.(name);
          }
        } catch {
          result = 'failed';
        }
        return new Response(null, {
          status: 303,
          headers: {
            location: `/settings/channels/${result}`,
            'cache-control': 'no-store',
            'referrer-policy': 'no-referrer',
          },
        });
      }
      if (method === 'POST' && action === 'login') {
        return Response.json(
          { url: oauth.start(person.id) },
          { headers: { 'cache-control': 'no-store' } },
        );
      }
      if (method === 'DELETE' && action === 'login') {
        const revoked = await oauth.disconnect();
        await bridge?.reload?.(name);
        return json({ revoked });
      }
      if (method === 'PUT' && action === 'tools') {
        const { tools, approvedForAgents } = await this.body(
          request,
          z.strictObject({
            tools: z.array(z.string().max(64)).max(512),
            approvedForAgents: z.literal(true).optional(),
          }),
        );
        const current = bridge?.status?.().find((s) => s.name === name);
        if (
          !oauth.connected ||
          !current?.online ||
          tools.some((t) => !current.tools.includes(t))
        )
          return failed(409, 'Refresh the tool list before saving');
        await oauth.enable([...new Set(tools)], approvedForAgents);
        await bridge?.reload?.(name);
        return json({ ok: true });
      }
    }
    if (pathname === '/api/admin/site-principals' && method === 'GET') {
      if (!admin.canManageAgents?.(person))
        return failed(403, 'Crew agent management access required');
      const schedules = await this.deps.automations?.list(person);
      const personalIdentity = admin.personalChatSiteIdentity?.();
      return Response.json(
        {
          items: [
            ...this.deps.people.list().flatMap((p) =>
              p.logins.map((value) => ({
                value,
                label: p.name,
                meta: 'Person',
              })),
            ),
            ...(personalIdentity
              ? [
                  {
                    value: personalIdentity,
                    label: 'Personal chat (deployment identity)',
                    meta: 'Agent',
                  },
                ]
              : []),
            ...(admin.agents?.().agents ?? []).map((a) => ({
              value: a.identityEmail,
              label: a.id,
              meta: 'Agent',
            })),
            ...(schedules?.automations ?? []).flatMap((a) =>
              a.identityEmail
                ? [
                    {
                      value: a.identityEmail,
                      label: a.title,
                      meta: 'Automation',
                    },
                  ]
                : [],
            ),
          ],
        },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }
    if (pathname === '/api/admin/analytics' && method === 'GET') {
      const days = Number(new URL(request.url).searchParams.get('days') ?? 3);
      if (![1, 3, 7, 30].includes(days))
        return failed(400, 'Choose 1, 3, 7 or 30 days');
      if (!this.deps.analytics) return failed(503, STORE_DOWN);
      const memberView = request.headers.has('x-mate-member-view');
      const publications =
        !memberView && admin.canManageAgents?.(person) === true;
      const threads = new Map<string, string>();
      if (!memberView) {
        for (const { row } of await this.accessibleWeb(person)) {
          if (
            row.ref.channel === 'web' &&
            row.key === threadKey(row.ref) &&
            /^[a-zA-Z0-9_-]+$/.test(row.ref.thread)
          )
            threads.set(row.key, row.ref.thread);
        }
      }
      const report = await this.deps.analytics(days, { threads, publications });
      if (
        !admin.isAdmin(person) ||
        (publications && !admin.canManageAgents?.(person))
      )
        return failed(403, 'Access changed.');
      return Response.json(report, {
        headers: { 'Cache-Control': 'no-store' },
      });
    }
    if (pathname === '/api/admin/capacity' && method === 'GET') {
      if (request.headers.has('x-mate-member-view'))
        return failed(403, 'Admin view required');
      if (!this.deps.capacity) return failed(503, 'Capacity unavailable');
      return Response.json(this.deps.capacity(), {
        headers: { 'Cache-Control': 'no-store' },
      });
    }
    if (
      pathname === '/api/admin/people' ||
      pathname.startsWith('/api/admin/people/')
    ) {
      if (request.headers.has('x-mate-member-view'))
        return failed(403, 'Admin view required');
      const directOwner = this.directOwner(person, request);
      const headers = { 'Cache-Control': 'no-store' };
      if (method === 'GET' && pathname === '/api/admin/people' && admin.people)
        return Response.json(await admin.people(person, directOwner), {
          headers,
        });
      const id = /^\/api\/admin\/people\/([a-z][a-z0-9-]{0,30})$/.exec(
        pathname,
      )?.[1];
      if (method === 'PUT' && id && admin.changeAccess) {
        if (!directOwner || !admin.isSuperAdmin?.(person))
          return failed(
            403,
            'Sign in as the installation owner to change access.',
          );
        const change = await this.body(request, AccessChangeSchema);
        if (this.stopped) return failed(503, 'Crew is restarting');
        return Response.json(await admin.changeAccess(person, id, change), {
          headers,
        });
      }
      return failed(404, 'Unknown access target.');
    }
    if (pathname === '/api/admin/overview' && method === 'GET') {
      return json(await admin.overview());
    }
    if (pathname === '/api/admin/sandboxes' && method === 'GET') {
      try {
        const sandboxes = await this.deps.sandboxInventory?.();
        if (sandboxes) {
          return Response.json(
            { sandboxes },
            { headers: { 'Cache-Control': 'no-store' } },
          );
        }
      } catch (error) {
        this.deps.log.warn('sandbox inventory read failed', {
          error: plain(error),
        });
      }
      return failed(503, 'worker inventory is unavailable');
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
    if (
      (pathname === '/api/admin/rex-hosts' && method === 'PATCH') ||
      (pathname === '/api/admin/rex-hosts/test' && method === 'POST')
    ) {
      if (
        !this.canUseRex(person) ||
        !request.headers.has(PROXY_AUTH_HEADER) ||
        !admin.saveRexHosts
      )
        return failed(403, 'Owner access required');
      const { approved } = this.rexRegistry();
      if (method === 'POST') {
        const { host } = await this.body(
          request,
          z.strictObject({ host: z.string() }),
        );
        if (!approved.includes(host)) return failed(400, 'Unknown destination');
        try {
          const client = await connectRex(dialRex(host), 6000, request.signal);
          client.close();
          return json({ online: true });
        } catch {
          return json({ online: false });
        }
      }
      const rows = await this.body(request, RexHosts);
      if (rows.some((r) => !approved.includes(r.host)))
        return failed(400, 'Unknown destination');
      await admin.saveRexHosts(rows);
      return json({ ok: true });
    }
    if (pathname === '/api/admin/settings/guardrails') {
      if (!admin.isSuperAdmin?.(person))
        return failed(403, 'Superadmin required');
      const headers = { 'Cache-Control': 'no-store' };
      if (method === 'GET' && admin.guardrails) {
        return Response.json(await admin.guardrails(person), { headers });
      }
      if (method === 'PATCH' && admin.changeGuardrails) {
        const change = await this.body(request, GuardrailsChangeSchema);
        return Response.json(await admin.changeGuardrails(person, change), {
          headers,
        });
      }
    }
    if (pathname === '/api/admin/settings' && method === 'PATCH') {
      const patch = await this.body(request, EditableSettingsSchema);
      return json(await admin.updateSettings(patch));
    }
    if (
      pathname === '/api/admin/agents' ||
      pathname.startsWith('/api/admin/agents/')
    ) {
      if (!admin.canManageAgents?.(person))
        return failed(403, 'this action requires a qualified administrator');
      if (
        pathname === '/api/admin/agents' &&
        method === 'GET' &&
        admin.agents
      ) {
        const playground = request.headers.has('x-mate-member-view')
          ? undefined
          : admin.playgroundOptions?.(person);
        return Response.json(
          {
            ...this.inspectCatalogue(admin.agents(), person),
            versioning: !!admin.agentVersions,
            ...(playground ? { playground } : {}),
          },
          { headers: { 'Cache-Control': 'no-store' } },
        );
      }
      const playgroundId =
        /^\/api\/admin\/agents\/([a-z][a-z0-9-]{0,30})\/playground$/.exec(
          pathname,
        )?.[1];
      if (playgroundId && method === 'POST') {
        if (
          request.headers.has('x-mate-member-view') ||
          !admin.isSuperAdmin?.(person)
        )
          return failed(403, 'Superadmin required.');
        if (!admin.runPlayground) return failed(503, 'Playground unavailable.');
        const input = await this.body(request, PlaygroundSchema);
        if (this.stopped) return failed(503, 'Crew is restarting');
        const result = await admin.runPlayground(
          person,
          playgroundId,
          input,
          request.signal,
        );
        this.deps.log.info('Playground reply', {
          person: person.id,
          model: result.model,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          costUsd: result.costUsd,
        });
        return Response.json(result, {
          headers: { 'Cache-Control': 'no-store' },
        });
      }
      const versionId =
        /^\/api\/admin\/agents\/([a-z][a-z0-9-]{0,30})\/versions$/.exec(
          pathname,
        )?.[1];
      if (versionId && admin.agentVersions) {
        const headers = { 'Cache-Control': 'no-store' };
        if (method === 'GET')
          return Response.json(await admin.agentVersions(versionId, person), {
            headers,
          });
        if (method === 'POST' && admin.saveAgent) {
          const body = await this.body(
            request,
            z.strictObject({
              action: z.enum(['draft', 'publish', 'create']),
              linksRevision: z
                .string()
                .regex(/^[0-9a-f]{64}$/)
                .optional(),
              expected: z.number().int().nonnegative().optional(),
              label: z.string().trim().max(80).optional(),
              definition: AgentDefinitionSchema,
            }),
          );
          if ((body.action === 'create') !== (body.expected === undefined))
            return failed(
              400,
              'Expected version required for existing agents only.',
            );
          const catalogue = await admin.saveAgent(
            versionId,
            body.definition,
            managesConnectors(admin, person),
            {
              person,
              expected: body.expected,
              linksRevision: body.linksRevision,
              draft: body.action === 'draft',
              createOnly: body.action === 'create',
              label: body.label,
            },
          );
          return Response.json(
            { ...this.inspectCatalogue(catalogue, person), versioning: true },
            { headers },
          );
        }
      }
      const id = /^\/api\/admin\/agents\/([a-z][a-z0-9-]{0,30})$/.exec(
        pathname,
      )?.[1];
      const preview =
        /^\/api\/admin\/agents\/([a-z][a-z0-9-]{0,30})\/preview$/.exec(
          pathname,
        )?.[1];
      if (preview && method === 'POST' && admin.previewAgent) {
        const { definition, channel, mockRequester } = await this.body(
          request,
          z.strictObject({
            definition: AgentDefinitionSchema,
            mockRequester: z
              .string()
              .trim()
              .min(1)
              .max(100)
              .regex(/^[^\r\n]+$/)
              .nullable()
              .optional(),
            channel: z.enum(['web', 'discord']),
          }),
        );
        return Response.json(
          await admin.previewAgent(
            preview,
            definition,
            channel,
            person,
            managesConnectors(admin, person),
            mockRequester,
          ),
          { headers: { 'Cache-Control': 'no-store' } },
        );
      }
      if (id && method === 'GET' && admin.inspectAgentRemoval) {
        return json(await admin.inspectAgentRemoval(id, person));
      }
      if (id && method === 'POST' && admin.reassignAgentSite) {
        const { site, recipient } = await this.body(request, AgentSiteHandoff);
        return json(await admin.reassignAgentSite(id, person, site, recipient));
      }
      if (id && method === 'DELETE' && admin.deleteAgent) {
        return json({
          ...this.inspectCatalogue(await admin.deleteAgent(id, person), person),
          versioning: !!admin.agentVersions,
        });
      }
      if (id && method === 'PUT' && admin.saveAgent) {
        return json(
          this.inspectCatalogue(
            await admin.saveAgent(
              id,
              await this.body(request, AgentDefinitionSchema),
              managesConnectors(admin, person),
              { person },
            ),
            person,
          ),
        );
      }
    }
    if (
      (pathname === '/api/admin/delivery/lookup' ||
        pathname === '/api/admin/delivery/outstanding') &&
      method === 'POST'
    ) {
      const github = this.ownerGithub(person, request);
      if (!github) return failed(403, 'Owner access required.');
      const records = this.deps.deliveries;
      if (!records) return failed(503, 'Delivery history unavailable.');
      const body = await request.json().catch(() => null);
      if (pathname === '/api/admin/delivery/outstanding') {
        const page = z
          .strictObject({ after: z.int().positive().optional() })
          .safeParse(body);
        if (!page.success) return failed(400, 'Invalid delivery page.');
        if (!github.repos.some((entry) => entry.repo === github.checkout))
          return failed(403, 'Repository unavailable.');
        const result = await records.follows.list(
          person.id,
          github,
          page.data.after,
        );
        if (this.ownerGithub(person, request)?.revision !== github.revision)
          return failed(403, 'Access changed.');
        return Response.json(result, {
          headers: { 'cache-control': 'no-store' },
        });
      }
      const input = deliveryLookup.safeParse(body);
      if (!input.success) return failed(400, 'Invalid delivery lookup.');
      const scope = deliveryScope(person.id, github, input.data);
      if (!scope) return failed(403, 'Repository unavailable.');
      const result = await records.inspect(scope, input.data.before);
      if (this.ownerGithub(person, request)?.revision !== github.revision)
        return failed(403, 'Access changed.');
      if (!result) return failed(404, 'No delivery record.');
      return Response.json(result, {
        headers: { 'cache-control': 'no-store' },
      });
    }
    if (pathname === '/api/admin/connectors/github/repository-sources') {
      if (admin.isSuperAdmin?.(person) !== true)
        return failed(403, 'This action requires a Crew superadmin');
      const sources = this.deps.repoSources;
      if (!sources) return failed(503, 'GitHub repository sources unavailable');
      const headers = { 'Cache-Control': 'no-store' };
      if (method === 'GET')
        return Response.json(await sources.list(), { headers });
      if (method === 'PUT') {
        const result = await sources.save(
          await this.body(request, RepoSourcesUpdate),
        );
        if ('conflict' in result)
          return failed(
            409,
            'Repository sources changed. Reload before saving.',
          );
        if ('invalid' in result)
          return failed(
            400,
            'Could not verify pinned documents for ' +
              result.invalid +
              '. Check repository access, the base branch, revision, and document paths.',
          );
        return Response.json(result.snapshot, { headers });
      }
    }
    if (
      pathname === '/api/admin/github/personal' &&
      (method === 'GET' || method === 'PUT')
    ) {
      const current = this.ownerGithub(person, request);
      if (!current || !admin.savePersonalGithub)
        return failed(403, 'Owner access required.');
      const view =
        method === 'GET'
          ? current
          : await admin.savePersonalGithub(
              person,
              await this.body(request, PersonalGithubChange),
            );
      return Response.json(view, { headers: { 'cache-control': 'no-store' } });
    }
    if (pathname === '/api/admin/github/repositories' && method === 'GET') {
      if (!admin.canManageAgents?.(person)) {
        return failed(403, 'this action requires a qualified administrator');
      }
      if (!admin.githubRepositories) {
        return failed(503, 'GitHub repository discovery is unavailable');
      }
      const refresh = new URL(request.url).searchParams.get('refresh') === '1';
      return json(await admin.githubRepositories({ refresh }));
    }
    const automationPath =
      /^\/api\/admin\/automations(?:\/([a-f0-9-]{36})(\/run)?)?$/.exec(
        pathname,
      );
    if (automationPath) {
      const automations = this.deps.automations;
      if (!automations)
        return failed(503, 'Scheduled automations are unavailable.');
      const [, id, run] = automationPath;
      if (!id && method === 'GET') return json(await automations.list(person));
      if (!id && method === 'POST') {
        return json(
          await automations.save(
            person,
            await this.body(request, AutomationInput),
          ),
          201,
        );
      }
      if (id && !run && method === 'PUT') {
        return json(
          await automations.save(
            person,
            await this.body(request, AutomationInput),
            id,
          ),
        );
      }
      if (id && run && method === 'POST')
        return json(await automations.run(person, id), 202);
    }
    return failed(404, 'no such route');
  }

  private async verifyProxy(
    request: Request,
    allowCrew = false,
  ): Promise<boolean> {
    const raw = request.headers.get(PROXY_AUTH_HEADER)?.trim();
    if (!raw) return false;
    const bearer = raw.startsWith('Bearer ')
      ? raw.slice('Bearer '.length).trim()
      : null;
    if (await this.deps.proxyAuth?.verify(bearer)) return true;
    return (
      allowCrew && (await this.deps.crewProxyAuth?.verify(bearer)) === true
    );
  }

  private async identify(
    request: Request,
    server: Pick<Bun.Server<unknown>, 'requestIP'>,
  ): Promise<PersonEntry | Response> {
    if (request.headers.has(PROXY_AUTH_HEADER)) {
      const { host, pathname } = new URL(request.url);
      const crewRole = request.headers.get(PROXY_CREW_ROLE_HEADER);
      const rexUpgrade =
        (pathname === REX_PATH || REX_TARGET_PATH.test(pathname)) &&
        crewRole === 'admin' &&
        request.method === 'GET' &&
        request.headers.get('upgrade')?.toLowerCase() === 'websocket';
      const allowCrew =
        host === 'crew.kthx.dev' &&
        (crewRole === 'member' || crewRole === 'admin') &&
        !request.headers.has('x-mate-member-view') &&
        (pathname === TALK_PATH ||
          rexUpgrade ||
          (pathname.startsWith('/api/') &&
            !/^\/api\/(?:internal|impersonations|rex(?:-local)?)(?:\/|$)/.test(
              pathname,
            )));
      if (!(await this.verifyProxy(request, allowCrew))) {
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
      if (
        !person ||
        (personId && person.id !== personId) ||
        (login && !person.logins.includes(login))
      )
        return failed(403, 'Crew does not know this person');
      if (crewRole !== null) {
        if (
          !personId ||
          !login ||
          (crewRole !== 'member' && crewRole !== 'admin')
        ) {
          return failed(403, 'Crew proxy identity is incomplete');
        }
        if (crewRole === 'admin' && !hasCrewAdminGrant(person)) {
          return failed(403, 'Crew administrator grant is missing');
        }
        if (crewRole === 'member') {
          const { ownerLogin: _ownerLogin, ...member } = person;
          return {
            ...member,
            agentAccess: { all: false, ids: member.agentAccess?.ids ?? [] },
            superAdmin: false,
            admin: false,
          };
        }
      }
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
    if (!person) return failed(403, 'Crew does not know this tailnet login');
    return person;
  }

  private spaces() {
    return this.deps.spaces?.() ?? DEFAULT_SPACES;
  }

  private inspectCatalogue(catalogue: AgentCatalogue, person: PersonEntry) {
    const current = this.deps.people.get(person.id);
    const configured = this.deps.configured;
    const labels = (g: Grants) =>
      [
        g.kube && `Kubernetes (${g.kube})`,
        g.github && 'GitHub',
        g.ssh && 'SSH',
        g.talos && 'Talos',
        g.kthxSites && 'Sites',
        g.switchboard && 'Switchboard',
        g.vault && 'Vault',
      ].filter(Boolean);
    return {
      ...catalogue,
      agents: catalogue.agents.map((agent) => {
        const profile = this.profiles.get(agent.id);
        if (!profile || profile.personalChat) return agent;
        const eligible =
          profile.mode === 'interactive' &&
          !!current &&
          [current, person].every((caller) =>
            canRunThreadProfile(
              caller,
              profile,
              this.profiles.get(caller.profile),
            ),
          );
        return {
          ...agent,
          permissions: {
            ceiling: labels(profile.grants),
            eligible,
            ...(eligible && configured
              ? {
                  effective: labels(
                    effectiveGrants(profile.grants, configured),
                  ),
                }
              : {}),
          },
        };
      }),
    };
  }

  private canPreview(person: PersonEntry, request: Request): boolean {
    return (
      !request.headers.has('x-mate-member-view') &&
      this.deps.admin?.isAdmin(person) === true &&
      (person.voiceId !== null || this.deps.defaultVoice?.() === true) &&
      this.deps.previewAvailable?.() === true
    );
  }

  private directOwner(person: PersonEntry, request: Request) {
    const header = request.headers.has(PROXY_AUTH_HEADER)
      ? PROXY_LOGIN_HEADER
      : LOGIN_HEADER;
    return (
      !!person.ownerLogin &&
      !request.headers.has('x-mate-member-view') &&
      request.headers.get(header)?.trim().toLowerCase() === person.ownerLogin
    );
  }

  private ownerGithub(person: PersonEntry, request: Request) {
    if (!this.directOwner(person, request)) return;
    return this.deps.admin?.personalGithub?.(person);
  }

  private async me(person: PersonEntry, request: Request): Promise<Response> {
    const { rows, clock } = this.deps;
    const defaultVoice = this.deps.defaultVoice?.() === true;
    const voices = this.deps.voices ?? [];
    const defaultVoiceId = person.voiceId ?? this.deps.defaultVoiceId ?? '';
    const limits = this.deps.limits?.();
    const profiles = profilesFor(person, this.profiles);
    const memberView = request.headers.has('x-mate-member-view');
    const defaultSprite = memberView
      ? undefined
      : this.deps.spriteDefaultFor?.(person.id);
    const personal = personalChatFor(person, this.profiles);
    const identity =
      personal && !memberView
        ? await this.deps.instructions?.store.identity?.(person.id)
        : undefined;
    const effective =
      limits || isDefaultSuperAdmin(person)
        ? resolvePrincipalLimits(person, limits)
        : null;
    const teamTargets: Record<
      string,
      { coordinator: string; description: string }
    > = {};
    for (const id of profiles) {
      const team = this.profiles.get(id)?.team;
      if (team)
        teamTargets[id] = {
          coordinator: team.coordinatorName,
          description: team.description,
        };
    }
    const me = json({
      spaces: this.spaces(),
      person: {
        id: person.id,
        name: displayName(request, person),
        ...(person.ownerLogin ? { owner: true } : {}),
        profile: person.profile,
        ...(this.canPreview(person, request) ? { voicePreview: true } : {}),
        voice: !memberView && (person.voiceId !== null || defaultVoice),
        admin: this.deps.admin?.isAdmin(person) ?? false,
        ...((this.deps.admin?.isSuperAdmin?.(person) ?? effective?.superAdmin)
          ? { superAdmin: true }
          : {}),
      },
      ...(defaultVoice && voices.length > 0
        ? {
            voices: voices.map(({ id, label }) => ({ id, label })),
            defaultVoice: voiceIdToOption(voices, defaultVoiceId)?.id ?? null,
          }
        : {}),
      profiles,
      ...(personal
        ? {
            personalProfile: {
              id: personal.id,
              personalChat: true,
              ...(identity ? { name: identity.name } : {}),
            },
          }
        : {}),
      ...profileIdentities(profiles, this.profiles),
      ...(Object.keys(teamTargets).length ? { teamTargets } : {}),
      profileDescriptions: Object.fromEntries(
        profiles.map((id) => {
          const agent = personal?.id === id ? personal : this.profiles.get(id);
          if (agent?.description) return [id, agent.description];
          const name = agent?.displayName ?? id;
          if (/^pr[- ]janitor$/i.test(name))
            return [
              id,
              'Triages pull requests and follows up on failing checks',
            ];
          if (/^disco[- ]studio$/i.test(name))
            return [id, 'Creates music and audio clips'];
          const areas = [
            agent?.workspace && 'Works with project files',
            agent?.siteTools && 'Sites',
            agent?.teammates?.length && 'Team delegation',
            agent?.tools.wake && 'Follow-ups',
          ].filter(Boolean);
          return [id, areas.join(' · ') || 'General assistance'];
        }),
      ),
      ...(this.ownerGithub(person, request)
        ? { canManagePersonalGithub: true }
        : {}),
      ...(this.deps.admin?.canManageAgents?.(person)
        ? { canManageAgents: true }
        : {}),
      ...(this.canUseRex(person)
        ? {
            rexHost: this.deps.rexHost,
            rexTallboyHost: this.deps.rexTallboyHost,
            rexTargets: resolveRexTargets(this.deps).map(
              ({ id, label, host, directPort, tls }) => ({
                id,
                label,
                host,
                ...(directPort ? { directPort } : {}),
                direct: tls,
              }),
            ),
            rexRegistry: this.rexRegistry(),
          }
        : {}),
      models: this.pickerModels,
      textOnlyModels: this.deps.textOnlyModels ?? [],
      modelEfforts: this.deps.modelEfforts ?? {},
      defaultModel: this.defaultModelOf(person),
      ...(defaultSprite ? { defaultSprite } : {}),
      ...(this.deps.modelFor
        ? {
            profileModels: Object.fromEntries(
              profiles.map((id) => [id, this.deps.modelFor?.(id) ?? '']),
            ),
          }
        : {}),
      turnsToday: await rows.personTurns(person.id, utcDay(clock.now())),
      fallback: this.deps.fallback(),
    });
    me.headers.set('Cache-Control', 'no-store');
    return me;
  }

  private get pickerModels(): readonly string[] {
    return this.deps.pickerModels ?? this.deps.models ?? [];
  }

  private defaultModelOf(person: PersonEntry): string | null {
    const saved = this.deps.modelDefaults?.()[person.id];
    return saved && this.pickerModels.includes(saved) ? saved : null;
  }

  private async setModel(
    person: PersonEntry,
    request: Request,
  ): Promise<Response> {
    if (this.stopped) return failed(503, 'Crew is restarting');
    if (request.headers.has('x-mate-member-view'))
      return failed(403, 'Personal defaults cannot be changed in member view.');
    const set = this.deps.setModelDefault;
    if (!set) return failed(503, STORE_DOWN);
    const { model } = await this.body(
      request,
      z.strictObject({ model: z.string().min(1).nullable() }),
    );
    if (model !== null && !this.pickerModels.includes(model))
      return failed(400, 'this model is not available');
    await set(person.id, model);
    return json({ defaultModel: model });
  }

  private async setSprite(
    person: PersonEntry,
    request: Request,
  ): Promise<Response> {
    if (request.headers.has('x-mate-member-view'))
      return failed(403, 'Personal avatars cannot be changed in member view.');
    if (this.stopped) return failed(503, 'Crew is restarting');
    const set = this.deps.setSpriteDefault;
    if (!set) return failed(503, STORE_DOWN);
    const { sprite } = await this.body(
      request,
      z.strictObject({
        sprite: SpriteRecipeSchema.extend({ body: z.enum(cast) }).nullable(),
      }),
    );
    await set(person.id, sprite);
    return json({ defaultSprite: sprite });
  }

  private readonly pullCache = new Map<
    string,
    { until: number; observed?: number; state?: string; diff?: PullDiff }
  >();
  private activePullReads = 0;

  private pullStates(urls: string[], person: PersonEntry) {
    const pullObserved: Record<string, number> = {};
    const pullDiffs: Record<string, PullDiff> = {};
    const github = this.deps.github;
    const states: Record<string, string> = {};
    if (
      !github?.repositoryUrl ||
      !(this.deps.admin?.isAdmin(person) ?? person.admin)
    )
      return { pullStates: states, pullDiffs, pullObserved };
    for (const url of urls) {
      const number = url.split('/').pop();
      if (
        !number ||
        !/^\d+$/.test(number) ||
        url !== `${github.repositoryUrl}/pull/${number}`
      )
        continue;
      const cached = this.pullCache.get(url);
      pullObserved[url] = cached?.observed ?? 0;
      if (cached?.diff) pullDiffs[url] = cached.diff;
      if (cached?.state) states[url] = cached.state;
      if ((cached?.until ?? 0) > Date.now() || this.activePullReads >= 4)
        continue;
      if (this.pullCache.size >= 1024)
        this.pullCache.delete(this.pullCache.keys().next().value!);
      const entry = {
        observed: cached?.observed,
        diff: cached?.diff,
        state: cached?.state,
        until: Date.now() + 120000,
      };
      this.pullCache.set(url, entry);
      this.activePullReads++;
      void github
        .read<{
          updated_at: string;
          merged: boolean;
          draft: boolean;
          state: string;
          changed_files: number;
          additions: number;
          deletions: number;
        }>(`/pulls/${number}`)
        .then((p) => {
          entry.diff = [p.changed_files, p.additions, p.deletions].every(
            (n) => Number.isInteger(n) && n >= 0,
          )
            ? {
                files: p.changed_files,
                additions: p.additions,
                deletions: p.deletions,
              }
            : undefined;
          entry.observed = Date.parse(p.updated_at) || Date.now();
          entry.state = p.merged
            ? 'merged'
            : p.state === 'closed'
              ? 'closed'
              : p.draft
                ? 'draft'
                : 'open';
        })
        .catch(() => {
          entry.state = undefined;
          entry.diff = undefined;
        })
        .finally(() => {
          this.activePullReads--;
        });
    }
    return { pullStates: states, pullDiffs, pullObserved };
  }

  private async accessibleWeb(person: PersonEntry) {
    const [allWeb, personMemberships] = await Promise.all([
      this.deps.rows.list({ channel: 'web' }),
      this.members.listThreadsForPerson(person.id),
    ]);
    const membershipByKey = new Map(
      personMemberships.map((m) => [m.threadKey, m]),
    );
    const accessible: { row: ThreadRow; access: ThreadAccess }[] = [];
    for (const row of allWeb) {
      const access = this.access.web(person, row, membershipByKey.get(row.key));
      if (access) accessible.push({ row, access });
    }
    return accessible;
  }

  private async listWeb(
    person: PersonEntry,
    favourites: ReadonlySet<string>,
  ): Promise<ThreadView[]> {
    const accessible = await this.accessibleWeb(person);
    const [firsts, counts, links, waits] = await Promise.all([
      this.deps.messages.firsts(accessible.map(({ row }) => row.ref.thread)),
      this.members.countByThreads(accessible.map(({ row }) => row.key)),
      this.deps.messages.pullLinks?.(
        accessible.map(({ row }) => row.ref.thread),
      ),
      this.deps.messages.waits?.(accessible.map(({ row }) => row.ref.thread)),
    ]);
    return accessible.map(({ row, access }) => {
      const first = firsts.get(row.ref.thread) ?? '';
      const pending = this.queueTopic(row, first, () =>
        this.deps.messages.page(row.ref.thread, { limit: 8 }),
      );
      return {
        favourite: favourites.has(row.key),
        wait: waits?.get(row.ref.thread),
        pullLinks: links?.get(row.ref.thread),
        ...this.pullStates(links?.get(row.ref.thread) ?? [], person),
        ...this.view(access, first, pending, counts.get(row.key) ?? 0),
      };
    });
  }

  private async list(
    person: PersonEntry,
    scope: string | null,
  ): Promise<Response> {
    const favourites = await this.members.favouritesForPerson(person.id);
    const views =
      scope === 'external' ? [] : await this.listWeb(person, favourites);
    if (scope === 'web') {
      views.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return json({ threads: views });
    }
    if (this.deps.discordCalls) {
      const calls = (
        await this.deps.rows.list({ channel: 'discord', person: person.id })
      ).filter((row) => isDiscordCall(row.ref));
      const titles = await this.deps.discordCalls.firsts(
        calls.map((row) => row.ref.thread),
      );
      const store = this.deps.discordCalls;
      for (const row of calls) {
        const access = await this.access.platform(person, row);
        if (!access) continue;
        const first = titles.get(row.ref.thread) ?? '';
        const pending = this.queueTopic(row, first, () =>
          store.page(row.ref.thread, { limit: 8 }),
        );
        views.push({
          ...this.view(access, first || 'Discord voice call', pending),
          id: row.key,
          source: 'discord',
          favourite: favourites.has(row.key),
        });
      }
    }
    if (this.deps.archive) {
      const archive = this.deps.archive;
      const others = await this.deps.rows.list({});
      const candidates = others
        .filter(
          (row) =>
            row.ref.channel === 'discord' &&
            !isDiscordCall(row.ref) &&
            (!this.profiles.has(row.profile) ||
              this.profiles.get(row.profile)?.mode === 'interactive'),
        )
        .sort(
          (a, b) =>
            Number(favourites.has(b.key)) - Number(favourites.has(a.key)) ||
            b.updatedAt - a.updatedAt,
        )
        .slice(0, 25);
      for (let offset = 0; offset < candidates.length; offset += 4) {
        const found = await Promise.all(
          candidates.slice(offset, offset + 4).map(async (row) => {
            if (row.ref.channel !== 'discord') return null;
            const access = await this.access.platform(person, row);
            if (!access) return null;
            const title = row.topic
              ? ''
              : await archive.title(row).catch(() => '');
            const pending = this.queueTopic(row, title, async () =>
              (await archive.page(row, undefined, 8)).messages.reverse(),
            );
            return {
              ...this.view(access, title, pending),
              id: row.key,
              source: row.ref.channel,
              favourite: favourites.has(row.key),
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
    recent: () => Promise<WebMessage[]> = async () => [],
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

  private view(
    access: ThreadAccess,
    first: string,
    pending = false,
    memberCount?: number,
  ): ThreadView {
    const { row, role, canDrive, canReply, canStop } = access;
    const callPeers = this.deps.webCalls?.peersFor(row.ref.thread) ?? [];
    const streams = this.deps.streams ?? this.deps.channel.streams;
    const sandbox = streams.sandboxOf(row.key, row.sandbox ?? null);
    const sandboxState = streams.sandboxStateOf(
      row.key,
      row.sandboxState ?? (sandbox ? 'active' : 'none'),
    );
    const activeSnapshotId = streams.activeSnapshotOf(
      row.key,
      row.activeSnapshotId ?? null,
    );
    return {
      id: row.ref.thread,
      title:
        row.topic?.title ??
        title(
          cleanTopicText(first.trim().split('\n', 1)[0] ?? '') ||
            (row.ref.channel === 'web' ? '' : 'Conversation'),
        ),
      ...(row.topic ? { summary: row.topic.summary } : {}),
      ...(pending ? { topicPending: true } : {}),
      profile: row.profile,
      sprite: this.profiles.get(row.profile)?.sprite,
      ...(row.automationId ? { automationId: row.automationId } : {}),
      ...(row.effort ? { effort: row.effort } : {}),
      model:
        storedModel(row.model, this.deps.opencodeRetired) ??
        this.deps.modelFor?.(row.profile) ??
        null,
      ...(sandbox
        ? { sandbox, workerMetricsUrl: streams.workerMetricsOf(row.key) }
        : {}),
      sandboxState,
      ...(activeSnapshotId ? { activeSnapshotId } : {}),
      state: viewState(this.deps.threads.stateOf(row.key), row),
      turns: row.turns,
      updatedAt: new Date(
        row.ref.channel === 'web'
          ? (row.chatAt ?? row.createdAt)
          : row.updatedAt,
      ).toISOString(),
      canDrive,
      canReply,
      canStop,
      ...(row.ref.channel === 'web'
        ? {
            archived: row.archived ?? false,
            visibility: row.visibility ?? 'private',
            spaceId: row.spaceId ?? null,
            ownerId: row.person,
            role,
            ...(memberCount !== undefined ? { memberCount } : {}),
          }
        : {}),
      ...(callPeers.length > 0 ? { callPeers } : {}),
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
    operation: 'create' | 'fork',
  ): { profile: string; refusal: string | null } {
    const current = this.deps.people.get(person.id);
    const ceiling = current && this.profiles.get(current.profile);
    const personal = personalChatFor(current, this.profiles);
    if (!current || (!personal && ceiling?.mode !== 'interactive')) {
      this.deps.log.warn('web chat refused: assigned agent unavailable', {
        person: person.id,
        profile: person.profile,
        mode: ceiling?.mode ?? 'missing',
        operation,
      });
      throw new Refusal(
        403,
        'Your personal assistant is unavailable. Ask an administrator for help.',
      );
    }
    const own = { profile: personal?.id ?? current.profile, refusal: null };
    if (!asked || asked === personal?.id) return own;
    const wanted = this.profiles.get(asked);
    if (wanted?.mode !== 'interactive') {
      const chat = profilesFor(current, this.profiles)
        .map((id) => `+${chatAddress(id)}`)
        .join(', ');
      return {
        ...own,
        refusal: `${PROFILE_UNKNOWN} +${asked} — open one with ${chat}`,
      };
    }
    if (
      !canRunThreadProfile(current, wanted, ceiling) ||
      (current !== person &&
        !canRunThreadProfile(person, wanted, this.profiles.get(person.profile)))
    ) {
      return { ...own, refusal: ceilingRefusal(asked, current.profile) };
    }
    return { profile: asked, refusal: null };
  }

  private async create(
    person: PersonEntry,
    request: Request,
  ): Promise<Response> {
    if (this.stopped) throw new Refusal(503, 'Crew is restarting');
    const body = await this.body(request, Create);
    checkFiles(body);
    const spaceId = body.spaceId ?? null;
    const visibility: ThreadVisibility =
      body.visibility ?? (spaceId ? 'space' : 'private');
    if (visibility === 'space' && spaceId && !this.spaces().includes(spaceId))
      throw new Refusal(400, 'Unknown space');
    if (visibility === 'space' && !spaceId) {
      throw new Refusal(400, 'spaceId is required when visibility is space');
    }
    const tag = profileTag(body.text);
    if (body.profile && tag && tag.id !== body.profile) {
      throw new Refusal(
        400,
        `the message asks for +${tag.id} and the body for ${body.profile}`,
      );
    }
    const askedProfile = body.profile ?? tag?.id ?? null;
    const shared = visibility !== 'private';
    const { profile, refusal } = this.choose(person, askedProfile, 'create');
    if (
      (shared || person.agentAccess || askedProfile?.startsWith('team_')) &&
      refusal
    )
      throw new Refusal(403, refusal);
    const id = crypto.randomUUID();
    const ref = webRef(id);
    const profileModel = this.deps.modelFor?.(profile);
    const model =
      body.model ??
      this.defaultModelOf(person) ??
      (profileModel && this.deps.models?.includes(profileModel)
        ? profileModel
        : undefined);
    if (body.model && !(this.deps.models ?? []).includes(body.model)) {
      throw new Refusal(400, 'this model is not available');
    }
    if (
      body.effort &&
      (!model || !this.deps.modelEfforts?.[model]?.includes(body.effort))
    ) {
      throw new Refusal(
        400,
        'this effort is not available for the selected model',
      );
    }
    await this.deps.rows.create(ref, profile, person.id, model, {
      effort: body.effort,
      visibility,
      spaceId: visibility === 'space' ? spaceId : null,
    });
    const row = await this.deps.rows.get(threadKey(ref));
    if (!row || row.person !== person.id || row.profile !== profile)
      throw new Error('a new web thread has no matching row');
    const content = withFiles(body);
    const message = await this.deps.channel.store(id, {
      role: 'user',
      author: person.id,
      authorId: person.id,
      authorName: displayName(request, person),
      kind: 'prompt',
      text: content,
      ...(body.image ? { image: body.image } : {}),
      ...(body.images?.length ? { images: body.images } : {}),
    });
    this.deps.metrics.webMessage(person.id, 'thread');
    const llmText =
      shared && content
        ? `[${displayName(request, person)}]: ${content}`
        : content;
    if (refusal) await this.deps.channel.post(ref, refusal);
    else
      await this.deliver(
        shared ? null : request,
        person,
        row,
        message,
        llmText,
        body.images ?? body.image,
        undefined,
        undefined,
        !shared && content === body.text
          ? this.rexGrant(request, person, body.text)
          : undefined,
      );
    const pending = !refusal && this.queueTopic(row, body.text);
    return json(
      {
        thread: this.view(
          await this.webAccess(person, row),
          content || (body.image || body.images?.length ? 'Screenshot' : ''),
          pending,
          0,
        ),
      },
      201,
    );
  }

  private async reply(
    person: PersonEntry,
    access: ThreadAccess,
    request: Request,
  ): Promise<Response> {
    if (this.stopped) throw new Refusal(503, 'Crew is restarting');
    const body = await this.body(
      request,
      Post.extend({ model: Create.shape.model, effort: Create.shape.effort }),
    );
    checkFiles(body);
    const content = withFiles(body);
    const { row } = access;
    if (access.canDrive && row.archived)
      return failed(409, 'Restore or fork this archived session to reply');
    if (!access.authorize('reply')) {
      throw new Refusal(
        403,
        'this thread runs outside your agent permissions or you have viewer access',
      );
    }
    const selected =
      body.model ??
      storedModel(row.model, this.deps.opencodeRetired) ??
      this.deps.modelFor?.(row.profile);
    if (
      body.effort &&
      (!selected || !this.deps.modelEfforts?.[selected]?.includes(body.effort))
    )
      throw new Refusal(
        400,
        'this effort is not available for the selected model',
      );
    if (body.model !== undefined && !this.deps.models?.includes(body.model)) {
      throw new Refusal(400, 'this model is not available');
    }
    if (!(await this.recheckReply(person, row)))
      return failed(403, 'this thread is read-only');
    const membersCount =
      (await this.members.countByThreads([row.key])).get(row.key) ?? 0;
    const isShared =
      (row.visibility ?? 'private') !== 'private' ||
      membersCount > 0 ||
      row.person !== person.id;
    if (!(await this.deps.rows.touchChat(row.key)))
      return failed(409, 'Restore or fork this archived session to reply');
    const message = await this.deps.channel.store(row.ref.thread, {
      role: 'user',
      author: person.id,
      authorId: person.id,
      authorName: displayName(request, person),
      kind: 'prompt',
      text: content,
      ...(body.image ? { image: body.image } : {}),
      ...(body.images?.length ? { images: body.images } : {}),
    });
    this.deps.channel.setTyping(row.ref.thread, person, false);
    this.deps.metrics.webMessage(person.id, 'reply');
    const llmText =
      isShared && content
        ? `[${displayName(request, person)}]: ${content}`
        : content;
    await this.deliver(
      isShared ? null : request,
      person,
      row,
      message,
      llmText,
      body.images ?? body.image,
      body.model,
      body.effort,
      !isShared && content === body.text
        ? this.rexGrant(request, person, body.text)
        : undefined,
    );
    return json({ message }, 202);
  }

  private async replyExternal(
    person: PersonEntry,
    access: ThreadAccess,
    request: Request,
  ): Promise<Response> {
    if (this.stopped) throw new Refusal(503, 'Crew is restarting');
    const { row } = access;
    if (row.ref.channel !== 'discord') throw new Refusal(404, 'no such route');
    if (!access.canReply) {
      if (access.canStop) throw new Refusal(404, 'no such route');
      throw new Refusal(
        403,
        'this Discord thread runs outside your agent permissions',
      );
    }
    const body = await this.body(request, Post);
    checkFiles(body);
    const content = withFiles(body);
    if (body.image || body.images?.length)
      throw new Refusal(400, 'images can only be sent to web chats');
    if (content.length > DISCORD_WEB_REPLY_MAX) {
      throw new Refusal(400, 'this message is too long to send to Discord');
    }
    if (!(await this.recheckReply(person, row)) || !access.authorize('reply'))
      throw new Refusal(403, 'This thread is read-only');
    const sent = await this.deps.archive?.sendDiscord?.(
      row,
      person.id,
      content,
    );
    if (!sent) throw new Refusal(404, 'no such route');
    if (sent.authorId !== access.channelUserId)
      throw new Refusal(403, 'Linked account mismatch');
    await this.deps.threads
      .onMessage({
        authorize: this.authorizeReply(person, row),
        channel: row.ref.channel,
        id: sent.id,
        chat: row.ref.chat,
        threadId: row.ref.thread,
        authorId: sent.authorId,
        authorIsBot: false,
        content,
        mentionsMe: false,
      })
      .catch((error: unknown) =>
        this.deps.log.warn(
          'posted web reply could not reach the Discord queue',
          {
            error: plain(error),
          },
        ),
      );
    const createdAtMs = /^\d{15,22}$/.test(sent.id)
      ? Number(BigInt(sent.id) >> 22n) + 1_420_070_400_000
      : this.deps.clock.now();
    const message: WebMessage = {
      id: sent.id,
      role: 'user',
      author: person.id,
      authorName: displayName(request, person),
      text: content,
      createdAt: new Date(createdAtMs).toISOString(),
      tools: [],
      steps: [],
      outcome: null,
    };
    return json({ message }, 202);
  }

  private async recheckReply(person: PersonEntry, row: ThreadRow) {
    const id = row.ref.channel === 'web' ? row.ref.thread : row.key;
    const current = await this.resolveAccess(person, id);
    return sameThreadSession(row, current.row) && current.authorize('reply');
  }

  private authorizeReply(person: PersonEntry, row: ThreadRow) {
    return async (dispatch: ThreadRow) =>
      sameThreadSession(row, dispatch) && this.recheckReply(person, row);
  }

  private async deliver(
    request: Request | null,
    person: PersonEntry,
    row: ThreadRow,
    message: WebMessage,
    content: string,
    image?: WebImage | WebImage[],
    model?: string,
    effort?: ThreadRow['effort'],
    rex?: RexGrant,
  ): Promise<void> {
    const threadId = row.ref.thread;
    const crewOwner =
      !!request &&
      this.directOwner(person, request) &&
      row.person === person.id &&
      (row.visibility ?? 'private') === 'private' &&
      !row.automationId;
    await this.deps.threads.onMessage({
      ...(request &&
      !request.headers.has('x-mate-member-view') &&
      row.person === person.id &&
      !row.automationId &&
      !row.automationOrigin
        ? { directPersonal: true as const }
        : {}),
      ...(crewOwner ? { crewOwner: true as const } : {}),
      authorize: this.authorizeReply(person, row),
      ...(rex ? { rex } : {}),
      channel: 'web',
      id: message.id,
      chat: webRef(threadId).chat,
      threadId,
      authorId: person.id,
      authorIsBot: false,
      content,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(Array.isArray(image)
        ? {
            images: image.map(({ mimeType, data }) => ({
              type: 'image' as const,
              mimeType,
              data,
            })),
          }
        : image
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

  private rexRegistry() {
    return registry(this.deps, this.deps.admin?.rexHosts?.());
  }
  private rexGrant(request: Request, person: PersonEntry, text: string) {
    if (
      !this.deps.rexHost ||
      !request.headers.has(PROXY_AUTH_HEADER) ||
      !fromCrew(request)
    )
      return;
    return grantRex(
      text,
      () => this.rexRegistry().rows,
      () => this.canUseRex(person),
    );
  }

  private canUseRex(who: PersonEntry): boolean {
    return (
      !this.stopped &&
      !!this.deps.rexHost &&
      !!who.ownerLogin &&
      this.deps.admin?.canManageAgents?.(who) === true &&
      resolvePrincipalLimits(who, this.deps.limits?.()).superAdmin
    );
  }

  async rex(
    request: Request,
    server: Bun.Server<unknown>,
  ): Promise<Response | undefined> {
    if (this.stopped) return failed(503, 'Crew is restarting');
    if (!request.headers.has(PROXY_AUTH_HEADER))
      return failed(403, 'Console sign-in required');
    const who = await this.identify(request, server);
    if (who instanceof Response) return who;
    const url = new URL(request.url);
    if (url.search) return failed(400, 'Invalid terminal target');
    const targetMatch = REX_TARGET_PATH.exec(url.pathname);
    const targetId =
      url.pathname === REX_PATH ? 'rex' : (targetMatch?.[1] ?? undefined);
    const host = targetId
      ? findRexTarget(this.deps, targetId)?.host
      : undefined;
    const allowed = () =>
      this.canUseRex(who) &&
      this.rexRegistry().rows.some((r) => r.enabled && r.host === host);
    if (
      !host ||
      !allowed() ||
      (request.headers.has(PROXY_CREW_ROLE_HEADER) &&
        !this.directOwner(who, request))
    )
      return failed(403, 'Owner access required');
    if (!fromCrew(request) || request.headers.has('x-kthx-rex'))
      return failed(403, 'Invalid terminal origin');
    if (
      request.method !== 'GET' ||
      request.headers.get('sec-websocket-protocol') !== REX_PROTOCOL ||
      !server.upgrade(request, {
        headers: { 'sec-websocket-protocol': REX_PROTOCOL },
        data: { kind: 'rex', host, allowed },
      })
    )
      return failed(426, 'A terminal needs a WebSocket upgrade');
    return undefined;
  }

  async call(
    request: Request,
    server: Bun.Server<unknown>,
    upgrade: (
      person: PersonEntry & {
        threadProfile: string;
        accessSignal: AbortSignal;
      },
      thread: string,
      voice: string | null,
      history: readonly Turn[],
      mode: CallMode | 'preview',
    ) => Response | undefined,
  ): Promise<Response | undefined> {
    const who = await this.identify(request, server);
    if (who instanceof Response) return who;
    if (this.stopped) return failed(503, 'Crew is restarting');
    if (
      request.method !== 'GET' ||
      request.headers.get('upgrade')?.toLowerCase() !== 'websocket'
    )
      return failed(426, 'a call needs a WebSocket upgrade');
    if (!fromCrew(request)) return failed(403, 'a call must come from Crew');
    const accessSignal = this.deps.people.accessSignal(who.id);
    try {
      const params = new URL(request.url).searchParams;
      const rawVoice = params.get('voice');
      let voice: string | null = null;
      if (rawVoice !== null) {
        const found = findVoiceById(this.deps.voices ?? [], rawVoice);
        if (!found) return failed(400, 'invalid voice');
        voice = found.id;
      }
      const modeParam = params.get('mode');
      if (params.getAll('mode').includes('preview')) {
        if (!this.canPreview(who, request) || accessSignal.aborted)
          return failed(403, 'Voice preview unavailable');
        if (
          params.getAll('mode').length !== 1 ||
          params.getAll('thread').length !== 1 ||
          params.get('thread') !== 'preview'
        )
          return failed(400, 'Invalid preview');
        return upgrade(
          {
            ...who,
            name: displayName(request, who),
            threadProfile: who.profile,
            accessSignal,
          },
          '',
          voice,
          [],
          'preview',
        );
      }
      const mode: CallMode = modeParam === 'listen' ? 'listen' : 'talk';
      const raw = params.get('thread');
      if (raw && !/^[0-9a-f-]{36}$/i.test(raw))
        return failed(400, 'invalid thread');
      let thread = raw;
      let threadProfile = this.choose(who, null, 'create').profile;
      if (thread) {
        const access = await this.accessible(who, thread);
        threadProfile = access.row.profile;
        if (mode === 'talk' && !access.canReply) {
          throw new Refusal(
            403,
            'viewer access can listen in on this call only',
          );
        }
      } else {
        thread = crypto.randomUUID();
        await this.deps.rows.create(webRef(thread), threadProfile, who.id);
      }
      const history: Turn[] = raw
        ? (await this.deps.messages.page(thread, { limit: 30 }))
            .reverse()
            .filter(
              (line) =>
                line.text.trim() &&
                line.role !== 'notice' &&
                line.kind !== 'note' &&
                (line.role !== 'user' || line.author === who.id),
            )
            .map((line) => ({
              role: line.role === 'user' ? 'user' : 'agent',
              content: line.text.slice(0, 1_500),
            }))
        : [];
      if (accessSignal.aborted) return failed(403, 'Access changed');
      return upgrade(
        {
          ...who,
          name: displayName(request, who),
          threadProfile,
          accessSignal,
        },
        thread,
        voice,
        history,
        mode,
      );
    } catch (error) {
      if (error instanceof Refusal) return failed(error.status, error.message);
      this.deps.log.warn('a web call failed', {
        person: who.id,
        error: plain(error),
      });
      return failed(503, STORE_DOWN);
    }
  }

  private async resolveAccess(
    who: PersonEntry,
    id: string,
  ): Promise<ThreadAccess> {
    if (!id.startsWith('discord:')) return this.accessible(who, id);
    const row = await this.deps.rows.get(id);
    const access = row?.key === id && (await this.access.platform(who, row));
    if (!access) throw new Refusal(404, 'no such thread');
    return access;
  }

  private async accessible(
    person: PersonEntry,
    id: string,
  ): Promise<ThreadAccess> {
    const row = await this.deps.rows.get(threadKey(webRef(id)));
    if (!row) throw new Refusal(404, 'no such thread');
    return this.webAccess(person, row);
  }

  private async webAccess(
    person: PersonEntry,
    row: ThreadRow,
  ): Promise<ThreadAccess> {
    const membership = await this.members.get(row.key, person.id);
    const access = this.access.web(person, row, membership);
    if (!access) throw new Refusal(404, 'no such thread');
    return access;
  }

  private async patchThread(
    person: PersonEntry,
    access: ThreadAccess,
    request: Request,
  ): Promise<Response> {
    if (this.stopped) throw new Refusal(503, 'Crew is restarting');
    if (!access.canManage) {
      throw new Refusal(403, 'only the thread owner can update this session');
    }
    const patch = await this.body(request, ThreadPatchBody);
    if ('title' in patch) {
      await this.deps.rows.rename(access.row.key, patch.title);
    } else {
      const sharing =
        patch.visibility !== undefined || patch.spaceId !== undefined;
      const nextVis =
        patch.visibility ??
        (patch.spaceId ? 'space' : (access.row.visibility ?? 'private'));
      const nextSpace =
        nextVis === 'space'
          ? (patch.spaceId ?? access.row.spaceId ?? null)
          : null;
      if (
        sharing &&
        nextSpace &&
        nextSpace !== access.row.spaceId &&
        !this.spaces().includes(nextSpace)
      )
        throw new Refusal(400, 'Unknown space');
      if (sharing && nextVis === 'space' && !nextSpace) {
        throw new Refusal(400, 'spaceId is required for space visibility');
      }
      if (patch.archived && !access.row.archived && !access.isCall) {
        if (busy(this.deps.threads, access.row.key)) {
          return failed(409, 'Stop the turn before archiving this session');
        }
        await this.deps.snapshots?.suspend(access.row.ref);
      }
      await this.deps.rows.patch(access.row.key, {
        ...(sharing ? { visibility: nextVis, spaceId: nextSpace } : {}),
        ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
      });
      if (sharing) this.invalidatePrivateStreams(access.row.key);
    }
    const updated = await this.deps.rows.get(access.row.key);
    if (!updated) throw new Refusal(404, 'no such thread');
    const first =
      (await this.deps.messages.firsts([updated.ref.thread])).get(
        updated.ref.thread,
      ) ?? '';
    const counts = await this.members.countByThreads([updated.key]);
    return json({
      thread: this.view(
        await this.webAccess(person, updated),
        first,
        false,
        counts.get(updated.key) ?? 0,
      ),
    });
  }

  private async listMembers(access: ThreadAccess): Promise<Response> {
    const members = await this.members.listForThread(access.row.key);
    const owner = access.row.person
      ? this.deps.people.get(access.row.person)
      : undefined;
    return json({
      owner: owner
        ? { id: owner.id, name: owner.name, profile: owner.profile }
        : null,
      members: members.map((m) => {
        const entry = this.deps.people.get(m.personId);
        return {
          personId: m.personId,
          name: entry?.name ?? m.personId,
          profile: entry?.profile ?? null,
          role: m.role,
          addedBy: m.addedBy,
        };
      }),
      role: access.role,
      canDrive: access.canDrive,
      canReply: access.canReply,
      canStop: access.canStop,
    });
  }

  private async addMember(
    person: PersonEntry,
    access: ThreadAccess,
    request: Request,
  ): Promise<Response> {
    if (this.stopped) throw new Refusal(503, 'Crew is restarting');
    if (!access.canManage) {
      throw new Refusal(403, 'only the thread owner can invite members');
    }
    const body = await this.body(request, MemberPutBody);
    const target = this.deps.people.get(body.personId);
    if (!target) throw new Refusal(404, 'no such person');
    if (target.id === access.row.person) {
      throw new Refusal(400, 'the owner already has access');
    }
    const ceilingOk = this.access.canUseProfile(target, access.row);
    const requested = body.role ?? 'editor';
    const role: ThreadMemberRole = ceilingOk ? requested : 'viewer';
    const member = await this.members.upsert({
      threadKey: access.row.key,
      personId: target.id,
      role,
      addedBy: person.id,
    });
    this.invalidatePrivateStreams(access.row.key);
    return json({
      member: {
        personId: member.personId,
        name: target.name,
        profile: target.profile,
        role: member.role,
        addedBy: member.addedBy,
      },
    });
  }

  private async removeMember(
    person: PersonEntry,
    access: ThreadAccess,
    personId: string,
  ): Promise<Response> {
    if (this.stopped) throw new Refusal(503, 'Crew is restarting');
    if (!access.canManage && person.id !== personId) {
      throw new Refusal(403, 'only the thread owner can remove members');
    }
    const removed = await this.members.remove(access.row.key, personId);
    if (!removed) throw new Refusal(404, 'no such member');
    return json({ deleted: true, personId });
  }

  private async forkThread(
    person: PersonEntry,
    source: ThreadRow,
    request: Request,
  ): Promise<Response> {
    if (this.stopped) throw new Refusal(503, 'Crew is restarting');
    const raw = await request.text();
    let parsedJson: unknown = {};
    if (raw.trim()) {
      try {
        parsedJson = JSON.parse(raw);
      } catch {
        throw new Refusal(400, 'the body is not JSON');
      }
    }
    const parsed = ForkBody.safeParse(parsedJson);
    if (!parsed.success) {
      throw new Refusal(400, 'invalid fork request');
    }
    const asked = parsed.data.profile ?? source.profile;
    if (
      asked !== source.profile &&
      (asked.startsWith('team_') || source.profile.startsWith('team_'))
    )
      throw new Refusal(
        403,
        'A Team thread can only fork within the same Team.',
      );
    const { profile, refusal } = this.choose(person, asked, 'fork');
    if (refusal) throw new Refusal(403, refusal);
    const id = crypto.randomUUID();
    const ref = webRef(id);
    await this.deps.rows.create(
      ref,
      profile,
      person.id,
      storedModel(source.model, this.deps.opencodeRetired),
      {
        effort: source.effort,
        visibility: 'private',
        spaceId: null,
      },
    );
    const history = (
      await this.deps.messages.page(source.ref.thread, { limit: 40 })
    ).reverse();
    let firstTitle = '';
    for (const msg of history) {
      if (!firstTitle && msg.role === 'user') firstTitle = msg.text;
      await this.deps.messages.add(id, {
        role: msg.role,
        author: msg.author,
        ...(msg.authorId ? { authorId: msg.authorId } : {}),
        ...(msg.authorName ? { authorName: msg.authorName } : {}),
        ...(msg.kind ? { kind: msg.kind } : {}),
        text: msg.text,
        tools: msg.tools,
        steps: msg.steps,
        outcome: msg.outcome,
      });
    }
    if (this.deps.artifacts) {
      const bound = await this.deps.artifacts.listForThread(source.key);
      for (const art of bound) {
        await this.deps.artifacts.upsertOnWrite({
          threadKey: threadKey(ref),
          siteName: art.siteName,
          title: art.title,
          visibility: art.visibility,
          createdBy: art.createdBy,
        });
      }
    }
    const created = await this.deps.rows.get(threadKey(ref));
    if (!created) throw new Error('forked thread has no row');
    return json(
      {
        thread: this.view(
          await this.webAccess(person, created),
          firstTitle || 'Forked thread',
          false,
          0,
        ),
      },
      201,
    );
  }

  private artifactView(artifact: ThreadArtifact) {
    const zone = this.deps.kthxPublicZone ?? 'kthx.dev';
    const threadId = artifact.threadKey.startsWith('web:')
      ? artifact.threadKey.slice('web:'.length)
      : artifact.threadKey;
    return {
      site: artifact.siteName,
      threadId,
      threadKey: artifact.threadKey,
      url: `https://${artifact.siteName}.${artifact.visibility === 'household' ? 'internal.' : ''}${zone}`,
      title: artifact.title,
      visibility: artifact.visibility,
      version: artifact.version,
      pinnedToOps: artifact.pinnedToOps,
      pinnedTitle: artifact.pinnedTitle,
      createdBy: artifact.createdBy,
      updatedAt: new Date(artifact.updatedAt).toISOString(),
    };
  }

  private snapshotView(snapshot: SnapshotRecord) {
    return {
      id: snapshot.id,
      threadKey: snapshot.threadKey,
      kind: snapshot.kind,
      trigger: snapshot.trigger,
      label: snapshot.label,
      sandboxName: snapshot.sandboxName,
      sizeBytes: snapshot.sizeBytes,
      sha256: snapshot.sha256,
      codec: snapshot.codec,
      gitBranch: snapshot.gitBranch,
      gitSha: snapshot.gitSha,
      gitDirty: snapshot.gitDirty,
      shapeKey: snapshot.shapeKey,
      createdAt: new Date(snapshot.createdAt).toISOString(),
      expiresAt: snapshot.expiresAt
        ? new Date(snapshot.expiresAt).toISOString()
        : null,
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
    if (!(await this.recheckReply(person, row)))
      return failed(403, 'this thread is read-only');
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
    (this.deps.streams ?? this.deps.channel.streams).artifact(row.key, {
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
    if (!(await this.recheckReply(person, row)))
      return failed(403, 'this thread is read-only');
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
    (this.deps.streams ?? this.deps.channel.streams).artifact(row.key, {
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

  private messageFor(person: PersonEntry, message: WebMessage): WebMessage {
    if (
      message.role !== 'assistant' ||
      !message.authorId ||
      profilesFor(person, this.profiles).includes(message.authorId)
    )
      return message;
    const { authorId, authorName, ...visible } = message;
    return authorName === authorId ? visible : { ...visible, authorName };
  }

  private async page(
    person: PersonEntry,
    row: ThreadRow,
    params: URLSearchParams,
  ): Promise<Response> {
    const before = params.get('before') ?? undefined;
    const local = isDiscordCall(row.ref)
      ? this.deps.discordCalls
      : row.ref.channel === 'web'
        ? this.deps.messages
        : undefined;
    const validBefore = local
      ? /^\d{1,15}$/.test(before ?? '')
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
    if (!local) {
      const result = (await this.deps.archive?.page(row, before, limit)) ?? {
        messages: [],
        hasEarlier: false,
      };
      if (this.deps.traces && result.messages.length > 0) {
        const traces = await this.deps.traces.forMessages(
          row.key,
          result.messages.map((m) => m.id),
        );
        if (traces.size > 0) {
          return json({
            ...result,
            messages: result.messages.map((m) => {
              if (m.role !== 'assistant') return m;
              const trace = traces.get(m.id);
              if (!trace) return m;
              return this.messageFor(person, {
                ...m,
                ...trace.author,
                tools: trace.tools,
                steps: trace.steps,
                outcome: trace.outcome,
              });
            }),
          });
        }
      }
      return json(result);
    }
    const page = await local.page(row.ref.thread, { before, limit });
    return json({
      messages: page
        .reverse()
        .map((message) => this.messageFor(person, message)),
      hasEarlier: page.length >= limit,
    });
  }

  private async events(
    row: ThreadRow,
    person: PersonEntry,
    request: Request,
  ): Promise<Response> {
    const id = row.ref.thread;
    const { clock } = this.deps;
    const streams = this.deps.streams ?? this.deps.channel.streams;
    const accessSignal = this.deps.people.accessSignal(person.id);
    const bus = streams.bus(row.key);
    const revision = this.sharingRevision.get(bus);
    const frame = (event: WebEvent, live = false) => {
      let data =
        event.event === 'message' || event.event === 'final'
          ? this.messageFor(person, event.data as WebMessage)
          : event.data;
      if (live && privateViewer && revision === this.sharingRevision.get(bus)) {
        if (event.event === 'tool')
          data = liveTool(data as ToolCall, person.id);
        if (event.event === 'final') {
          const message = data as WebMessage;
          if (message.tools)
            data = {
              ...message,
              tools: message.tools.map((t) => liveTool(t, person.id)),
            };
        }
      }
      const id = event.id > 0 ? `id: ${event.id}\n` : '';
      return `${id}event: ${event.event}\ndata: ${JSON.stringify(data)}\n\n`;
    };
    const header = request.headers.get('last-event-id');
    const encoder = new TextEncoder();
    const shared =
      row.ref.channel === 'web' &&
      ((row.visibility ?? 'private') !== 'private' ||
        (await this.members.countByThreads([row.key])).get(row.key)! > 0);
    const login = request.headers
      .get(
        request.headers.has(PROXY_AUTH_HEADER)
          ? PROXY_LOGIN_HEADER
          : LOGIN_HEADER,
      )
      ?.trim()
      .toLowerCase();
    const privateViewer =
      !shared &&
      row.ref.channel === 'web' &&
      !row.automationId &&
      row.person === person.id &&
      !request.headers.has('x-mate-member-view') &&
      login &&
      person.logins.includes(login);
    let cleanup = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        let ping: Handle | null = null;
        let unlisten = () => {};
        let unwatch = () => {};
        let open = true;
        const write = (text: string) => {
          if (!open) return;
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            cleanup();
          }
        };
        const revoke = () => {
          if (open) {
            cleanup();
            controller.close();
          }
        };
        cleanup = () => {
          if (!open) return;
          accessSignal.removeEventListener('abort', revoke);
          open = false;
          unlisten();
          unwatch();
          if (ping) clock.cancel(ping);
        };
        if (accessSignal.aborted) {
          revoke();
          return;
        }
        accessSignal.addEventListener('abort', revoke, { once: true });
        let delivery: string | null = null;
        let checking = false;
        const checkDelivery = async () => {
          if (
            !privateViewer ||
            !this.deps.deliveries ||
            checking ||
            !open ||
            !row.profile
          )
            return;
          checking = true;
          let next: string | null = null;
          try {
            const github = this.ownerGithub(person, request);
            if (github && revision === this.sharingRevision.get(bus)) {
              const notice = await this.deps.deliveries.follows.notice(
                row.key,
                person.id,
                row.profile,
                github,
              );
              if (
                revision === this.sharingRevision.get(bus) &&
                this.ownerGithub(person, request)?.revision === github.revision
              )
                next = notice;
            }
          } catch {
            next = null;
          } finally {
            checking = false;
          }
          if (next !== delivery) {
            delivery = next;
            write(
              `event: delivery\ndata: ${JSON.stringify({ text: delivery })}\n\n`,
            );
          }
        };
        const tick = () => {
          void checkDelivery();
          write('event: ping\ndata: {}\n\n');
          if (!busy(this.deps.threads, row.key)) {
            write('event: state\ndata: {"busy":false}\n\n');
          }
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
        const isBusy = busy(this.deps.threads, row.key);
        const sandbox = streams.sandboxOf(row.key, row.sandbox ?? null);
        const sandboxState = streams.sandboxStateOf(
          row.key,
          row.sandboxState ?? (sandbox ? 'active' : 'none'),
        );
        const activeSnapshotId = streams.activeSnapshotOf(
          row.key,
          row.activeSnapshotId ?? null,
        );
        const stateData = {
          busy: isBusy,
          ...(sandbox
            ? {
                sandbox,
                workerMetricsUrl: streams.workerMetricsOf(row.key),
              }
            : {}),
          ...(sandboxState === 'suspended' || sandboxState === 'snapshotted'
            ? { sandboxState }
            : {}),
          ...(activeSnapshotId ? { activeSnapshotId } : {}),
        };
        write(`event: state\ndata: ${JSON.stringify(stateData)}\n\n`);
        if (header === null) {
          const snap = streams.snapshot(row.key);
          if (isBusy && snap?.working) {
            write('event: working\ndata: {}\n\n');
            for (const tool of snap.tools) {
              write(`event: tool\ndata: ${JSON.stringify(tool)}\n\n`);
            }
            for (const step of snap.steps) {
              write(`event: step\ndata: ${JSON.stringify({ text: step })}\n\n`);
            }
            if (snap.text || snap.status) {
              write(
                `event: live\ndata: ${JSON.stringify({ text: snap.text, status: snap.status })}\n\n`,
              );
            }
          }
          if (snap?.notice) {
            write(
              `event: notice\ndata: ${JSON.stringify({ text: snap.notice })}\n\n`,
            );
          }
          for (const sub of streams.subagentsOf(row.key)) {
            write(`event: subagent\ndata: ${JSON.stringify(sub)}\n\n`);
          }
        }
        void checkDelivery();
        unlisten = bus.listen((event) => write(frame(event, true)));
        unwatch =
          row.ref.channel === 'web'
            ? this.deps.channel.watchPresence(id, person, shared)
            : () => {};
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

export interface WebListener extends ChannelListener {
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
      const channel = new WebChannel({
        people,
        store: core.messages,
        clock,
        log,
        ...(core.streams ? { streams: core.streams } : {}),
        busy: (id) => busy(core.threads, id),
      });
      const handlers = talkHandlers({
        config: options.voice ?? null,
        previewModel: () => core.realtimeVoiceModel?.() ?? null,
        clock,
        log,
        ...(core.instructions ? { instructions: core.instructions } : {}),
        usesPersonalInstructions: (person) =>
          !personalChatSlot(core.profiles ?? new Map()) ||
          Boolean(
            person.threadProfile &&
              core.profiles?.get(person.threadProfile)?.personalChat,
          ),
        deviceTools: () => core.mcp?.tools(),
        work: (person, thread) => {
          const entry = people.get(person.id);
          const ceiling = entry && core.profiles?.get(entry.profile);
          const selected = person.threadProfile
            ? core.profiles?.get(person.threadProfile)
            : ceiling;
          const profile = selected?.personalChat
            ? personalChatFor(entry, core.profiles!)
            : canRunThreadProfile(entry, selected, ceiling)
              ? selected
              : undefined;
          return {
            startTask: async (task, onResult) => {
              if (!profile || person.accessSignal?.aborted)
                throw new Error('Access changed');
              if (!(await core.rows.touchChat(threadKey(webRef(thread)))))
                throw new Error(
                  'Restore or fork this archived session to reply',
                );
              const message = await channel.store(thread, {
                role: 'user',
                author: person.id,
                text: `voice: ${task}`,
              });
              await core.threads.onMessage({
                channel: 'web',
                id: message.id,
                chat: webRef(thread).chat,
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
            recall:
              profile?.tools.recall && !profile.team && entry && core.recall
                ? privateRecall(
                    core.recall,
                    core.rows,
                    core.members,
                    threadKey(webRef(thread)),
                    () =>
                      person.accessSignal?.aborted ||
                      !handlers.calls
                        ?.peersFor(thread)
                        .every((peer) => peer.id === person.id)
                        ? undefined
                        : people.get(person.id)?.id,
                  )
                : null,
            github: profile?.grants.github ? (core.github ?? null) : null,
            leetify: core.leetify ?? null,
            mcpTools: core.mcp?.tools() ?? [],
            allowsMcp: (name) => {
              const caller = people.get(person.id);
              const assigned = caller && core.profiles?.get(caller.profile);
              const selected = person.threadProfile
                ? core.profiles?.get(person.threadProfile)
                : assigned;
              const agent = selected?.personalChat
                ? personalChatFor(caller, core.profiles!)
                : selected;
              return (
                !!caller &&
                !!assigned &&
                !!agent &&
                canRunThreadProfile(caller, agent, assigned) &&
                lists(assigned, name) &&
                lists(agent, name)
              );
            },
            ownerName: person.name,
            memory:
              !personalChatSlot(core.profiles ?? new Map()) &&
              entry &&
              entry.profile === core.defaultAgent?.()
                ? core.memory
                : undefined,
            voicePolicy: core.voicePolicy,
            voiceTuning: core.voiceTuning,
            voicePrompt: core.voicePrompt,
            realtimeVoiceModel: core.realtimeVoiceModel,
            now: () => clock.now(),
          };
        },
        transcript: (person, thread, role, text) => {
          void core.rows
            .touchChat(threadKey(webRef(thread)))
            .then((active) =>
              active
                ? channel.store(thread, {
                    role: role === 'agent' ? 'assistant' : 'user',
                    author: role === 'agent' ? 'mate' : person.id,
                    text,
                  })
                : undefined,
            )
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
        channel,
        people,
        trustedProxies: config.trustedProxies,
        ...(config.rexHost ? { rexHost: config.rexHost } : {}),
        ...(config.rexTallboyHost
          ? { rexTallboyHost: config.rexTallboyHost }
          : {}),
        ...(config.rexFleetHosts
          ? { rexFleetHosts: config.rexFleetHosts }
          : {}),
        crewProxyAuth: config.crewProxyIssuer
          ? new OidcTokenVerifier(
              {
                issuer: config.crewProxyIssuer,
                audience: 'crew-mate',
                subject: 'system:serviceaccount:kthx:crew-proxy-native',
              },
              { singleAudience: true },
            )
          : null,
        proxyAuth: config.proxyAuth
          ? new OidcTokenVerifier(config.proxyAuth)
          : null,
        clock,
        log,
        metrics,
        webCalls: handlers.calls,
        previewAvailable: () =>
          !!options.voice?.realtime && handlers.available(),
        defaultVoice: () => handlers.available(),
        voices: options.voice?.voices ?? [],
        defaultVoiceId: options.voice?.voiceId ?? null,
        ...(options.archive ? { archive: options.archive } : {}),
      });
      active = handlers.calls;
      active?.setLane(lane);
      const deviceTokenFile = config.deviceVoiceTokenFile;
      const readDeviceToken = deviceTokenFile
        ? () => Bun.file(deviceTokenFile).text()
        : null;
      let server: Bun.Server<unknown> | null = null;
      return {
        get port() {
          return server?.port ?? null;
        },
        emitArtifact(threadId, payload) {
          channel.streams.artifact(normalizeThreadKey(threadId), payload);
        },
        async start() {
          await core.threads.add(channel);
          server = Bun.serve({
            port: config.port,
            idleTimeout: IDLE_TIMEOUT_S,
            maxRequestBodySize: BODY_MAX,
            fetch: (request, served) => {
              const path = new URL(request.url).pathname;
              if (path === REX_PATH || REX_TARGET_PATH.test(path))
                return api.rex(request, served);
              if (path === DEVICE_TALK_PATH) {
                return deviceCall(request, served, handlers, readDeviceToken);
              }
              if (path !== TALK_PATH) return api.fetch(request, served);
              if (!handlers.available()) {
                return Response.json(
                  { error: 'Voice calls are off.' },
                  { status: 503 },
                );
              }
              return api.call(
                request,
                served,
                (person, thread, voice, history, mode) =>
                  handlers.upgrade(
                    request,
                    served,
                    person,
                    thread,
                    voice,
                    history,
                    mode,
                  ),
              );
            },
            websocket: consoleSockets(handlers.websocket),
          });
          log.info('the web channel is listening', {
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
