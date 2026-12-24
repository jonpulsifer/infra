import { fileURLToPath } from 'node:url';
import type { Provider } from '@earendil-works/pi-ai';
import { AgentRegistry } from './agents.ts';
import { CrewAnalytics } from './analytics.ts';
import { apertureProvider } from './aperture.ts';
import { postgresBudget } from './aperture-budget.ts';
import { PostgresAutomationConsole } from './automation-console.ts';
import { Automations, PostgresAutomationStore } from './automations.ts';
import {
  PiBrain,
  type PiBrainDeps,
  postgresSessions,
  type SessionSource,
} from './brain.ts';
import type { BrainProfile, McpBridge, ModelSetup } from './brain-inputs.ts';
import type { ThreadRef } from './channel.ts';
import { type ChannelListener, threadKey } from './channel.ts';
import { ChatgptAccount, ChatgptKeeper } from './chatgpt.ts';
import type { Clock, Handle } from './clock.ts';
import type { Config, GithubAppConfig } from './config.ts';
import { ConfigError } from './config.ts';
import { PostgresCredentialStore } from './credential-store.ts';
import { crewToolNames } from './crew-mcp.ts';
import { CrewSessions } from './crew-sessions.ts';
import { DeliveryRecords } from './delivery-store.ts';
import { discordCallRef } from './discord-call.ts';
import { GithubApp } from './github-app.ts';
import type { Routes } from './http.ts';
import { PersonalInstructions, PostgresInstructions } from './instructions.ts';
import { Kube, type KubeConfig, tokenRequestCredentials } from './kube.ts';
import { type KubeExecutorDeps, WORKSPACE } from './lease.ts';
import { createFileLeetifyClient } from './leetify.ts';
import { resolvePrincipalLimits } from './limits.ts';
import { type Log, plain } from './log.ts';
import { combineMcp, createMcpBridge } from './mcp.ts';
import { elevenLabs, McpOAuth, postgresGrant } from './mcp-oauth.ts';
import type { Instruments } from './metrics.ts';
import {
  CHATGPT_PROVIDER,
  chatgptModel,
  createModelSetup,
  defaultProviders,
  profileModel,
  refreshAperture,
  webModelCatalog,
} from './model.ts';
import { grantKey, legacyGrants, personalChatFor, WEB_ME } from './people.ts';
import {
  checkoutName,
  personalGithubEligible,
  personalGithubView,
  seedPersonalGithub,
} from './personal-github.ts';
import { createPlayground } from './playground.ts';
import {
  brainProfiles,
  loadMemorySeed,
  loadPromptSource,
  previewSections,
} from './profile.ts';
import { lists, type Profile, validateProfiles } from './profiles.ts';
import { DEFAULT_GUARDRAILS } from './prompt-defaults.ts';
import { Radio } from './radio.ts';
import { PostgresRecallSource } from './recall.ts';
import {
  PostgresRepoSourceStore,
  RepoSources,
  repositoryContextForProfile,
} from './repo-source.ts';
import { githubRepoSourceReader } from './repo-source-github.ts';
import { fileImage } from './sandbox-image.ts';
import {
  type PoolExecutor,
  PooledExecutor,
  PoolMetricsAggregator,
  scopedPoolMetrics,
} from './sandbox-pools.ts';
import { DEFAULT_SHAPE, runtimesFor, usableShape } from './sandbox-shape.ts';
import {
  type ExecutorLayout,
  KubeExecutor,
  SPARE_SWEEP_MS,
} from './sandboxes.ts';
import { PostgresScopedMemory, readMemoryPreview } from './scoped-memory.ts';
import { SessionStreams } from './session-stream.ts';
import {
  MemorySettingsStore,
  PostgresSettingsStore,
  RuntimeSettings,
} from './settings.ts';
import {
  type ArtifactEventPayload,
  type ArtifactStore,
  createHttpKthxSitesClient,
  MemoryArtifactStore,
  PostgresArtifactStore,
} from './site-tools.ts';
import type { SlackApi } from './slack.ts';
import {
  MemorySnapshotStore,
  PostgresSnapshotStore,
  S3SnapshotObjectStore,
  type SnapshotStore,
} from './snapshot-store.ts';
import type { VoiceLane } from './speech-engine.ts';
import { opensshKey } from './ssh-key.ts';
import {
  type Database,
  MemoryMemberStore,
  MemoryThreadStore,
  MemoryTurnTraceStore,
  PostgresMemberStore,
  PostgresThreadStore,
  PostgresTurnTraceStore,
} from './store.ts';
import { opencodeRetired as isOpencodeRetired } from './stored-model.ts';
import { SubstrateApi } from './substrate-api.ts';
import { SubstrateExecutor } from './substrate-sandboxes.ts';
import { readerTalosconfig } from './talosconfig.ts';
import { ChatTargets } from './team-chat.ts';
import { TeamRegistry } from './teams.ts';
import type { ThreadStore, TurnTraceStore } from './thread-store.ts';
import { ThreadTopics, titleRouting, topicModel } from './thread-topic.ts';
import { DRAIN_MS, Threads, type ThreadsDeps } from './threads.ts';
import { PostgresTurnMeterStore, TurnMeter } from './turn-meter.ts';
import type { VoiceWorkDeps } from './voice.ts';
import { DEFAULT_VOICE_PERSONA, modelVoiceLane } from './voice-lane.ts';
import { GithubPullRequests, PostgresWakeStore, Wakes } from './wakes.ts';
import { webRef } from './web.ts';
import {
  createAdminControl,
  managesConnectors,
  type SandboxPoolOverview,
} from './web-admin.ts';
import { type WebListener, type WebSide, busy as webBusy } from './web-api.ts';
import { AudioTakes } from './web-audio.ts';
import { MemoryWebStore, PostgresWebStore } from './web-store.ts';
import { scopedWorkflowAgent } from './workflow-dispatch.ts';
import { dependencyTrial } from './workflow-trial.ts';

const DAY_MS = 86_400_000;
export const RETENTION_SWEEP_MS = 3_600_000;
const PREFLIGHT_MS = 15 * 60_000;
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

export interface SlackSide {
  readonly api: SlackApi;
  readonly listener: ChannelListener;
}

export interface CrewChannels {
  readonly discord: ChannelListener;
  readonly slack: (() => Promise<SlackSide>) | null;
  readonly web?: WebSide | null;
}

export interface CrewTuning {
  readonly threads?: Pick<
    ThreadsDeps,
    'editCadenceMs' | 'runGraceMs' | 'progressCadenceMs'
  >;
  readonly brain?: Pick<PiBrainDeps, 'retry' | 'timeouts'>;
  readonly executor?: Pick<
    KubeExecutorDeps,
    'ttlMs' | 'readyTimeoutMs' | 'goneTimeoutMs'
  > & { readonly layout?: ExecutorLayout };
  readonly drainMs?: number;
  readonly githubApiBase?: string;
}

