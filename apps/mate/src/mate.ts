/**
 * One mate process: the core every chat surface shares, its timers, and the
 * order it all stops in. The caller brings the process's edges: the parsed
 * config, the clock, the log, the metrics, the cluster, the database, each
 * chat surface's listener and pi's providers.
 */
import { fileURLToPath } from 'node:url';
import type { Provider } from '@earendil-works/pi-ai';
import {
  PiBrain,
  type PiBrainDeps,
  postgresSessions,
  type SessionSource,
} from './brain.ts';
import type { McpBridge, ModelSetup } from './brain-inputs.ts';
import { ChatgptAccount, ChatgptKeeper } from './chatgpt.ts';
import type { Clock, Handle } from './clock.ts';
import type { Config, GithubAppConfig } from './config.ts';
import { ConfigError } from './config.ts';
import { PostgresCredentialStore } from './credential-store.ts';
import { Custodian, PostgresCustodianLedger } from './custodian.ts';
import { DREAMER_PROFILE, Dreams, PostgresDreamsLedger } from './dreams.ts';
import { GithubApp } from './github-app.ts';
import type { Routes } from './http.ts';
import { PersonalInstructions, PostgresInstructions } from './instructions.ts';
import { Kube, type KubeConfig } from './kube.ts';
import { type KubeHandsDeps, WORKSPACE } from './lease.ts';
import { type Log, plain } from './log.ts';
import { combineMcp, createMcpBridge } from './mcp.ts';
import type { Instruments } from './metrics.ts';
import {
  CHATGPT_PROVIDER,
  chatgptModel,
  createModelSetup,
  profileModel,
  webModels,
} from './model.ts';
import { brainProfiles, loadSystemPrompts } from './profile.ts';
import { DEFAULT_PROFILE, PROFILES } from './profiles.ts';
import { PostgresRecallSource } from './recall.ts';
import {
  fileToken,
  PostgresResponderLedger,
  RESPONDER_PATH,
  Responder,
} from './responder.ts';
import { fileImage } from './sandbox-image.ts';
import { type HandsLayout, KubeHands, SPARE_SWEEP_MS } from './sandboxes.ts';
import type { SlackApi } from './slack.ts';
import type { VoiceLane } from './speech-engine.ts';
import { opensshKey } from './ssh-key.ts';
import {
  type Database,
  MemoryThreadStore,
  PostgresThreadStore,
} from './store.ts';
import type { SurfaceListener } from './surface.ts';
import { readerTalosconfig } from './talosconfig.ts';
import { DRAIN_MS, Threads, type ThreadsDeps } from './threads.ts';
import type { VoiceWorkDeps } from './voice.ts';
import { modelVoiceLane } from './voice-lane.ts';
import { GithubPullRequests, PostgresWakeStore, Wakes } from './wakes.ts';
import type { WebListener, WebSide } from './web-api.ts';
import { MemoryWebStore, PostgresWebStore } from './web-store.ts';

const DAY_MS = 86_400_000;
export const RETENTION_SWEEP_MS = 3_600_000;
// A real mint at boot and on a timer keeps `mate_github_app_ready` current
// even when no turn has pushed.
const PREFLIGHT_MS = 15 * 60_000;
// The profile beside the source: the repo root, or /app in the image.
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

export interface SlackSide {
  /** Where the custodian posts its daily root. */
  readonly api: SlackApi;
  readonly listener: SurfaceListener;
}

export interface MateSurfaces {
  readonly discord: SurfaceListener;
  /** Opens Slack, or `null` when mate answers on Discord alone. */
  readonly slack: (() => Promise<SlackSide>) | null;
  /** The people registry and the web port, or absent when the web surface is off. */
  readonly web?: WebSide | null;
}

