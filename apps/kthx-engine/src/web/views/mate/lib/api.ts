import type { SpriteRecipe } from '@repo/agent-sprites/recipe';
import { command } from '../../../client.ts';
import { isCrewHost } from '../../../crew.ts';
import { consolePath } from '../../../impersonation.ts';
import { reportSessionExpired } from '../../../session-events.ts';
import type { DeliveryView, OutstandingDeliveries } from '../delivery.tsx';
import type { AnalyticsReport } from './analytics.ts';
import type { AudioListing } from './audio.ts';
import { asMessage, asSubagent } from './events.ts';
import type {
  AdminOverview,
  AgentCatalogue,
  AgentDefinition,
  AgentPlaygroundMessage,
  AgentPlaygroundResult,
  AgentRemoval,
  AgentVersions,
  Artifact,
  ArtifactVisibility,
  Attachment,
  AutomationCatalogue,
  AutomationInput,
  CodexSnapshot,
  DiscordVoice,
  DiscoveredRepository,
  EditableAdminSettings,
  GuardrailsChange,
  GuardrailsState,
  Me,
  Message,
  PersonalGithubSettings,
  PersonSummary,
  PromptSection,
  RexHost,
  SandboxState,
  ScheduledAutomation,
  SiteFileItem,
  SiteGrant,
  SiteGrantRole,
  SiteUploadItem,
  SpaceId,
  SubagentDetail,
  SubagentSummary,
  TeamCatalogue,
  TeamDefinition,
  TeamMemory,
  TeamRecord,
  TeamVersion,
  Thread,
  ThreadMember,
  ThreadMemberRole,
  ThreadSnapshot,
  ThreadVisibility,
  UploadImage,
} from './types.ts';

export type ChatIdentity = { name: string; soul: string; revision: string };