export interface CrewEdges {
  readonly config: Config;
  readonly clock: Clock;
  readonly log: Log;
  readonly metrics: Instruments;
  readonly kube: KubeConfig;
  readonly database: Database;
  readonly channels: CrewChannels;
  readonly providers?: readonly Provider[];
  readonly routes?: Routes;
  readonly speechEngine?: { setLane(lane: VoiceLane | null): void };
  readonly voice?: {
    setLane(lane: VoiceLane | null): void;
    setWork(work: VoiceWorkDeps | null): void;
    setTranscripts?(enabled: boolean): void;
    setTranscriptListener?(listener: ((enabled: boolean) => void) | null): void;
    syncPrompt?(): void;
    status?(): {
      readonly bridgeConnected: boolean;
      readonly inCall: boolean;
      readonly transcripts: boolean;
    };
    currentVoice?(): { readonly id: string; readonly label: string } | null;
  };
  readonly tuning?: CrewTuning;
}

interface Chatgpt {
  account: ChatgptAccount;
  keeper: ChatgptKeeper;
  credentials: PostgresCredentialStore;
}

interface Running {
  threadStore: ThreadStore;
  threads: Threads;
  executor: PoolExecutor | PooledExecutor;
  executorReady: Promise<boolean>;
  brain: PiBrain;
  mcp: McpBridge | null;
  chatgpt: Chatgpt | null;
  githubApp: GithubApp | null;
  slack: SlackSide | null;
  web: WebListener | null;
  automations: Automations | null;
  workflowConsole: PostgresAutomationConsole | null;
  wakes: Wakes;
  settings: RuntimeSettings;
  timers: (() => void)[];
}

function storeState(db: Database): string {
  if (db.sql === null) return 'down';
  return db.up() ? 'up' : 'migrating';
}

function every(clock: Clock, ms: number, fn: () => void): () => void {
  let handle: Handle = clock.after(ms, tick);
  function tick() {
    handle = clock.after(ms, tick);
    fn();
  }
  return () => clock.cancel(handle);
}

export class Crew {
  private starting: Promise<Running> | null = null;
  private stopping: Promise<void> | null = null;
  private readonly startup = new AbortController();

  constructor(private readonly edges: CrewEdges) {}

  async start(): Promise<void> {
    if (this.starting || this.stopping) {
      throw new Error('Crew starts once, before it stops');
    }
    this.starting = this.build();
    const running = await this.starting;
    if (this.stopping) return;
    this.arm(running);
    const { config, log, database } = this.edges;
    log.info('Crew starting', {
      guildId: config.guildId,
      allowedUsers: config.allowedUserIds.size,
      allowedChannels: [...config.allowedChannelIds],
      slack: Boolean(config.slack),
      web: running.web?.port ?? null,
      model: config.brain.model,
      thinking: config.brain.thinking,
      fallback: config.brain.fallbackModel,
      turnCap: running.settings.get().turnCap,
      sandboxCap: running.settings.get().sandboxCap,
      sandboxShape: running.settings.get().sandboxShape,
      store: storeState(database),
      chatgpt: Boolean(running.chatgpt),
      quietMinutes: config.quietMs / 60_000,
      turnMinutes: config.sandbox.turnTimeoutMs / 60_000,
      port: config.port,
    });
    await this.edges.channels.discord.start(running.threads);
  }

  stop(): Promise<void> {
    this.startup.abort();
    this.stopping ??= this.shutdown();
    return this.stopping;
  }