/** Test-only timings and sandbox layout; production leaves every one out. */
export interface MateTuning {
  readonly threads?: Pick<
    ThreadsDeps,
    'editCadenceMs' | 'runGraceMs' | 'progressCadenceMs'
  >;
  readonly brain?: Pick<PiBrainDeps, 'retry' | 'timeouts'>;
  readonly hands?: Pick<
    KubeHandsDeps,
    'ttlMs' | 'readyTimeoutMs' | 'goneTimeoutMs'
  > & { readonly layout?: HandsLayout };
  /** How long `stop` lets running turns finish. */
  readonly drainMs?: number;
  /** A GitHub of the test's own. */
  readonly githubApiBase?: string;
}

export interface MateEdges {
  readonly config: Config;
  readonly clock: Clock;
  readonly log: Log;
  readonly metrics: Instruments;
  /** The cluster the sandboxes run in, with the CA a sandbox's kubeconfig names. */
  readonly kube: KubeConfig;
  /** mate closes it last, when it stops. */
  readonly database: Database;
  readonly surfaces: MateSurfaces;
  /** What MATE_MODEL and the fallback may name; OpenCode Go's and ChatGPT's when absent. */
  readonly providers?: readonly Provider[];
  /** The process's HTTP routes, where the alert responder answers Alertmanager; absent, it answers nothing. */
  readonly routes?: Routes;
  /** Given the voice lane once the models are built; absent, the engine apologises. */
  readonly speechEngine?: { setLane(lane: VoiceLane | null): void };
  /** Given the same lane, and the threads, for calls where the bridge hears and speaks itself. */
  readonly voice?: {
    setLane(lane: VoiceLane | null): void;
    setWork(work: VoiceWorkDeps | null): void;
  };
  readonly tuning?: MateTuning;
}

interface Chatgpt {
  account: ChatgptAccount;
  keeper: ChatgptKeeper;
  credentials: PostgresCredentialStore;
}

/** What a start built, and so what a stop takes down. */
interface Running {
  threads: Threads;
  hands: KubeHands;
  brain: PiBrain;
  mcp: McpBridge | null;
  chatgpt: Chatgpt | null;
  githubApp: GithubApp | null;
  slack: SlackSide | null;
  web: WebListener | null;
  custodian: Custodian | null;
  responder: Responder | null;
  dreams: Dreams | null;
  wakes: Wakes;
  timers: (() => void)[];
}

/** A store with no pool never comes up: its URL or CA is missing. */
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

export class Mate {
  private starting: Promise<Running> | null = null;
  private stopping: Promise<void> | null = null;

  constructor(private readonly edges: MateEdges) {}

  /**
   * Builds the core, starts Slack, then connects Discord. Throws
   * `ConfigError` for a model or profile model pi's catalog lacks.
   */
  async start(): Promise<void> {
    if (this.starting || this.stopping) {
      throw new Error('mate starts once, before it stops');
    }
    this.starting = this.build();
    const running = await this.starting;
    if (this.stopping) return;
    this.arm(running);
    const { config, log, database } = this.edges;
    log.info('mate starting', {
      guildId: config.guildId,
      allowedUsers: config.allowedUserIds.size,
      allowedChannels: [...config.allowedChannelIds],
      slack: Boolean(config.slack),
      web: running.web?.port ?? null,
      model: config.brain.model,
      thinking: config.brain.thinking,
      fallback: config.brain.fallbackModel,
      maxConcurrent: config.maxConcurrent,
      maxSandboxes: config.maxSandboxes,
      store: storeState(database),
      chatgpt: Boolean(running.chatgpt),
      quietMinutes: config.quietMs / 60_000,
      turnMinutes: config.sandbox.turnTimeoutMs / 60_000,
      port: config.port,
    });
    await this.edges.surfaces.discord.start(running.threads);
  }

  /** Waits for a start under way, then stops everything in order. Never throws. */
  stop(): Promise<void> {
    this.stopping ??= this.shutdown();
    return this.stopping;
  }