export const PAGE_SIZE = 50;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function call<T>(
  path: string,
  init?: {
    method?: string;
    body?: unknown;
    cache?: 'no-store';
    mp3?: File;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<T> {
  const signal = init?.timeoutMs
    ? AbortSignal.timeout(init.timeoutMs)
    : init?.signal;
  const sending =
    init?.method === 'POST' &&
    init.timeoutMs &&
    path.startsWith('/api/mate/threads');
  const unconfirmed =
    'No confirmation received. Check the conversation before sending again.';
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(consolePath(path), {
      cache: init?.cache,
      signal,
      method: init?.method ?? 'GET',
      headers: init?.mp3
        ? { accept: 'application/json', 'content-type': 'audio/mpeg' }
        : init?.body === undefined
          ? { accept: 'application/json' }
          : { accept: 'application/json', 'content-type': 'application/json' },
      body:
        init?.mp3 ??
        (init?.body === undefined ? undefined : JSON.stringify(init.body)),
      credentials: 'same-origin',
    });
    body = await response.json().catch((error) => {
      if ((response.ok && response.status !== 204) || signal?.aborted)
        throw error;
      return null;
    });
  } catch {
    throw new ApiError(
      0,
      sending ? unconfirmed : 'mate cannot be reached right now.',
    );
  }
  if (!response.ok) {
    if (response.status === 401 && isCrewHost()) reportSessionExpired();
    if (sending && response.status >= 502)
      throw new ApiError(response.status, unconfirmed);
    const error =
      typeof body === 'object' && body !== null && 'error' in body
        ? String(body.error)
        : `mate answered ${response.status}.`;
    throw new ApiError(response.status, error);
  }
  return body as T;
}

const messages = (list: unknown): Message[] =>
  Array.isArray(list)
    ? list.map(asMessage).filter((m): m is Message => m !== null)
    : [];

export type Connector = {
  generatedSlug?: boolean;
  disconnected?: boolean;
  host?: string;
  localTools?: string[];
  prefix?: string;
  grantHint?: string;
  access?: 'read-only' | 'owner';
  label?: string;
  name: string;
  online: boolean;
  tools: string[];
  connected?: boolean;
  signInHost?: string;
  enabled?: string[];
  flowHelpers?: string[];
  reviewAgentTools?: boolean;
  scopedTools?: string[];
  descriptions?: Record<string, string>;
};
export type RepoSourceInput = {
  repo: string;
  base: string;
  revision: string;
  agents: boolean;
  skills: string[];
};
export type RepoSourceSnapshot = {
  version: string | null;
  pins: (RepoSourceInput & { repositoryId: number })[];
};
const audioPath = (thread: string) =>
  `/api/mate/threads/${encodeURIComponent(thread)}/audio`;
const takePath = (thread: string, id: string) =>
  `${audioPath(thread)}/${encodeURIComponent(id)}`;
const teamsPath = '/api/mate/admin/teams';
const teamPath = (id: string) => `${teamsPath}/${encodeURIComponent(id)}`;
const repoSourcePath = '/api/mate/admin/connectors/github/repository-sources';
const personalGithubPath = '/api/mate/admin/github/personal';
export const personalGithubPresets = ['read', 'triage', 'contribute'] as const;
export const api = {
  outstandingDeliveries: (signal: AbortSignal, after?: number) =>
    call<OutstandingDeliveries>('/api/mate/admin/delivery/outstanding', {
      method: 'POST',
      signal,
      body: { after },
    }),
  delivery: (
    repository: string,
    issue: number,
    signal: AbortSignal,
    before?: number,
  ) =>
    call<DeliveryView>('/api/mate/admin/delivery/lookup', {
      method: 'POST',
      signal,
      body: { repository, issue, before },
    }),
  suggestMemory: (text: string) =>
    call<{ pending: true }>('/api/mate/memories', {
      method: 'POST',
      body: { action: 'suggest', text },
    }),
  chatIdentity: (template: boolean, value?: ChatIdentity) =>
    call<ChatIdentity>(
      template
        ? '/api/mate/admin/new-user-template'
        : '/api/mate/chat-identity',
      value ? { method: 'PUT', body: value } : undefined,
    ),
  repoSources: () => call<RepoSourceSnapshot>(repoSourcePath),
  saveRepoSources: (version: string | null, pins: RepoSourceInput[]) =>
    call<RepoSourceSnapshot>(repoSourcePath, {
      method: 'PUT',
      body: { version, pins },
    }),
  connectors: () =>
    call<{
      servers: Connector[];
      canGrantPrivateMcp?: boolean;
      canManageRepoSources?: boolean;
      endpoints?: { title: string; access: string; url: string }[];
    }>('/api/mate/admin/connectors'),
  startElevenLabs: () =>
    call<{ url: string }>('/api/mate/admin/connectors/elevenlabs/login', {
      method: 'POST',
    }),
  disconnectElevenLabs: () =>
    call<{ revoked: boolean }>('/api/mate/admin/connectors/elevenlabs/login', {
      method: 'DELETE',
    }),
  enableElevenLabs: (tools: string[]) =>
    call('/api/mate/admin/connectors/elevenlabs/tools', {
      method: 'PUT',
      body: { tools, approvedForAgents: true },
    }),
  me: (signal?: AbortSignal) => call<Me>('/api/mate/me', { signal }),
  setDefaultSprite: (sprite: SpriteRecipe | null) =>
    call<{ defaultSprite: SpriteRecipe | null }>('/api/mate/me/sprite', {
      method: 'PUT',
      body: { sprite },
    }),
  setDefaultModel: (model: string | null) =>
    call<{ defaultModel: string | null }>('/api/mate/me/model', {
      method: 'PUT',
      body: { model },
    }),
  discordVoice: async (): Promise<DiscordVoice> => {
    const body = await call<Partial<DiscordVoice>>('/api/mate/discord/voice');
    return {
      inCall: body.inCall === true,
      voice: typeof body.voice === 'string' ? body.voice : null,
    };
  },
  people: async (): Promise<PersonSummary[]> =>
    (await call<{ people?: PersonSummary[] }>('/api/mate/people')).people ?? [],
  sitePrincipals: () =>
    call<{ items: { value: string; label: string; meta: string }[] }>(
      '/api/mate/admin/site-principals',
    ),
  agents: () => call<AgentCatalogue>('/api/mate/admin/agents'),
  teams: () => call<TeamCatalogue>(teamsPath),
  previewTeam: (definition: TeamDefinition) =>
    call<{ warnings: string[] } | { error: string }>(
      `${teamPath(definition.id)}/preview`,
      {
        method: 'POST',
        body: { definition },
      },
    ),
  saveTeam: (
    definition: TeamDefinition,
    expectedRevision: number,
    kind: TeamVersion['kind'],
  ) =>
    call<{ team: TeamRecord }>(teamPath(definition.id), {
      method: 'PUT',
      body: { definition, expectedRevision, kind },
    }),
  teamMemory: (teamId: string) =>
    call<TeamMemory>(`${teamPath(teamId)}/memory`),
  reviewTeamMemory: (
    teamId: string,
    id: string,
    decision: 'approve' | 'reject',
    expectedRevision: number,
  ) =>
    call<TeamMemory>(`${teamPath(teamId)}/memory`, {
      method: 'POST',
      body: { id, decision, expectedRevision },
    }),
  personalGithub: (signal?: AbortSignal) =>
    call<PersonalGithubSettings>(personalGithubPath, { signal }),
  savePersonalGithub: ({
    revision,
    repos,
    checkoutActionsWrite,
  }: PersonalGithubSettings) => {
    const grants = repos.map(({ repo, preset }) => {
      const allowed = personalGithubPresets.find((p) => p === preset);
      if (!allowed) throw new Error(`Choose a supported preset for ${repo}.`);
      return { repo, preset: allowed };
    });
    return call<PersonalGithubSettings>(personalGithubPath, {
      method: 'PUT',
      body: { expectedRevision: revision, repos: grants, checkoutActionsWrite },
    });
  },
  githubRepositories: (refresh = false) =>
    call<{
      repositories: DiscoveredRepository[];
      fallback?: boolean;
      ceiling: string[];
      configured: boolean;
    }>(
      refresh
        ? '/api/mate/admin/github/repositories?refresh=1'
        : '/api/mate/admin/github/repositories',
    ),
  previewAgent: (
    id: string,
    definition: AgentDefinition,
    channel: string,
    mockRequester?: string | null,
  ) =>
    call<PromptSection[]>(
      `/api/mate/admin/agents/${encodeURIComponent(id)}/preview`,
      { method: 'POST', body: { definition, channel, mockRequester } },
    ),
  agentPlayground: (
    id: string,
    definition: AgentDefinition,
    model: string,
    messages: AgentPlaygroundMessage[],
    signal: AbortSignal,
  ) =>
    call<AgentPlaygroundResult>(
      `/api/mate/admin/agents/${encodeURIComponent(id)}/playground`,
      { method: 'POST', body: { definition, model, messages }, signal },
    ),
  agentVersions: (id: string) =>
    call<AgentVersions & { live: AgentDefinition }>(
      `/api/mate/admin/agents/${encodeURIComponent(id)}/versions`,
    ),
  recordVersion: (
    id: string,
    action: 'create' | 'draft' | 'publish',
    definition: AgentDefinition,
    expected?: number,
    label?: string,
    linksRevision?: string,
  ) =>
    call<AgentCatalogue>(
      `/api/mate/admin/agents/${encodeURIComponent(id)}/versions`,
      {
        method: 'POST',
        body: { action, definition, expected, label, linksRevision },
      },
    ),
  saveAgent: (id: string, body: AgentDefinition) =>
    call<AgentCatalogue>(`/api/mate/admin/agents/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body,
    }),
  agentRemoval: (id: string) =>
    call<AgentRemoval>(`/api/mate/admin/agents/${encodeURIComponent(id)}`),
  reassignAgentSite: (id: string, site: string, recipient: string) =>
    call<AgentRemoval>(`/api/mate/admin/agents/${encodeURIComponent(id)}`, {
      method: 'POST',
      body: { site, recipient },
    }),
  deleteAgent: (id: string) =>
    call<AgentCatalogue>(`/api/mate/admin/agents/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  analytics: (days: number) =>
    call<AnalyticsReport>(`/api/mate/admin/analytics?days=${days}`),
  guardrails: () =>
    call<GuardrailsState>('/api/mate/admin/settings/guardrails'),
  changeGuardrails: (body: GuardrailsChange) =>
    call<GuardrailsState>('/api/mate/admin/settings/guardrails', {
      method: 'PATCH',
      body,
    }),
  capacity: () =>
    call<{
      turns: {
        lane: string;
        running: number;
        used: number;
        cap: number | null;
        queued: number;
      }[];
      workers: {
        pool: string;
        used: number;
        cap: number | null;
        queued: number;
      }[];
    }>('/api/mate/admin/capacity', { timeoutMs: 8000 }),
  adminOverview: () => call<AdminOverview>('/api/mate/admin/overview'),
  startCodexLogin: async (): Promise<CodexSnapshot> =>
    (
      await call<{ codex: CodexSnapshot }>(
        '/api/mate/admin/providers/openai-codex/login',
        { method: 'POST' },
      )
    ).codex,
  cancelCodexLogin: async (): Promise<CodexSnapshot> =>
    (
      await call<{ codex: CodexSnapshot }>(
        '/api/mate/admin/providers/openai-codex/login',
        { method: 'DELETE' },
      )
    ).codex,
  logoutCodex: async (): Promise<CodexSnapshot> =>
    (
      await call<{ codex: CodexSnapshot }>(
        '/api/mate/admin/providers/openai-codex/logout',
        { method: 'POST' },
      )
    ).codex,
  testCodex: async (): Promise<CodexSnapshot> =>
    (
      await call<{ codex: CodexSnapshot }>(
        '/api/mate/admin/providers/openai-codex/test',
        { method: 'POST' },
      )
    ).codex,
  pauseRouting: async (minutes: number): Promise<CodexSnapshot> =>
    (
      await call<{ codex: CodexSnapshot }>('/api/mate/admin/routing/pause', {
        method: 'POST',
        body: { minutes },
      })
    ).codex,
  resumeRouting: async (): Promise<CodexSnapshot> =>
    (
      await call<{ codex: CodexSnapshot }>('/api/mate/admin/routing/resume', {
        method: 'POST',
      })
    ).codex,
  saveRexHosts: (rows: RexHost[]) =>
    call<{ ok: boolean }>('/api/mate/admin/rex-hosts', {
      method: 'PATCH',
      body: rows,
    }),
  testRexHost: (host: string) =>
    call<{ online: boolean }>('/api/mate/admin/rex-hosts/test', {
      method: 'POST',
      body: { host },
    }),
  updateAdminSettings: (patch: EditableAdminSettings) =>
    call<AdminOverview>('/api/mate/admin/settings', {
      method: 'PATCH',
      body: patch,
    }),
  automations: () => call<AutomationCatalogue>('/api/mate/admin/automations'),
  saveAutomation: (input: AutomationInput, id?: string) =>
    call<ScheduledAutomation>(
      id
        ? `/api/mate/admin/automations/${encodeURIComponent(id)}`
        : '/api/mate/admin/automations',
      {
        method: id ? 'PUT' : 'POST',
        body: input,
      },
    ),
  runAutomation: (id: string) =>
    call<{ started: boolean; threadId: string }>(
      `/api/mate/admin/automations/${encodeURIComponent(id)}/run`,
      { method: 'POST' },
    ),
  threads: async (scope?: 'web' | 'external'): Promise<Thread[]> => {
    const threads =
      (
        await call<{ threads?: Thread[] }>(
          scope ? `/api/mate/threads?scope=${scope}` : '/api/mate/threads',
          { timeoutMs: 20_000 },
        )
      ).threads ?? [];
    const urls = [
      ...new Set(threads.flatMap((t) => Object.keys(t.pullObserved ?? {}))),
    ].slice(0, 200);
    if (!urls.length) return threads;
    try {
      const result = await command('listPullStates', { urls });
      if (!result.ok) return threads;
      const rows = result.value;
      const byUrl = new Map(rows.map((row) => [row.url, row]));
      return threads.map((thread) => {
        const states = { ...thread.pullStates };
        for (const [url, time] of Object.entries(thread.pullObserved ?? {})) {
          const row = byUrl.get(url);
          if (row && Date.parse(row.updatedAt) > time) states[url] = row.state;
        }
        return { ...thread, pullStates: states };
      });
    } catch {
      return threads;
    }
  },

  createThread: async (body: {
    text: string;
    profile?: string;
    model?: string;
    effort?: string;
    visibility?: ThreadVisibility;
    spaceId?: SpaceId | null;
    attachments?: Attachment[];
    images?: UploadImage[];
    image?: UploadImage;
  }): Promise<Thread> =>
    (
      await call<{ thread: Thread }>('/api/mate/threads', {
        timeoutMs: body.image || body.images?.length ? 90_000 : 30_000,
        method: 'POST',
        body,
      })
    ).thread,

  setThreadFavourite: (thread: string, favourite: boolean) =>
    call<{ favourite: boolean }>(
      `/api/mate/threads/${encodeURIComponent(thread)}/favourite`,
      { method: 'PUT', body: { favourite } },
    ),

  patchThread: async (
    thread: string,
    patch:
      | { title: string }
      | {
          visibility?: ThreadVisibility;
          spaceId?: SpaceId | null;
          archived?: boolean;
        },
  ): Promise<Thread> =>
    (
      await call<{ thread: Thread }>(
        `/api/mate/threads/${encodeURIComponent(thread)}`,
        { method: 'PATCH', body: patch },
      )
    ).thread,

  members: (thread: string) =>
    call<{
      owner: { id: string; name: string; profile: string } | null;
      members: ThreadMember[];
      role: ThreadMemberRole;
      canDrive: boolean;
    }>(`/api/mate/threads/${encodeURIComponent(thread)}/members`),

  addMember: (
    thread: string,
    personId: string,
    role: 'editor' | 'viewer' = 'editor',
  ) =>
    call<{ member: ThreadMember }>(
      `/api/mate/threads/${encodeURIComponent(thread)}/members`,
      { method: 'POST', body: { personId, role } },
    ),

  removeMember: (thread: string, personId: string) =>
    call<{ deleted: boolean }>(
      `/api/mate/threads/${encodeURIComponent(thread)}/members/${encodeURIComponent(personId)}`,
      { method: 'DELETE' },
    ),

  forkThread: async (thread: string, profile?: string): Promise<Thread> =>
    (
      await call<{ thread: Thread }>(
        `/api/mate/threads/${encodeURIComponent(thread)}/fork`,
        { method: 'POST', body: profile ? { profile } : {} },
      )
    ).thread,

  setTyping: (thread: string, typing: boolean) =>
    call<{ ok: boolean }>(
      `/api/mate/threads/${encodeURIComponent(thread)}/typing`,
      { method: 'POST', body: { typing } },
    ),

  messages: async (
    thread: string,
    before?: string,
    limit = PAGE_SIZE,
  ): Promise<{ messages: Message[]; hasEarlier: boolean }> => {
    const query = new URLSearchParams({ limit: String(limit) });
    if (before) query.set('before', before);
    const path = `/api/mate/threads/${encodeURIComponent(thread)}/messages?${query}`;
    const page = await call<{ messages?: unknown; hasEarlier?: boolean }>(
      path,
      { timeoutMs: 20_000 },
    );
    return {
      messages: messages(page.messages),
      hasEarlier: page.hasEarlier === true,
    };
  },

  send: async (
    thread: string,
    body: {
      text: string;
      attachments?: Attachment[];
      images?: UploadImage[];
      image?: UploadImage;
      model?: string;
      effort?: string;
    },
  ): Promise<Message | null> =>
    asMessage(
      (
        await call<{ message?: unknown }>(
          `/api/mate/threads/${encodeURIComponent(thread)}/messages`,
          {
            method: 'POST',
            body,
            timeoutMs: body.image || body.images?.length ? 90_000 : 30_000,
          },
        )
      ).message,
    ),

  stop: (thread: string) =>
    call<{ stopped?: boolean; stopping?: boolean }>(
      `/api/mate/threads/${encodeURIComponent(thread)}/stop`,
      {
        method: 'POST',
        timeoutMs: 10_000,
      },
    ),

  eventsUrl: (thread: string) =>
    consolePath(`/api/mate/threads/${encodeURIComponent(thread)}/events`),

  audio: async (thread: string, signal: AbortSignal) => {
    const listing = await call<AudioListing>(audioPath(thread), { signal });
    if (!Array.isArray(listing?.takes) || !Array.isArray(listing?.library))
      throw new Error('Invalid audio listing.');
    return listing;
  },

  audioUrl: (thread: string, id: string) => consolePath(takePath(thread, id)),

  uploadAudio: async (thread: string, file: File) => {
    if (!/\.mp3$/i.test(file.name) || !file.size || file.size > 4 * 1024 * 1024)
      throw new Error('Choose a non-empty MP3 up to 4 MiB.');
    return call<{ ok: true }>(
      `${audioPath(thread)}?name=${encodeURIComponent(file.name)}`,
      {
        method: 'POST',
        mp3: file,
        signal: AbortSignal.timeout(90_000),
      },
    );
  },

  saveAudio: (thread: string, id: string, saved: boolean) =>
    call<{ ok: true }>(takePath(thread, id), {
      method: 'PUT',
      body: { saved },
      signal: AbortSignal.timeout(30_000),
    }),

  deleteAudio: (thread: string, id: string) =>
    call<{ ok: true }>(takePath(thread, id), {
      method: 'DELETE',
      signal: AbortSignal.timeout(30_000),
    }),

  approveAudio: (thread: string, id: string, target?: 'household' | 'rack') =>
    call<{ ok: true }>(`${audioPath(thread)}/approve`, {
      method: 'POST',
      body: { id, target },
      signal: AbortSignal.timeout(90_000),
    }),

  artifacts: async (thread: string): Promise<Artifact[]> =>
    (
      await call<{ artifacts?: Artifact[] }>(
        `/api/mate/threads/${encodeURIComponent(thread)}/artifacts`,
      )
    ).artifacts ?? [],

  subagents: async (thread: string): Promise<SubagentSummary[]> => {
    const { subagents } = await call<{ subagents?: unknown[] }>(
      `/api/mate/threads/${encodeURIComponent(thread)}/subagents`,
      { timeoutMs: 20_000 },
    );
    return (subagents ?? [])
      .map(asSubagent)
      .filter((worker) => worker !== null);
  },

  subagentDetail: async (
    thread: string,
    subagentId: string,
  ): Promise<SubagentDetail> => {
    const detail = await call<SubagentDetail>(
      `/api/mate/threads/${encodeURIComponent(thread)}/subagents/${encodeURIComponent(subagentId)}`,
    );
    const subagent = asSubagent(detail.subagent);
    if (!subagent || subagent.id !== subagentId)
      throw new Error('Invalid worker detail.');
    return { ...detail, subagent };
  },

  setSubagentToolGate: (
    thread: string,
    subagentId: string,
    {
      createdAt,
      run,
      revision,
      held,
    }: { createdAt: string; run: number; revision: number; held: boolean },
  ) =>
    call<{ updated: true }>(
      `/api/mate/threads/${encodeURIComponent(thread)}/subagents/${encodeURIComponent(subagentId)}/tool-gate`,
      { method: 'POST', body: { createdAt, run, revision, held } },
    ),

  stopSubagent: (thread: string, subagentId: string) =>
    call<{ stopped?: boolean; stopping?: boolean }>(
      `/api/mate/threads/${encodeURIComponent(thread)}/subagents/${encodeURIComponent(subagentId)}/stop`,
      { method: 'POST', timeoutMs: 10_000 },
    ),

  messageSubagent: (
    thread: string,
    subagentId: string,
    body: { text: string } & (
      | { steer?: false; retryRun?: never }
      | {
          steer: true;
          steerRun?: number;
          steerCreatedAt?: string;
          retryRun?: never;
        }
      | { retryRun: number; retryCreatedAt: string; steer?: never }
    ),
  ) =>
    call<{ sent: boolean }>(
      `/api/mate/threads/${encodeURIComponent(thread)}/subagents/${encodeURIComponent(subagentId)}/message`,
      { method: 'POST', body, timeoutMs: 30_000 },
    ),

  pinnedArtifacts: async (): Promise<Artifact[]> =>
    (await call<{ artifacts?: Artifact[] }>('/api/mate/artifacts/pinned'))
      .artifacts ?? [],

  patchArtifact: async (
    thread: string,
    site: string,
    patch: {
      title?: string | null;
      visibility?: ArtifactVisibility;
      pinnedToOps?: boolean;
      pinnedTitle?: string | null;
    },
  ): Promise<Artifact> =>
    (
      await call<{ artifact: Artifact }>(
        `/api/mate/threads/${encodeURIComponent(thread)}/artifacts/${encodeURIComponent(site)}`,
        { method: 'PATCH', body: patch },
      )
    ).artifact,

  deleteArtifact: (thread: string, site: string) =>
    call<{ deleted: boolean; site: string }>(
      `/api/mate/threads/${encodeURIComponent(thread)}/artifacts/${encodeURIComponent(site)}`,
      { method: 'DELETE' },
    ),

  snapshots: async (thread: string): Promise<ThreadSnapshot[]> =>
    (
      await call<{ snapshots?: ThreadSnapshot[] }>(
        `/api/mate/threads/${encodeURIComponent(thread)}/snapshots`,
      )
    ).snapshots ?? [],

  createSnapshot: async (
    thread: string,
    label?: string | null,
  ): Promise<ThreadSnapshot> =>
    (
      await call<{ snapshot: ThreadSnapshot }>(
        `/api/mate/threads/${encodeURIComponent(thread)}/snapshots`,
        {
          method: 'POST',
          body: label?.trim() ? { label: label.trim() } : {},
        },
      )
    ).snapshot,

  restoreSnapshot: (thread: string, snapshotId: string) =>
    call<{ snapshot: ThreadSnapshot; thread: Thread }>(
      `/api/mate/threads/${encodeURIComponent(thread)}/snapshots/${encodeURIComponent(snapshotId)}/restore`,
      { method: 'POST' },
    ),

  deleteSnapshot: (thread: string, snapshotId: string) =>
    call<{ ok: boolean }>(
      `/api/mate/threads/${encodeURIComponent(thread)}/snapshots/${encodeURIComponent(snapshotId)}`,
      { method: 'DELETE' },
    ),

  suspendSandbox: (thread: string) =>
    call<{ sandboxState: SandboxState }>(
      `/api/mate/threads/${encodeURIComponent(thread)}/sandbox/suspend`,
      { method: 'POST' },
    ),

  siteFiles: (site: string) =>
    call<{
      name: string;
      visibility: ArtifactVisibility;
      generation: string;
      canWrite: boolean;
      files: SiteFileItem[];
    }>(`/api/kthx-sites/${encodeURIComponent(site)}/files`),

  uploadSiteFile: (
    site: string,
    file: Pick<SiteFileItem, 'path' | 'content' | 'encoding'>,
  ) =>
    call(`/api/kthx-sites/${encodeURIComponent(site)}/files`, {
      method: 'PUT',
      body: { files: [file] },
    }),

  siteDbQuery: (
    site: string,
    query: {
      collection?: string;
      where?: unknown;
      orderBy?: string;
      limit?: number;
      offset?: number;
      count?: boolean;
    },
  ) =>
    call<unknown>(`/api/kthx-sites/${encodeURIComponent(site)}/db/query`, {
      method: 'POST',
      body: query,
    }),

  siteUploads: (site: string) =>
    call<{ items: SiteUploadItem[] }>(
      `/api/kthx-sites/${encodeURIComponent(site)}/uploads`,
    ),

  siteHandoff: (site: string, body: { next?: string; restricted?: boolean }) =>
    call<{ url: string }>(
      `/api/kthx-sites/${encodeURIComponent(site)}/handoff`,
      { method: 'POST', body },
    ),

  setSiteViewer: (site: string, subject: string, invited: boolean) =>
    call<{ subject: string; invited: boolean }>(
      `/api/kthx-sites/${encodeURIComponent(site)}/viewers`,
      { method: 'PUT', body: { subject, invited } },
    ),
  siteGrants: (site: string) =>
    call<{
      site: string;
      owner: string;
      visibility: ArtifactVisibility;
      viewers?: string[];
      items: SiteGrant[];
    }>(`/api/kthx-sites/${encodeURIComponent(site)}/grants`),

  transferInventory: () =>
    call<{ signedInAs: string; items: { name: string; owner: string }[] }>(
      '/api/kthx-sites?scope=all',
    ),
  transferSiteOwner: (site: string, owner: string, expectedOwner?: string) =>
    call<{ owner: string }>(`/api/kthx-sites/${encodeURIComponent(site)}`, {
      method: 'PATCH',
      body: { owner, expectedOwner },
    }),
  putSiteGrant: (
    site: string,
    body: { subject: string; role: SiteGrantRole },
  ) =>
    call<{ grant: SiteGrant }>(
      `/api/kthx-sites/${encodeURIComponent(site)}/grants`,
      { method: 'PUT', body },
    ),

  deleteSiteGrant: (site: string, subject: string) =>
    call<{ deleted: boolean }>(
      `/api/kthx-sites/${encodeURIComponent(site)}/grants/${encodeURIComponent(subject)}`,
      { method: 'DELETE' },
    ),

  allGrants: (subject?: string) =>
    call<{ grants: SiteGrant[] }>(
      subject
        ? `/api/kthx-grants?subject=${encodeURIComponent(subject)}`
        : '/api/kthx-grants',
    ),
};