  private async build(): Promise<Running> {
    const { config, clock, log, metrics, database: db, tuning } = this.edges;
    const { brain: brainConfig, sandbox } = config;
    const githubApp = config.githubApp
      ? await this.openGithubApp(config.githubApp)
      : null;
    const deliveries =
      githubApp && db.sql
        ? new DeliveryRecords(db.sql, githubApp, clock)
        : undefined;
    const repoSources =
      githubApp && db.sql
        ? new RepoSources(
            new PostgresRepoSourceStore(db.sql),
            githubRepoSourceReader(githubApp),
          )
        : undefined;
    const kube = new Kube(this.edges.kube);
    const credentials =
      this.chatgptPrimary() && db.sql
        ? new PostgresCredentialStore({ db, log, clock, metrics })
        : null;
    const budget = db.sql ? postgresBudget(db.sql, clock, log) : null;
    const setup = createModelSetup({
      spec: brainConfig.model,
      thinking: brainConfig.thinking,
      fallbackSpec: brainConfig.fallbackModel,
      fallbackThinking: brainConfig.fallbackThinking,
      credentials: credentials ?? undefined,
      providers:
        this.edges.providers ??
        defaultProviders().map((p) =>
          p.id === 'aperture'
            ? apertureProvider(
                fetch,
                budget?.reserve ??
                  (async () => {
                    throw new Error('Budget unavailable');
                  }),
              )
            : p,
        ),
      log,
      clock,
      metrics,
    });
    const discovery = setup.direct.getProvider('aperture')?.refreshModels;
    const refresh = async () => {
      const ok = await refreshAperture(setup, this.startup.signal);
      if (!ok && !this.startup.signal.aborted)
        log.warn('Aperture discovery failed; retaining previous models');
      return ok;
    };
    if (discovery) await refresh();
    const opencodeRetired = isOpencodeRetired(setup);
    const profileRoot = brainConfig.profileRoot ?? REPO_ROOT;
    const settings = new RuntimeSettings(
      db.sql
        ? new PostgresSettingsStore(db.sql, clock)
        : new MemorySettingsStore(),
      {
        voiceTranscripts: config.voiceTranscripts ?? false,
        discordVoiceName: '',
        voicePrompt: DEFAULT_VOICE_PERSONA,
        dreamMemory: await loadMemorySeed(profileRoot, log),
        chatgptPausedUntil: null,
        maxTurnsPerThread: config.maxTurnsPerThread,
        maxTurnsPerDay: config.maxTurnsPerDay,
        principalLimits: {},
        principalModels: {},
        profileLimits: {},
        sandboxShape: DEFAULT_SHAPE,
        turnCap: config.maxConcurrent,
        sandboxCap: config.maxSandboxes,
      },
      log,
      opencodeRetired,
    );
    let previousVoiceModel: string | undefined;
    const syncVoiceModel = () => {
      const override = settings.get().voiceAssistantModel;
      const wanted =
        override && voiceChoices.includes(override)
          ? override
          : config.voice.model;
      if (wanted === previousVoiceModel) return;
      previousVoiceModel = wanted;
      try {
        const voice = profileModel(
          setup,
          'MATE_VOICE_MODEL',
          wanted,
          config.voice.thinking,
          wanted !== config.voice.model,
        );
        const lane = modelVoiceLane({
          models: setup.models,
          model: voice.model,
          thinking: voice.thinking,
          timeoutMs: config.voice.timeoutMs,
          fillerMs: config.voice.fillerMs,
          log,
        });
        this.edges.speechEngine?.setLane(lane);
        this.edges.voice?.setLane(lane);
        this.edges.channels.web?.setLane(lane);
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        log.error('the voice lane is off', { error: plain(error) });
        this.edges.speechEngine?.setLane(null);
        this.edges.voice?.setLane(null);
        this.edges.channels.web?.setLane(null);
      }
    };
    const realtimeVoiceModel = () => settings.get().realtimeVoiceModel;
    const configured = {
      github: githubApp !== null,
      vault: sandbox.vault !== null,
      kube: {
        admin: sandbox.kubeServiceAccount !== null,
        reader: sandbox.kubeReaderServiceAccount !== null,
      },
    };
    const promptSource = await loadPromptSource({
      root: profileRoot,
      guardrails: () => settings.get().agentGuardrails ?? DEFAULT_GUARDRAILS,
      ...(repoSources
        ? {
            trustedRepositoryContext: (
              profile: Profile,
              capabilities: readonly string[],
            ) =>
              repositoryContextForProfile(repoSources, profile, capabilities),
          }
        : {}),
      memory: () => settings.get().dreamMemory,
      githubLogin: () => githubApp?.botLogin ?? null,
      workspace: WORKSPACE,
      checkoutRef: sandbox.checkoutRef,
      configured,
      log,
    });
    const catalog = webModelCatalog(
      setup,
      brainConfig.chatModel,
      config.voice.model,
    );
    const {
      availableWebModels,
      pickerWebModels,
      voiceChoices,
      fallbackChoices,
      capabilities,
    } = catalog;
    const peerEntries: {
      peer: NonNullable<Config['peerSandboxes']>[number];
      ca: string;
    }[] = [];
    for (const peer of config.peerSandboxes ?? []) {
      try {
        peerEntries.push({
          peer,
          ca: await Bun.file(peer.caFile).text(),
        });
      } catch (error) {
        log.error('the peer sandbox CA could not be read', {
          pool: peer.name,
          caFile: peer.caFile,
          error: plain(error),
        });
      }
    }
    const poolOverviews: SandboxPoolOverview[] = [
      {
        name: sandbox.kubeContext,
        primary: true,
        spares: sandbox.spares,
        egressBandwidth: sandbox.egressBandwidth ?? null,
        mirror: sandbox.checkoutMirror,
        runtimes: runtimesFor(sandbox),
      },
      ...peerEntries.map(({ peer }) => ({
        name: peer.name,
        primary: false,
        spares: peer.sandbox.spares,
        egressBandwidth: peer.sandbox.egressBandwidth ?? null,
        mirror: peer.sandbox.checkoutMirror,
        runtimes: runtimesFor(peer.sandbox),
      })),
    ];
    const poolNames = poolOverviews.map((pool) => pool.name);
    const oauth =
      brainConfig.mcp && brainConfig.elevenLabsMcp && db.sql
        ? new McpOAuth(elevenLabs, postgresGrant(db.sql, elevenLabs.name))
        : null;
    const readOnlyPrefixes = () => [
      ...new Set([
        'weather_',
        ...(mcp?.status?.() ?? [])
          .map((server) => `${server.name}_`)
          .filter((prefix) => prefix !== 'kthx_' && prefix !== 'elevenlabs_'),
      ]),
    ];
    const agents = new AgentRegistry(
      [...promptSource.skills.keys()].sort(),
      githubApp ? config.githubApp : null,
      pickerWebModels,
      config.identityDomain,
      config.githubAllowedRepos,
      oauth ? ['elevenlabs_*'] : [],
      {
        available: () => [
          ...crewToolNames,
          ...(mcp?.status?.() ?? []).flatMap((server) =>
            server.online && server.name !== elevenLabs.name
              ? server.tools
              : [],
          ),
          ...(mcp?.ownerTools?.() ?? []).map((tool) => tool.name),
        ],
        get readOnlyPrefixes() {
          return readOnlyPrefixes();
        },
        ownerPrefixes: [],
        privatePrefixes: [
          ...(brainConfig.mcp ? ['kthx_'] : []),
          ...(oauth ? ['elevenlabs_'] : []),
        ],
        sandboxPools: poolNames,
        defaultPersonas: promptSource.defaultPersonas,
      },
    );
    const profiles = new Map<string, BrainProfile>();
    const chat = new ChatTargets();
    const teams = new TeamRegistry(db.sql, agents.profiles, () => syncAgents());
    const syncAgents = () => {
      const current = settings.get();
      if (current.agentRoster) agents.loadRoster(current.agentRoster);
      chat.sync(agents.profiles, teams.published());
      const live = new Set([...chat.profiles.values()].map(grantKey));
      this.edges.channels.web?.people.applyProfileOverrides(
        current.personProfiles,
      );
      const people = this.edges.channels.web?.people;
      const saved = current.personalGithub;
      people?.applyAccess(
        new Map(
          people.list().map((p) => [
            p.id,
            {
              all: resolvePrincipalLimits(p, current).superAdmin,
              ...(saved &&
              p.ownerLogin &&
              saved.owner === p.id &&
              saved.agent === p.profile
                ? { personalGithub: personalGithubView(saved, config) }
                : {}),
              ids:
                current.agentGrants?.[p.id]
                  ?.filter((key) => live.has(key))
                  .sort() ?? [],
            },
          ]),
        ),
      );
      for (const id of profiles.keys()) {
        if (!chat.profiles.has(id)) profiles.delete(id);
      }
      const changed = new Map(
        [...chat.profiles].filter(
          ([id, profile]) => profiles.get(id)?.profile !== profile,
        ),
      );
      if (changed.size === 0) return;
      const prompts = Object.fromEntries(
        [...changed].map(([id, profile]) => [
          id,
          promptSource.forProfile(profile),
        ]),
      );
      for (const [id, profile] of brainProfiles(
        setup,
        prompts,
        sandbox.turnTimeoutMs,
        changed,
        brainConfig.chatModel,
        [agents.defaultAgent()],
      )) {
        profiles.set(id, profile);
      }
    };
    syncAgents();
    settings.onChange(syncAgents);
    const configuredFallback = setup.router?.status().fallback;
    const syncFallback = () => {
      if (!configuredFallback) return;
      const { fallbackModel } = settings.get();
      setup.router?.setFallback(
        fallbackModel && fallbackChoices.includes(fallbackModel)
          ? profileModel(
              setup,
              'fallbackModel',
              fallbackModel,
              brainConfig.fallbackThinking ?? brainConfig.thinking,
              true,
            )
          : configuredFallback,
      );
    };
    if (configuredFallback) settings.onChange(syncFallback);
    syncVoiceModel();
    settings.onChange(syncVoiceModel);
    const threadStore = db.sql
      ? new PostgresThreadStore(db.sql)
      : new MemoryThreadStore();
    let turnsReady = false;
    const settingsReady = db.ready.then(async () => {
      const load = () =>
        settings.load(true, (roster) => {
          agents.loadRoster(roster, (compiled) =>
            validateProfiles(
              compiled,
              sandbox,
              roster.defaultAgent,
              readOnlyPrefixes(),
            ),
          );
        });
      if (this.startup.signal.aborted) return settings.get();
      let loaded = await load();
      while (!loaded.agentRoster && !this.stopping) {
        await clock.sleep(5_000, this.startup.signal).catch(() => {});
        if (!this.stopping) loaded = await load();
      }
      if (loaded.agentRoster) {
        await teams.load();
        syncAgents();
        const people = this.edges.channels.web?.people;
        const owner = people?.list().find((p) => p.ownerLogin);
        const checkout = checkoutName(config);
        const operator = agents.profiles.get(agents.defaultAgent());
        if (
          !loaded.personalGithub &&
          owner &&
          owner.profile === operator?.id &&
          operator &&
          githubApp &&
          checkout &&
          personalGithubEligible(operator)
        ) {
          const initial = seedPersonalGithub(
            owner.id,
            operator,
            checkout,
            sandbox.githubCheckoutActionsWrite === true,
            config.githubAllowedRepos,
          );
          if (await settings.savePersonalGithub(initial)) {
            log.info('Personal chat GitHub grants imported', {
              count: initial.repos.length,
            });
          } else if (!settings.get().personalGithub) {
            throw new Error('Personal chat GitHub access is unavailable');
          }
        }
        if (people && loaded.agentGrants === null) {
          await settings.initializeGrants(legacyGrants(people, chat.profiles));
        }
        for (const person of this.edges.channels.web?.people.list() ?? []) {
          const profile = agents.profiles.get(person.profile);
          if (profile?.mode === 'interactive') continue;
          const reason = profile
            ? 'non-interactive'
            : loaded.agentRoster.retired.includes(person.profile)
              ? 'retired'
              : 'missing';
          const latest =
            threadStore instanceof PostgresThreadStore
              ? threadStore
                  .latestWebChatStatus(person.id)
                  .catch(() => 'lookup failed' as const)
              : Promise.resolve(null);
          void latest.then((lastChat) =>
            log.warn('person names an unavailable chat agent', {
              person: person.id,
              profile: person.profile,
              reason,
              lastChat,
            }),
          );
        }
      }
      return settings.get();
    });
    const mcp = this.openMcp(oauth);
    const kthxSites = config.kthxSites
      ? createHttpKthxSitesClient(config.kthxSites)
      : null;
    const snapshots: SnapshotStore = db.sql
      ? new PostgresSnapshotStore(db.sql)
      : new MemorySnapshotStore();
    const objects = sandbox.snapshots?.s3
      ? new S3SnapshotObjectStore(sandbox.snapshots.s3)
      : undefined;
    const { layout, ...executorTuning } = tuning?.executor ?? {};
    const hasPeers = peerEntries.length > 0;
    const poolMetrics = new PoolMetricsAggregator(metrics);
    const wakeStore = db.sql ? new PostgresWakeStore(db.sql) : null;
    const sharedExecutorDeps = {
      pendingWake: (key: string) =>
        wakeStore?.has(key) ?? Promise.resolve(false),
      image: fileImage(sandbox.imageFile, log),
      guildId: config.guildId,
      skills: (profile: Profile) =>
        promptSource.eligible(profile, [
          ...profile.tools.base,
          ...(mcp?.tools() ?? [])
            .map((t) => t.name)
            .filter((name) => lists(profile, name)),
        ]),
      profiles: chat.profiles,
      defaultProfile: () => agents.defaultAgent(),
      capacity: () => settings.get().sandboxCap,
      log,
      clock,
      snapshots,
      threadStore,
      onDetachedSnapshot: (key: string, id: string | null) =>
        streams.setSandbox(key, null, null, id ? 'snapshotted' : 'none', id),
      checkpoint: async (key: string, text: string) => {
        const message = await webMessages.add(key.slice('web:'.length), {
          role: 'notice',
          author: WEB_ME,
          text,
        });
        streams.message(key, message);
      },
      githubApp,
      kthxSites,
      kthxApiUrl:
        sandbox.kthx.apiUrl ??
        sandbox.kthx.origin ??
        config.kthxSites?.internalUrl ??
        null,
      credentialTtlMs: config.credentialTtlMs,
      githubAllowedRepos: config.githubAllowedRepos,
      sshKey: await this.readSshKey(config.sshKeyFile),
      talosconfig: await this.readTalosconfig(config.talosconfigFile),
      ...executorTuning,
    };
    const primaryExecutor: PoolExecutor =
      sandbox.backend === 'substrate' && sandbox.substrate
        ? new SubstrateExecutor({
            ...sharedExecutorDeps,
            substrate: new SubstrateApi({
              apiUrl: sandbox.substrate.apiUrl,
              caFile: sandbox.substrate.caFile,
              tokenFile: sandbox.substrate.tokenFile,
            }),
            substrateConfig: sandbox.substrate,
            kube,
            config: sandbox,
            clusterName: sandbox.kubeContext,
            shape: () => usableShape(settings.get().sandboxShape, ['gvisor']),
            metrics: scopedPoolMetrics(
              metrics,
              sandbox.kubeContext,
              true,
              poolMetrics,
            ),
            clusterCa: this.edges.kube.ca ?? null,
          })
        : new KubeExecutor(
            {
              ...sharedExecutorDeps,
              kube,
              config: sandbox,
              clusterName: sandbox.kubeContext,
              reconcileThreads: !hasPeers,
              shape: () =>
                usableShape(settings.get().sandboxShape, runtimesFor(sandbox)),
              metrics: scopedPoolMetrics(
                metrics,
                sandbox.kubeContext,
                true,
                poolMetrics,
              ),
              ...(objects ? { objects } : {}),
              clusterCa: this.edges.kube.ca ?? null,
            },
            layout,
          );
    const peerExecutors = new Map<string, PoolExecutor>();
    for (const { peer, ca } of peerEntries) {
      const peerKube = new Kube({
        server: peer.apiUrl,
        namespace: peer.sandbox.namespace ?? 'mate',
        ca,
        credentials: tokenRequestCredentials(
          kube,
          kube.namespace,
          peer.serviceAccount,
        ),
      });
      peerExecutors.set(
        peer.name,
        new KubeExecutor(
          {
            ...sharedExecutorDeps,
            kube: peerKube,
            tokenKube: kube,
            tokenNamespace: kube.namespace,
            clusterName: peer.name,
            reconcileThreads: false,
            config: peer.sandbox,
            clusterCa: ca,
            shape: () =>
              usableShape(
                settings.get().sandboxShape,
                runtimesFor(peer.sandbox),
              ),
            metrics: scopedPoolMetrics(metrics, peer.name, false, poolMetrics),
          },
          layout,
        ),
      );
    }
    const executor = hasPeers
      ? new PooledExecutor({
          primaryName: sandbox.kubeContext,
          primary: primaryExecutor,
          peers: peerExecutors,
          defaultPool: () => settings.get().sandboxPool,
          log,
        })
      : primaryExecutor;
    const inherited: ThreadRef[] = [];
    const executorReady = settingsReady.then(async (loaded) => {
      if (this.stopping || !loaded.agentRoster) return false;
      inherited.push(
        ...(await executor.start().catch((error) => {
          log.error('the executor could not start', { error: plain(error) });
          return [];
        })),
      );
      turnsReady = !this.stopping;
      if (turnsReady) log.info('the agent roster and executor are ready');
      return turnsReady;
    });
    const sessions: SessionSource = db.sql
      ? postgresSessions(db.sql)
      : {
          open: () => Promise.reject(new Error('Crew has no database')),
          delete: async () => {},
        };
    const wakes = new Wakes({
      store: wakeStore,
      pulls: githubApp ? new GithubPullRequests(githubApp, clock) : null,
      log,
      clock,
    });
    const recall = db.sql
      ? new PostgresRecallSource(db.sql, () => ({
          defaultProfile: agents.defaultAgent(),
          exclude: [],
        }))
      : null;
    const { channels } = this.edges;
    const scopedMemory = db.sql
      ? new PostgresScopedMemory(db.sql, () => db.up())
      : undefined;
    const instructions =
      db.sql && channels.web
        ? new PersonalInstructions(
            new PostgresInstructions(db.sql),
            channels.web.people,
            log,
          )
        : undefined;
    const artifacts: ArtifactStore = db.sql
      ? new PostgresArtifactStore(db.sql, clock)
      : new MemoryArtifactStore(clock);
    const members = db.sql
      ? new PostgresMemberStore(db.sql, clock)
      : new MemoryMemberStore(clock);
    const traces: TurnTraceStore = db.sql
      ? new PostgresTurnTraceStore(db.sql, clock)
      : new MemoryTurnTraceStore(clock);
    const streams = new SessionStreams({ clock });
    const webMessages = db.sql
      ? new PostgresWebStore(db.sql)
      : new MemoryWebStore();
    let web: WebListener | null = null;
    const store = db.sql ? new PostgresTurnMeterStore(db.sql) : null;
    const analytics =
      db.sql && store ? new CrewAnalytics(db.sql, store) : undefined;
    const meter = new TurnMeter({
      store,
      instruments: metrics,
      clock,
      log,
    });
    const radioVerifier = Bun.env.MATE_RADIO_READER_SHA256_FILE?.trim();
    const radio =
      db.sql &&
      kthxSites &&
      radioVerifier &&
      (await Bun.file(radioVerifier).exists())
        ? new Radio(db.sql, kthxSites, () => Bun.file(radioVerifier).text())
        : undefined;
    const audio = db.sql ? new AudioTakes(db.sql) : undefined;
    const brain = new PiBrain({
      defaultProfile: () => agents.defaultAgent(),
      radio,
      audio,
      teams,
      promptSource,
      ...(scopedMemory ? { scopedMemory } : {}),
      resolvePerson: (id) => channels.web?.people.get(id),
      ...(channels.web
        ? {
            accessSignal: (id: string) => channels.web!.people.accessSignal(id),
          }
        : {}),
      activePerson: (channel, author) =>
        channels.web?.people.onChannel(channel, author)?.id,
      db: { ...db, up: () => db.up() && turnsReady },
      store: threadStore,
      sessions,
      executor,
      ...(instructions ? { instructions } : {}),
      setup,
      profiles,
      webModels: availableWebModels,
      mcp,
      members,
      wakes,
      recall,
      crewAccess: (id) => {
        const person = channels.web?.people.get(id);
        return person && admin
          ? {
              admin,
              person,
              automations,
              profiles: agents.profiles,
              deliveries,
            }
          : undefined;
      },
      personLogin: (person) => channels.web?.people.get(person)?.logins[0],
      kthxSites,
      kthxPublicZone: config.kthxSites?.publicZone ?? 'kthx.dev',
      identityDomain: config.identityDomain,
      artifacts,
      onArtifact: (ref, payload: ArtifactEventPayload) => {
        streams.artifact(threadKey(ref), payload);
      },
      onSubagent: (key, view) => {
        streams.subagent(key, view);
      },
      onImage: async (ref, image) => {
        const key = threadKey(ref);
        const message = await webMessages.add(ref.thread, {
          role: 'assistant',
          author: WEB_ME,
          ...streams.replyAuthor(key),
          text: '',
          image,
        });
        streams.message(key, message);
      },
      onSandbox: (key, name, pod, state, activeSnapshotId) => {
        const dashboard = config.web.workerDashboardUrl;
        const url = pod && dashboard ? new URL(dashboard) : null;
        if (url && pod) {
          url.searchParams.set(
            'var-namespace',
            sandbox.namespace ?? kube.namespace,
          );
          url.searchParams.set('var-pod', pod);
        }
        streams.setSandbox(
          key,
          name,
          url?.href ?? null,
          state,
          activeSnapshotId,
        );
      },
      log,
      clock,
      metrics,
      meter,
      analytics,
      ...tuning?.brain,
    });
    const chatgpt = credentials
      ? this.openChatgpt(setup, credentials, async (untilMs) => {
          await settings.set('chatgptPausedUntil', untilMs).catch((error) =>
            log.warn('chatgpt pause setting could not be saved', {
              error: plain(error),
            }),
          );
        })
      : null;
    const slack = channels.slack
      ? await channels.slack().catch((error) => {
          log.error('slack could not be opened; answering on Discord alone', {
            error: plain(error),
          });
          return null;
        })
      : null;
    const threads = new Threads({
      opencodeRetired,
      members,
      spaces: () => settings.get().spaces,
      channels: [],
      brain,
      store: threadStore,
      profiles: chat.profiles,
      defaultProfile: () => agents.defaultAgent(),
      storeReady: executorReady.then(() => {}),
      accepting: () => turnsReady,
      inherited,
      clock,
      log,
      config: {
        quietMs: config.quietMs,
        maxTurnsPerThread: config.maxTurnsPerThread,
        maxTurnsPerDay: config.maxTurnsPerDay,
        get maxConcurrent() {
          return settings.get().turnCap;
        },
      },
      metrics,
      commands: chatgpt?.account,
      ...(instructions ? { instructions } : {}),
      wakes,
      streams,
      traces,
      ...(channels.web
        ? {
            authorName: (channel, authorId) =>
              channels.web?.people.onChannel(channel, authorId)?.name,
            resolveAuthor: (channel, authorId) =>
              channels.web?.people.onChannel(channel, authorId),
          }
        : {}),
      limits: () => settings.get(),
      identityDomain: config.identityDomain,
      ...tuning?.threads,
    });
    streams.setBusy((key) => webBusy(threads, key));
    wakes.bind(threads);
    const { titleChoices, titleModelOrder } = titleRouting(availableWebModels);
    const automationStore = db.sql
      ? new PostgresAutomationStore(db.sql, config.identityDomain)
      : null;
    const admin = channels.web
      ? createAdminControl({
          radio: !!radio,
          config,
          people: channels.web.people,
          chatProfiles: chat.profiles,
          settings,
          apertureStatus: budget?.status,
          agents,
          playground: createPlayground(
            setup.direct,
            pickerWebModels,
            () => settings.get().agentGuardrails ?? DEFAULT_GUARDRAILS,
          ),
          promptSections: async (profile, channel, requester, person) => {
            const toolNames = brain.previewTools(profile, channel, person.id);
            const repository = await promptSource.repository(
              profile,
              toolNames,
            );
            const scoped = scopedMemory
              ? await readMemoryPreview(scopedMemory, { agentId: profile.id })
              : undefined;
            return previewSections(
              promptSource,
              profile,
              channel,
              {
                requester,
                toolNames,
                repository,
                scopedMemory: scoped?.agent,
              },
              setup,
              brainConfig.chatModel,
              [agents.defaultAgent()],
            );
          },
          agentRemoval: {
            sites: kthxSites,
            busy: (id) =>
              threads.busyAgent(id) ||
              teams
                .published()
                .some(
                  (team) =>
                    team.coordinator === id || team.members.includes(id),
                ),
            scheduled: (id) =>
              automationStore?.referencesAgent(id) ?? Promise.resolve(false),
            pause: (id, action) => threads.withAgentPaused(id, action),
          },
          rows: threadStore,
          clock,
          chatgpt: chatgpt?.account ?? null,
          providerHealth: setup.router?.health,
          modelChoices: {
            fallbackChoices,
            titleChoices,
            titleModelOrder,
            voiceChoices,
          },
          storeUp: () => db.up() && turnsReady,
          slackConnected: () => slack !== null,
          githubConfigured: githubApp !== null,
          githubApp,
          voiceStatus: () =>
            this.edges.voice?.status?.() ?? {
              bridgeConnected: false,
              inCall: false,
              transcripts: settings.get().voiceTranscripts,
            },
          setVoiceTranscripts: (enabled) => {
            this.edges.voice?.setTranscripts?.(enabled);
          },
          meterSummary: () => meter.summary(),
          snapshotStats: () => snapshots.stats(),
          sandboxPools: () => poolOverviews,
        })
      : undefined;
    const automations =
      automationStore && channels.web && admin
        ? new Automations({
            opencodeRetired,
            store: automationStore,
            models: pickerWebModels,
            profiles: agents.profiles,
            identityDomain: config.identityDomain,
            threads,
            isScopedAgent: (id) => admin.isScopedAgent?.(id) ?? false,
            admin: (id) => {
              const person = channels.web?.people.get(id);
              return person && admin.isAdmin(person) ? person : undefined;
            },
            clock,
            log,
          })
        : null;
    const workflowConsole =
      db.sql && channels.web && admin
        ? new PostgresAutomationConsole(
            db.sql,
            () => db.up(),
            githubApp && config.githubApp
              ? {
                  github: githubApp,
                  repository:
                    `${config.githubApp.owner}/${config.githubApp.repo}`.toLowerCase(),
                }
              : null,
            (owner) => {
              const person = channels.web?.people.get(owner);
              return Boolean(person && admin.isSuperAdmin?.(person));
            },
            log,
            scopedWorkflowAgent(
              setup.models,
              setup.model,
              Bun.env.MATE_WORKFLOW_AGENT_DIGESTS,
              scopedMemory ?? undefined,
            ),
            dependencyTrial(
              Bun.env.MATE_DEPENDENCY_TRIAL,
              channels.web.people.list().find((person) => person.ownerLogin)
                ?.id,
              config.githubApp
                ? `${config.githubApp.owner}/${config.githubApp.repo}`.toLowerCase()
                : undefined,
            ),
          )
        : null;
    const discordCalls = db.sql
      ? new PostgresWebStore(db.sql, clock, (id) =>
          threadKey(discordCallRef(id)),
        )
      : new MemoryWebStore(clock);
    const topics = new ThreadTopics(
      threadStore,
      topicModel(setup.models, () =>
        titleModelOrder(settings.get().titleModel).flatMap((name) => {
          const slash = name.indexOf('/');
          const model = setup.direct.getModel(
            name.slice(0, slash),
            name.slice(slash + 1),
          );
          return model ? [model] : [];
        }),
      ),
      log,
      () => clock.now(),
      () => titleModelOrder(settings.get().titleModel).length > 0,
    );
    const leetify = config.leetify
      ? createFileLeetifyClient(config.leetify)
      : null;
    web =
      channels.web?.open({
        radio,
        audio,
        ...(db.sql ? { crewSessions: new CrewSessions(db.sql) } : {}),
        threads,
        profiles: chat.profiles,
        configured,
        teams,
        defaultAgent: () => agents.defaultAgent(),
        rows: threadStore,
        ...(instructions ? { instructions } : {}),
        ...(scopedMemory ? { scopedMemory } : {}),
        ...(admin ? { admin } : {}),
        ...(repoSources ? { repoSources } : {}),
        deliveries,
        ...(automations ? { automations } : {}),
        ...(workflowConsole ? { workflowConsole } : {}),
        capacity: () => ({
          turns: threads.capacity(),
          workers: poolMetrics.capacity(settings.get().sandboxCap),
        }),
        sandboxInventory: () => executor.inventory(),
        analytics: analytics
          ? (days, viewer) =>
              analytics.report(
                days,
                clock.now(),
                settings.get().sandboxShape,
                viewer,
              )
          : undefined,
        messages: webMessages,
        discordCalls,
        topics,
        oauth,
        mcp,
        recall,
        github: githubApp,
        leetify,
        artifacts,
        members,
        streams,
        traces,
        subagents: {
          activeTeamProfile: (row) => brain.activeTeamProfile(row),
          list: (row, canDrive) => brain.listSubagents(row, canDrive),
          transcript: (row, subagentId, canDrive) =>
            brain.subagentTranscript(row, subagentId, canDrive),
          setGate: (row, id, target, authorize) =>
            brain.setWorkerGate(row, id, target, authorize),
          stop: (row, subagentId, authorize) =>
            brain.stopSubagent(row, subagentId, authorize),
          message: (
            row,
            subagentId,
            text,
            steer,
            retryRun,
            retryCreatedAt,
            steerRun,
            steerCreatedAt,
            authorize,
          ) =>
            brain.messageSubagent(
              row,
              subagentId,
              text,
              steer,
              retryRun,
              retryCreatedAt,
              steerRun,
              steerCreatedAt,
              authorize,
            ),
        },
        snapshots: {
          list: (key) => snapshots.listForThread(key),
          capture: async (ref, label) => {
            await brain.releaseHarness(ref);
            return executor.captureSnapshot(ref, { label });
          },
          restore: async (ref, snapshotId) => {
            await brain.releaseHarness(ref);
            return executor.restoreSnapshot(ref, snapshotId);
          },
          remove: (ref, snapshotId) => executor.deleteSnapshot(ref, snapshotId),
          suspend: async (ref) => {
            await brain.releaseHarness(ref);
            return executor.suspend(ref);
          },
        },
        kthxSites,
        kthxPublicZone: config.kthxSites?.publicZone ?? 'kthx.dev',
        memory: () => settings.get().dreamMemory,
        spaces: () => settings.get().spaces,
        voicePolicy: () => settings.get(),
        voiceTuning: () => settings.get().voiceTuning,
        voicePrompt: () => settings.get().voicePrompt,
        realtimeVoiceModel,
        limits: () => settings.get(),
        discordVoice: () => ({
          inCall: this.edges.voice?.status?.().inCall ?? false,
          voice: this.edges.voice?.currentVoice?.()?.id ?? null,
        }),
        fallback: () => setup.router?.status().now.route === 'fallback',
        opencodeRetired,
        models: availableWebModels,
        pickerModels: pickerWebModels,
        ...capabilities,
        modelDefaults: () => settings.get().principalModels,
        setModelDefault: (person, model) =>
          settings.setDefaultModel(person, model),
        spriteDefaultFor: (person) => settings.defaultSpriteFor(person),
        setSpriteDefault: (person, sprite) =>
          settings.setDefaultSprite(person, sprite),
        modelFor: (id) => {
          const profile = profiles.get(id);
          return profile ? `${profile.model.provider}/${profile.model.id}` : '';
        },
      }) ?? null;
    this.edges.voice?.setWork({
      threads,
      mcp,
      allowsMcp: (id, name) => {
        const person = channels.web?.people.onChannel('discord', id);
        const profile = person && personalChatFor(person, agents.profiles);
        return !!profile && lists(profile, name);
      },
      github: githubApp,
      leetify,
      memory: () => settings.get().dreamMemory,
      discordVoiceName: () => settings.get().discordVoiceName,
      voicePolicy: () => settings.get(),
      voiceTuning: () => settings.get().voiceTuning,
      voicePrompt: () => settings.get().voicePrompt,
      realtimeVoiceModel,
      ...(channels.web
        ? {
            startWebTask: async (ownerDiscordId, task, onResult) => {
              const person = channels.web?.people.onChannel(
                'discord',
                ownerDiscordId,
              );
              if (!person) {
                throw new Error('the caller has no linked web account');
              }
              const profile = personalChatFor(person, agents.profiles);
              if (!profile)
                throw new Error('your chat permissions are unavailable');
              const id = crypto.randomUUID();
              const ref = webRef(id);
              await threadStore.create(ref, profile.id, person.id);
              const message = await webMessages.add(id, {
                role: 'user',
                author: person.id,
                text: `voice: ${task}`,
              });
              await threads.onMessage({
                channel: 'web',
                id: message.id,
                chat: ref.chat,
                threadId: id,
                authorId: person.id,
                authorIsBot: false,
                content: task,
                onResult,
                mentionsMe: false,
              });
              return threadKey(ref);
            },
            archiveLine: async (id, owner, role, text) => {
              const person = channels.web?.people.onChannel('discord', owner);
              if (!person) return;
              const ref = discordCallRef(id);
              const key = threadKey(ref);
              const personal = personalChatFor(person, agents.profiles);
              if (!personal) return;
              await threadStore.create(ref, personal.id, person.id);
              await discordCalls.add(id, {
                role: role === 'user' ? 'user' : 'assistant',
                author: role === 'user' ? person.id : 'mate',
                text: text.slice(0, 16_000),
              });
              await threadStore.patch(key, {});
            },
          }
        : {}),
      ...(instructions ? { instructions } : {}),
    });
    this.edges.voice?.setTranscriptListener?.((enabled) => {
      void settings.set('voiceTranscripts', enabled).catch((error) =>
        log.warn('voice transcripts setting could not be saved', {
          error: plain(error),
        }),
      );
    });
    settings.onChange(() => this.edges.voice?.syncPrompt?.());
    settings.onChange(() => {
      threads.capsChanged();
      executor.capacityChanged();
    });
    void settingsReady.then((loaded) => {
      const runtimes = runtimesFor(sandbox);
      if (!runtimes.includes(loaded.sandboxShape.runtime)) {
        log.warn(
          'the saved sandbox runtime is not offered; sandboxes run on runc',
          {
            runtime: loaded.sandboxShape.runtime,
            runtimes,
          },
        );
      }
      this.edges.voice?.setTranscripts?.(loaded.voiceTranscripts);
      if (
        loaded.chatgptPausedUntil !== null &&
        loaded.chatgptPausedUntil > clock.now()
      ) {
        setup.router?.pause(loaded.chatgptPausedUntil);
      }
    });
    void executorReady.then((ready) => {
      if (ready && !this.stopping) wakes.start();
    });
    chatgpt?.keeper.start(db.ready);
    if (slack) await slack.listener.start(threads);
    const webUp = web
      ? await web.start(threads).then(
          () => web,
          (error) => {
            log.error('the web channel could not start', {
              error: plain(error),
            });
            return null;
          },
        )
      : null;
    const timers: (() => void)[] = [];
    if (deliveries && admin && webUp) {
      const check = () => {
        if (this.stopping) return;
        void deliveries.follows
          .poll((owner, profile) => {
            this.startup.signal.throwIfAborted();
            if (!db.up()) throw Error('Store unavailable');
            const person = channels.web?.people.get(owner);
            const live = person && personalChatFor(person, agents.profiles);
            if (
              !person ||
              person.profile !== profile ||
              profile !== admin.crewOperator?.() ||
              !live ||
              live.id !== profile ||
              live.team ||
              !lists(live, 'kthx_crewFollowDelivery') ||
              !admin.isAdmin(person) ||
              !managesConnectors(admin, person)
            )
              return;
            return admin.personalGithub?.(person);
          })
          .catch(() =>
            log.warn('Delivery follow-ups could not be checked; retrying'),
          );
      };
      void executorReady.then((ready) => {
        if (!ready || this.stopping) return;
        timers.push(every(clock, 60_000, check));
        check();
      });
    }
    if (workflowConsole && webUp)
      void db.ready.then(() => {
        if (!this.stopping) workflowConsole.start();
      });
    if (automations && webUp)
      void executorReady.then((ready) => {
        if (ready && !this.stopping) automations.start();
      });
    const watchModels = async () => {
      const { signal } = this.startup;
      while (!signal.aborted) {
        await clock.sleep(300_000, signal).catch(() => {});
        if (signal.aborted || !(await refresh())) continue;
        catalog.sync();
        syncFallback();
        syncVoiceModel();
      }
    };
    if (discovery)
      void watchModels().catch(() => log.warn('Aperture refresh stopped'));
    return {
      threadStore,
      threads,
      executor,
      executorReady,
      brain,
      mcp,
      chatgpt,
      githubApp,
      slack,
      web: webUp,
      automations,
      workflowConsole,
      wakes,
      settings,
      timers,
    };
  }