  private async build(): Promise<Running> {
    const { config, clock, log, metrics, database: db, tuning } = this.edges;
    const { brain: brainConfig, sandbox } = config;
    // An unreadable key is not fatal: with one replica, refusing to boot would
    // take both chat surfaces down over the credential for pushing.
    const githubApp = config.githubApp
      ? await this.openGithubApp(config.githubApp)
      : null;
    const kube = new Kube(this.edges.kube);
    // Only a ChatGPT primary holds the sign-in, so a process answering on
    // another model can never spend mate's refresh token.
    const credentials =
      this.chatgptPrimary() && db.sql
        ? new PostgresCredentialStore({ db, log, clock, metrics })
        : null;
    const setup = createModelSetup({
      spec: brainConfig.model,
      thinking: brainConfig.thinking,
      fallbackSpec: brainConfig.fallbackModel,
      fallbackThinking: brainConfig.fallbackThinking,
      keyFile: brainConfig.modelKeyFile,
      credentials: credentials ?? undefined,
      ...(this.edges.providers ? { providers: this.edges.providers } : {}),
      log,
      clock,
      metrics,
    });
    // Voice never keeps text mate from booting: a model pi's catalog lacks
    // leaves the lane off, and the engine apologises to the caller.
    try {
      const voice = profileModel(
        setup,
        'MATE_VOICE_MODEL',
        config.voice.model,
        config.voice.thinking,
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
      this.edges.surfaces.web?.setLane(lane);
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      log.error('the voice lane is off', { error: plain(error) });
      this.edges.speechEngine?.setLane(null);
      this.edges.voice?.setLane(null);
      this.edges.surfaces.web?.setLane(null);
    }
    const prompts = await loadSystemPrompts(
      {
        root: brainConfig.profileRoot ?? REPO_ROOT,
        workspace: WORKSPACE,
        checkoutRef: sandbox.checkoutRef,
        configured: {
          github: githubApp !== null,
          vault: sandbox.vault !== null,
          kube: {
            admin: sandbox.kubeServiceAccount !== null,
            reader: sandbox.kubeReaderServiceAccount !== null,
          },
        },
        log,
      },
      PROFILES.values(),
    );
    const profiles = brainProfiles(setup, prompts, sandbox.turnTimeoutMs);
    const mcp = this.openMcp();
    const { layout, ...handsTuning } = tuning?.hands ?? {};
    const hands = new KubeHands(
      {
        kube,
        config: sandbox,
        image: fileImage(sandbox.imageFile, log),
        guildId: config.guildId,
        maxSandboxes: config.maxSandboxes,
        log,
        clock,
        metrics,
        githubApp,
        clusterCa: this.edges.kube.ca ?? null,
        sshKey: await this.readSshKey(config.sshKeyFile),
        talosconfig: await this.readTalosconfig(config.talosconfigFile),
        ...handsTuning,
      },
      layout,
    );
    const inherited = await hands.start().catch((error) => {
      log.error('the hands could not start', { error: plain(error) });
      return [];
    });
    // With no database the rows live in memory, and every open is refused.
    const threadStore = db.sql
      ? new PostgresThreadStore(db.sql)
      : new MemoryThreadStore();
    const sessions: SessionSource = db.sql
      ? postgresSessions(db.sql)
      : {
          open: () => Promise.reject(new Error('mate has no database')),
          delete: async () => {},
        };
    const wakes = new Wakes({
      store: db.sql ? new PostgresWakeStore(db.sql) : null,
      pulls: githubApp ? new GithubPullRequests(githubApp, clock) : null,
      log,
      clock,
    });
    // The dream's own threads are left out of a listing: nothing dreams of dreams.
    const recall = db.sql
      ? new PostgresRecallSource(db.sql, {
          defaultProfile: DEFAULT_PROFILE,
          exclude: [DREAMER_PROFILE],
        })
      : null;
    const { surfaces } = this.edges;
    const instructions =
      db.sql && surfaces.web
        ? new PersonalInstructions(
            new PostgresInstructions(db.sql),
            surfaces.web.people,
            log,
          )
        : undefined;
    const brain = new PiBrain({
      db,
      store: threadStore,
      sessions,
      hands,
      ...(instructions ? { instructions } : {}),
      setup,
      profiles,
      webModels: webModels(setup, brainConfig.fallbackModel),
      mcp,
      wakes,
      recall,
      personName: (person) => surfaces.web?.people.get(person)?.name,
      log,
      clock,
      metrics,
      ...tuning?.brain,
    });
    const chatgpt = credentials ? this.openChatgpt(setup, credentials) : null;
    // A Slack failure is not fatal: a crash loop would take Discord down with it.
    const slack = surfaces.slack
      ? await surfaces.slack().catch((error) => {
          log.error('slack could not be opened; answering on Discord alone', {
            error: plain(error),
          });
          return null;
        })
      : null;
    const threads = new Threads({
      surfaces: [],
      brain,
      store: threadStore,
      storeReady: db.ready,
      inherited,
      clock,
      log,
      config,
      metrics,
      commands: chatgpt?.account,
      ...(instructions ? { instructions } : {}),
      wakes,
      ...tuning?.threads,
    });
    wakes.bind(threads);
    const web =
      surfaces.web?.open({
        threads,
        rows: threadStore,
        ...(instructions ? { instructions } : {}),
        messages: db.sql ? new PostgresWebStore(db.sql) : new MemoryWebStore(),
        fallback: () => setup.router?.status().now.route === 'fallback',
        models: webModels(setup, brainConfig.fallbackModel),
        modelFor: (id) => {
          const profile = profiles.get(id);
          if (!profile) return '';
          const model = `${profile.model.provider}/${profile.model.id}`;
          return setup.router?.status().now.route === 'fallback' &&
            model === `${setup.model.provider}/${setup.model.id}`
            ? (brainConfig.fallbackModel ?? model)
            : model;
        },
      }) ?? null;
    this.edges.voice?.setWork({
      threads,
      recall,
      ...(instructions ? { instructions } : {}),
    });
    void db.ready.then(() => wakes.start());
    chatgpt?.keeper.start(db.ready);
    const slackOwner = [...(config.slack?.allowedUserIds ?? [])][0] ?? '';
    const custodian =
      config.custodianChannel && slack && db.sql
        ? new Custodian({
            ledger: new PostgresCustodianLedger(db.sql),
            slack: slack.api,
            threads,
            channel: config.custodianChannel,
            owner: slackOwner,
            log,
            clock,
          })
        : null;
    if (custodian) void db.ready.then(() => custodian.start());
    else if (config.custodianChannel)
      log.warn('custodian disabled: Slack or database unavailable');
    const { responderChannel, alertmanagerTokenFile } = config;
    const responder =
      responderChannel && slack && db.sql
        ? new Responder({
            ledger: new PostgresResponderLedger(db.sql),
            slack: slack.api,
            threads,
            channel: responderChannel,
            owner: slackOwner,
            token: fileToken(alertmanagerTokenFile, log),
            log,
            clock,
          })
        : null;
    if (responder) {
      this.edges.routes?.set(RESPONDER_PATH, (request) =>
        responder.fetch(request),
      );
    } else if (responderChannel) {
      // Still a route: Alertmanager retries a 503 and counts a 404 as failed.
      log.warn('alert responder disabled: Slack or database unavailable');
      this.edges.routes?.set(RESPONDER_PATH, () =>
        Response.json(
          { error: 'alert responder unavailable' },
          { status: 503 },
        ),
      );
    }
    const dreams =
      config.dreamsChannel && slack && db.sql
        ? new Dreams({
            ledger: new PostgresDreamsLedger(db.sql),
            slack: slack.api,
            threads,
            channel: config.dreamsChannel,
            owner: slackOwner,
            log,
            clock,
          })
        : null;
    if (dreams) void db.ready.then(() => dreams.start());
    else if (config.dreamsChannel)
      log.warn('dreams disabled: Slack or database unavailable');
    // Before the gateway: a revoked or rate-limited Discord token, or a wait on
    // the identify budget, must not hold Slack back.
    if (slack) await slack.listener.start(threads);
    // Not fatal either: a port that cannot be bound leaves Discord and Slack up.
    const webUp = web
      ? await web.start(threads).then(
          () => web,
          (error) => {
            log.error('the web surface could not start', {
              error: plain(error),
            });
            return null;
          },
        )
      : null;
    return {
      threads,
      hands,
      brain,
      mcp,
      chatgpt,
      githubApp,
      slack,
      web: webUp,
      custodian,
      responder,
      dreams,
      wakes,
      timers: [],
    };
  }

  private arm(running: Running): void {
    const { config, clock, log, metrics } = this.edges;
    const { hands, brain, githubApp, timers } = running;
    const spares = () =>
      void hands
        .ensureSpares()
        .catch((error) =>
          log.warn('spare sweep failed', { error: plain(error) }),
        );
    timers.push(every(clock, SPARE_SWEEP_MS, spares));
    spares();

    const retentionDays = config.brain.sessionRetentionDays;
    const retain = () =>
      void brain
        .sweep(clock.now() - retentionDays * DAY_MS)
        .catch((error) =>
          log.warn('the retention sweep failed', { error: plain(error) }),
        );
    if (retentionDays > 0)
      timers.push(every(clock, RETENTION_SWEEP_MS, retain));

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
    const { log, database, surfaces, tuning } = this.edges;
    const {
      threads,
      hands,
      chatgpt,
      slack,
      web,
      custodian,
      responder,
      dreams,
      wakes,
      mcp,
    } = running;
    // First: envelopes are acked on receipt, so one taken during the drain is
    // lost for good.
    slack?.listener.stop();
    web?.stop();
    // The gateway closes keeping its session, so what arrives during the drain
    // is replayed to the next process; posting is REST and still works.
    surfaces.discord.stop();
    custodian?.stop();
    dreams?.stop();
    // Alertmanager retries the 503 against the next pod.
    responder?.stop();
    wakes.stop();
    for (const cancel of running.timers) cancel();
    // While both surfaces can still post: running turns finish or stay open for
    // the next process to resume, and queued prompts are told they never started.
    await threads
      .drain(tuning?.drainMs ?? DRAIN_MS)
      .catch((error) => log.warn('drain failed', { error: plain(error) }));
    await hands.shutdown();
    chatgpt?.keeper.stop();
    // While the surfaces can still post: a sign-in waiting for its code tells
    // its thread that the code no longer works.
    await chatgpt?.account.stop();
    try {
      await surfaces.discord.close();
    } catch (error) {
      log.warn('gateway destroy failed', { error: plain(error) });
    }
    await slack?.listener.close();
    await web?.close();
    await mcp?.close().catch(() => {});
    // Before the pool closes: a refresh still running saves its rotated token,
    // and one that did not save gets a last try.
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
        extraRepos: app.extraRepos,
        turnTimeoutMs: config.sandbox.turnTimeoutMs,
        clock,
        log,
        ...(tuning?.githubApiBase ? { apiBase: tuning.githubApiBase } : {}),
      });
    } catch (error) {
      // An App id is set, so a key that fails to open reports not ready.
      metrics.githubAppReady(false);
      log.error('the GitHub App could not be opened', {
        keyFile: app.keyFile,
        error: plain(error),
      });
      return null;
    }
  }

  // Read once at boot, so a failure is one log line. Unreadable is not fatal,
  // for the same reason as the App key.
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

  // Read once at boot, as the SSH key is. The Secret's mount is optional, so
  // a missing file is the talosconfig not issued yet, not a fault.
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

  private openMcp(): McpBridge | null {
    const { config, clock, log, metrics } = this.edges;
    const { mcpServers } = config.brain;
    if (mcpServers.length === 0) return null;
    const bridge = combineMcp(
      mcpServers.map((server) => {
        log.info(`${server.name} mcp on`, { url: server.url });
        return createMcpBridge({
          name: server.name,
          prefix: `${server.name}_`,
          url: server.url,
          ...(server.token ? { token: server.token } : {}),
          log,
          clock,
          metrics,
        });
      }),
    );
    bridge.start();
    return bridge;
  }

  // Signed in from chat and kept fresh by the keeper, which tells the router of
  // each sign-in and refusal.
  private openChatgpt(
    setup: ModelSetup,
    credentials: PostgresCredentialStore,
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
    });
    return { account, keeper, credentials };
  }
}