  private arm(running: Running): void {
    const { config, clock, log, metrics } = this.edges;
    const { executor, brain, githubApp, timers } = running;
    let canSweep = false;
    const spares = () => {
      if (!canSweep || this.stopping) return;
      void executor
        .ensureSpares()
        .catch((error) =>
          log.warn('spare sweep failed', { error: plain(error) }),
        );
      void executor
        .archiveIdleSuspended()
        .catch((error) =>
          log.warn('suspended archive sweep failed', { error: plain(error) }),
        );
    };
    timers.push(every(clock, SPARE_SWEEP_MS, spares));
    void running.executorReady.then((ready) => {
      canSweep = ready;
      spares();
    });

    const archive = () => {
      if (!this.stopping)
        void running.threadStore
          .archiveIdleWeb(clock.now() - 2 * DAY_MS)
          .catch((error) =>
            log.warn('web archive sweep failed', { error: plain(error) }),
          );
    };
    timers.push(every(clock, 60_000, archive));
    void running.executorReady.then(archive);
    const retentionDays = config.brain.sessionRetentionDays;
    const snapshotsEnabled = Boolean(config.sandbox.snapshots?.s3);
    const retain = () => {
      if (retentionDays > 0) {
        void brain
          .sweep(clock.now() - retentionDays * DAY_MS)
          .catch((error) =>
            log.warn('the retention sweep failed', { error: plain(error) }),
          );
      }
      if (snapshotsEnabled && canSweep) {
        void executor.sweepSnapshots().catch((error) =>
          log.warn('the snapshot retention sweep failed', {
            error: plain(error),
          }),
        );
      }
    };
    if (retentionDays > 0 || snapshotsEnabled) {
      timers.push(every(clock, RETENTION_SWEEP_MS, retain));
    }

    if (!githubApp) return;
    const preflight = () =>
      void githubApp
        .preflight()
        .then((status) => {
          metrics.githubAppReady(true);
          log.info('github app ready', {
            installationId: status.installationId,
            login: status.login,
            expiresAt: new Date(status.expiresAt).toISOString(),
          });
        })
        .catch((error) => {
          metrics.githubAppReady(false);
          log.error('github app NOT ready', { error: plain(error) });
        });
    timers.push(every(clock, PREFLIGHT_MS, preflight));
    preflight();
  }

  private async shutdown(): Promise<void> {
    const running = await this.starting?.catch(() => null);
    if (!running) return;
    const { log, database, channels, tuning } = this.edges;
    const {
      threads,
      executor,
      chatgpt,
      slack,
      web,
      automations,
      workflowConsole,
      wakes,
      mcp,
    } = running;
    slack?.listener.stop();
    web?.stop();
    channels.discord.stop();
    automations?.stop();
    const workflowStopped = workflowConsole?.stop();
    wakes.stop();
    for (const cancel of running.timers) cancel();
    await threads
      .drain(tuning?.drainMs ?? DRAIN_MS)
      .catch((error) => log.warn('drain failed', { error: plain(error) }));
    await executor.shutdown();
    chatgpt?.keeper.stop();
    await chatgpt?.account.stop();
    try {
      await channels.discord.close();
    } catch (error) {
      log.warn('gateway destroy failed', { error: plain(error) });
    }
    await slack?.listener.close();
    await web?.close();
    await workflowStopped;
    await mcp?.close().catch(() => {});
    await chatgpt?.credentials.close().catch(() => {});
    await database
      .close()
      .catch((error) =>
        log.warn('database close failed', { error: plain(error) }),
      );
  }

  private chatgptPrimary(): boolean {
    const { model } = this.edges.config.brain;
    return model.slice(0, model.indexOf('/')) === CHATGPT_PROVIDER;
  }

  private async openGithubApp(app: GithubAppConfig): Promise<GithubApp | null> {
    const { config, clock, log, metrics, tuning } = this.edges;
    try {
      if (!/^\d+$/.test(app.appId)) {
        throw new Error('MATE_GITHUB_APP_ID is not a numeric App id');
      }
      const privateKey = await Bun.file(app.keyFile).text();
      return new GithubApp({
        appId: app.appId,
        privateKey,
        owner: app.owner,
        repo: app.repo,
        turnTimeoutMs: config.sandbox.turnTimeoutMs,
        clock,
        log,
        ...(tuning?.githubApiBase ? { apiBase: tuning.githubApiBase } : {}),
      });
    } catch (error) {
      metrics.githubAppReady(false);
      log.error('the GitHub App could not be opened', {
        keyFile: app.keyFile,
        error: plain(error),
      });
      return null;
    }
  }

  private async readSshKey(path: string | null): Promise<string | null> {
    if (!path) return null;
    try {
      return opensshKey(await Bun.file(path).text());
    } catch (error) {
      this.edges.log.error('the sandbox SSH key could not be read', {
        keyFile: path,
        error: plain(error),
      });
      return null;
    }
  }

  private async readTalosconfig(path: string | null): Promise<string | null> {
    if (!path) return null;
    const file = Bun.file(path);
    try {
      if (!(await file.exists())) {
        this.edges.log.info('no sandbox talosconfig yet', { file: path });
        return null;
      }
      return readerTalosconfig(await file.text());
    } catch (error) {
      this.edges.log.error('the sandbox talosconfig could not be read', {
        file: path,
        error: plain(error),
      });
      return null;
    }
  }

  private openMcp(oauth: McpOAuth | null): McpBridge | null {
    const { config, clock, log, metrics } = this.edges;
    const gateway = config.brain.mcp;
    if (!gateway) return null;
    const domain = config.identityDomain ?? 'kthx.dev';
    log.info('gateway mcp on', { url: gateway.url });
    const bridge = createMcpBridge({
      name: 'gateway',
      prefix: '',
      url: gateway.url,
      ...(gateway.tokenFile ? { tokenFile: gateway.tokenFile } : {}),
      discoveryHeaders: {
        'X-Kthx-Owner-Login': `mate@${domain}`,
        'X-Kthx-Principal-Kind': 'agent',
        'X-Kthx-Engine-Role': 'none',
        'X-Kthx-Engine-Discovery': '1',
      },
      log,
      clock,
      metrics,
    });
    const combined = oauth
      ? combineMcp([
          bridge,
          createMcpBridge({
            name: elevenLabs.name,
            prefix: 'elevenlabs_',
            url: elevenLabs.resource,
            oauth,
            log,
            clock,
            metrics,
          }),
        ])
      : bridge;
    combined.start();
    return combined;
  }

  private openChatgpt(
    setup: ModelSetup,
    credentials: PostgresCredentialStore,
    onPauseChange?: (untilMs: number | null) => Promise<void> | void,
  ): Chatgpt {
    const { clock, log, metrics } = this.edges;
    const keeper = new ChatgptKeeper({
      models: setup.direct,
      credentials,
      clock,
      log,
      metrics,
      router: setup.router,
    });
    const account = new ChatgptAccount({
      models: setup.direct,
      keeper,
      credentials,
      model: chatgptModel(setup),
      lane: { model: setup.model, thinking: setup.thinking },
      router: setup.router,
      clock,
      log,
      ...(onPauseChange ? { onPauseChange } : {}),
    });
    return { account, keeper, credentials };
  }
}
