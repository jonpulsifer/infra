import {
  type MeterProvider,
  metrics,
  type ObservableGauge,
} from '@opentelemetry/api';
import type { VoiceSample } from '@repo/mate-voice-speech';
import type { McpInstruments } from './brain-inputs.ts';
import type { ChannelName, InboundDropReason } from './channel.ts';
import type { SessionStartLimit } from './guard.ts';
import type {
  ExecutorCallResult,
  ExecutorConnectResult,
  ExecutorConnectSample,
  ExecutorDropReason,
  ExecutorInstruments,
  MintResult,
  MintSample,
  TurnSandboxSource,
} from './lease.ts';
import type { Log } from './log.ts';
import { LANES, type Lane, type Mode } from './profiles.ts';
import type { Failure, Route, RouteReason } from './route.ts';
import type { StopReason } from './sandbox.ts';
import { categories, type ToolSample, tasks } from './tool-usage.ts';
import type {
  TurnMeterInstruments,
  TurnRecord,
  TurnTokens,
} from './turn-meter.ts';

export type TurnEnd = StopReason | 'brain-failed';

export interface TurnSample {
  firstTokenMs?: number | null;
  costUsd?: number | null;
}

export type TurnResumeResult = 'resumed' | 'lost' | 'discarded';

export type ProviderErrorKind = 'limit' | 'auth' | 'timeout' | 'other';

export type StoreOp =
  | 'open'
  | 'fault'
  | 'rows'
  | 'migrate'
  | 'quarantine'
  | 'credentials'
  | 'snapshots';

export interface ChatgptSignIn {
  readonly signedIn: boolean;
  readonly expiresAt: number | null;
}

export type ToolLabel = 'bash' | 'read' | 'write' | 'edit' | 'kthx' | 'other';

export function toolLabel(tool: string): ToolLabel {
  const base = ['bash', 'read', 'write', 'edit'] as const;
  const known = base.find((name) => name === tool);
  if (known) return known;
  return tool.startsWith('kthx_') ? 'kthx' : 'other';
}

export interface Instruments
  extends ExecutorInstruments,
    McpInstruments,
    TurnMeterInstruments {
  identifyLimit(limit: SessionStartLimit): void;
  discordVoice(
    stage: VoiceSample['stage'] | 'reconnect' | 'control_drop' | 'send_drop',
    latencyMs?: number,
  ): void;
  gatewayClosed(code: number, fatal: boolean): void;
  queueDepth(depth: number, lane: Lane): void;
  turnsRunning(count: number, lane: Lane): void;
  githubAppReady(ready: boolean | null): void;
  turnStarted(profile: string, mode: Mode): void;
  turnEnded(reason: TurnEnd, sample: TurnSample): void;
  turnResumed(result: TurnResumeResult): void;
  toolEnded(tool: string, isError: boolean, sample: ToolSample): void;
  providerError(kind: ProviderErrorKind): void;
  storeFailed(op: StoreOp): void;
  inboundDropped(channel: ChannelName, reason: InboundDropReason): void;
  chatgpt(state: ChatgptSignIn | null): void;
  modelRouted(route: Route, reason: RouteReason | null): void;
  modelUsage(model: string, profile: string, tokens: TurnTokens): void;
  primaryFailed(reason: Failure): void;
  primaryUp(up: boolean | null): void;
  webMessage(person: string, kind: WebMessageKind): void;
  personCapped(person: string): void;
}

export type WebMessageKind = 'thread' | 'reply';

export interface IgnoredMessage {
  readonly channel: ChannelName;
  readonly chat: string | null;
  readonly threadId: string | null;
  readonly messageId: string | null;
}

export function inboundIgnored(
  metrics: Pick<Instruments, 'inboundDropped'>,
  log: Log,
  message: IgnoredMessage,
  reason: InboundDropReason,
): void {
  metrics.inboundDropped(message.channel, reason);
  log.info('an inbound message was ignored', { ...message, reason });
}

let cached: { provider: MeterProvider; instruments: Instruments } | null = null;

let latest: { limit: SessionStartLimit; readAt: number } | null = null;
let appReady: boolean | null = null;
const mcp = new Map<string, boolean>();
let chatgpt: ChatgptSignIn | null = null;
let primary: boolean | null = null;
let live = 0;
const waiters: Record<Lane, number> = { interactive: 0, automation: 0 };
const queued: Record<Lane, number> = { interactive: 0, automation: 0 };
const running: Record<Lane, number> = { interactive: 0, automation: 0 };
let pool = { ready: 0, wanted: 0 };

export function getInstruments(): Instruments {
  const provider = metrics.getMeterProvider();
  if (cached?.provider === provider) return cached.instruments;
  const meter = provider.getMeter('mate');
  const observe = (
    gauge: ObservableGauge,
    pick: (l: SessionStartLimit) => number,
  ) =>
    gauge.addCallback((result) => {
      if (!latest) return;
      if (Date.now() - latest.readAt >= latest.limit.reset_after) return;
      result.observe(pick(latest.limit));
    });
  observe(
    meter.createObservableGauge('mate_discord_session_start_limit'),
    (l) => l.total,
  );
  observe(
    meter.createObservableGauge('mate_discord_session_start_remaining'),
    (l) => l.remaining,
  );
  observe(
    meter.createObservableGauge(
      'mate_discord_session_start_reset_after_milliseconds',
      { unit: 'ms' },
    ),
    (l) => l.reset_after,
  );
  observe(
    meter.createObservableGauge('mate_discord_session_start_max_concurrency'),
    (l) => l.max_concurrency,
  );
  meter
    .createObservableGauge('mate_sandboxes_live')
    .addCallback((result) => result.observe(live));
  meter.createObservableGauge('mate_sandbox_waiters').addCallback((result) => {
    for (const lane of LANES) result.observe(waiters[lane], { lane });
  });
  meter.createObservableGauge('mate_queue_depth').addCallback((result) => {
    for (const lane of LANES) result.observe(queued[lane], { lane });
  });
  meter.createObservableGauge('mate_turns_running').addCallback((result) => {
    for (const lane of LANES) result.observe(running[lane], { lane });
  });
  meter
    .createObservableGauge('mate_spares_ready')
    .addCallback((result) => result.observe(pool.ready));
  meter
    .createObservableGauge('mate_spares_wanted')
    .addCallback((result) => result.observe(pool.wanted));
  meter.createObservableGauge('mate_github_app_ready').addCallback((result) => {
    if (appReady === null) return;
    result.observe(appReady ? 1 : 0);
  });
  meter.createObservableGauge('mate_mcp_up').addCallback((result) => {
    for (const [server, up] of mcp) result.observe(up ? 1 : 0, { server });
  });
  meter
    .createObservableGauge('mate_chatgpt_signed_in')
    .addCallback((result) => {
      if (chatgpt === null) return;
      result.observe(chatgpt.signedIn ? 1 : 0);
    });
  meter
    .createObservableGauge('mate_chatgpt_token_expiry_seconds', { unit: 's' })
    .addCallback((result) => {
      if (chatgpt?.expiresAt == null) return;
      result.observe(Math.round((chatgpt.expiresAt - Date.now()) / 1000));
    });
  meter.createObservableGauge('mate_model_primary_up').addCallback((result) => {
    if (primary === null) return;
    result.observe(primary ? 1 : 0);
  });
  const voiceEvents = meter.createCounter('mate_discord_voice_events_total');
  const voiceLatency = meter.createHistogram(
    'mate_discord_voice_first_audio_milliseconds',
    { unit: 'ms' },
  );
  const closes = meter.createCounter('mate_gateway_closes_total');
  const mints = meter.createCounter('mate_mints_total');
  const turns = meter.createCounter('mate_turns_total');
  const ended = meter.createCounter('mate_turns_ended_total');
  const resumes = meter.createCounter('mate_turn_resumes_total');
  const teardowns = meter.createCounter('mate_teardowns_total');
  const crewDecisions = meter.createCounter('mate_crew_broker_decisions_total');
  const tokenMints = meter.createCounter('mate_github_token_mints_total');
  const tokenStamps = meter.createCounter('mate_github_token_stamps_total');
  const connects = meter.createCounter('mate_hands_connects_total');
  const drops = meter.createCounter('mate_hands_drops_total');
  const turnSandboxes = meter.createCounter('mate_turn_sandboxes_total');
  const toolCalls = meter.createCounter('mate_tool_calls_total');
  const usage = meter.createCounter('mate_tool_activity_total');
  const chars = meter.createCounter('mate_tool_text_characters_total');
  const opportunities = meter.createCounter('mate_tool_candidates_total');
  const covered = meter.createCounter('mate_tool_observed_turns_total');
  covered.add(0);
  for (const category of categories) {
    for (const result of ['ok', 'error']) usage.add(0, { category, result });
    chars.add(0, { category });
  }
  for (const workflow of [...tasks, 'PR follow-up'])
    opportunities.add(0, { workflow });
  const providerErrors = meter.createCounter('mate_provider_errors_total');
  const storeFailures = meter.createCounter('mate_store_failures_total');
  const inboundDrops = meter.createCounter('mate_inbound_dropped_total');
  const mcpCalls = meter.createCounter('mate_mcp_calls_total');
  const routes = meter.createCounter('mate_model_routes_total');
  const modelMessages = meter.createCounter('mate_model_messages_total');
  const modelTokens = meter.createCounter('mate_model_tokens_total');
  const primaryFailures = meter.createCounter(
    'mate_model_primary_failures_total',
  );
  const webMessages = meter.createCounter('mate_web_messages_total');
  const personCaps = meter.createCounter('mate_person_capped_turns_total');
  const firstToken = meter.createHistogram(
    'mate_turn_first_token_milliseconds',
    { unit: 'ms' },
  );
  const cost = meter.createHistogram('mate_turn_cost_usd');
  const mintDuration = meter.createHistogram(
    'mate_mint_duration_milliseconds',
    { unit: 'ms' },
  );
  const execOpen = meter.createHistogram('mate_exec_open_milliseconds', {
    unit: 'ms',
  });
  const executorConnect = meter.createHistogram(
    'mate_hands_connect_milliseconds',
    { unit: 'ms' },
  );
  const executorCall = meter.createHistogram('mate_hands_call_milliseconds', {
    unit: 'ms',
  });
  const turnDuration = meter.createHistogram(
    'mate_turn_duration_milliseconds',
    { unit: 'ms' },
  );
  const mintStep = meter.createHistogram('mate_mint_step_milliseconds', {
    unit: 'ms',
  });
  const sandboxCpu = meter.createHistogram('mate_turn_sandbox_cpu_seconds', {
    unit: 's',
  });
  const sandboxMemory = meter.createHistogram(
    'mate_turn_sandbox_memory_peak_bytes',
    { unit: 'By' },
  );
  const sandboxIo = meter.createHistogram('mate_turn_sandbox_io_bytes', {
    unit: 'By',
  });
  const sandboxNet = meter.createHistogram('mate_turn_sandbox_network_bytes', {
    unit: 'By',
  });
  const snapshotOps = meter.createCounter('mate_snapshot_operations_total');
  const snapshotBytes = meter.createHistogram('mate_snapshot_bytes', {
    unit: 'By',
  });
  const instruments: Instruments = {
    identifyLimit: (limit) => {
      latest = { limit, readAt: Date.now() };
    },
    discordVoice: (stage, latencyMs) => {
      voiceEvents.add(1, { stage });
      if (stage === 'first_audio' && latencyMs !== undefined)
        voiceLatency.record(latencyMs);
    },
    gatewayClosed: (code, fatal) =>
      closes.add(1, { code: String(code), fatal: String(fatal) }),
    sandboxesLive: (count) => {
      live = count;
    },
    sandboxWaiters: (count, lane) => {
      waiters[lane] = count;
    },
    queueDepth: (depth, lane) => {
      queued[lane] = depth;
    },
    turnsRunning: (count, lane) => {
      running[lane] = count;
    },
    spares: (ready, wanted) => {
      pool = { ready, wanted };
    },
    githubAppReady: (ready) => {
      appReady = ready;
    },
    crewBrokerDecision: ({ provider, actual, shadow }) =>
      crewDecisions.add(1, { provider, actual, shadow }),
    githubTokenMinted: (result) => tokenMints.add(1, { result }),
    githubTokenStamped: (result) => tokenStamps.add(1, { result }),
    minted: (result: MintResult, sample?: MintSample) => {
      mints.add(1, { result });
      if (typeof sample?.mintMs === 'number') {
        mintDuration.record(sample.mintMs, { source: sample.source });
      }
    },
    executorConnected: (
      result: ExecutorConnectResult,
      sample: ExecutorConnectSample,
    ) => {
      connects.add(1, { result, reconnect: String(sample.reconnect) });
      if (typeof sample.execOpenMs === 'number') {
        execOpen.record(sample.execOpenMs);
      }
      if (typeof sample.connectMs === 'number') {
        executorConnect.record(sample.connectMs);
      }
    },
    executorCall: (method: string, result: ExecutorCallResult, ms: number) =>
      executorCall.record(ms, { method, result }),
    executorDropped: (reason: ExecutorDropReason) => drops.add(1, { reason }),
    teardown: (reason) => teardowns.add(1, { reason }),
    turnSandbox: (source: TurnSandboxSource) =>
      turnSandboxes.add(1, { source }),
    mcpUp: (server, up) => {
      mcp.set(server, up);
    },
    mcpCall: (server, result) => mcpCalls.add(1, { server, result }),
    turnStarted: (profile, mode) => turns.add(1, { profile, mode }),
    turnEnded: (reason, sample) => {
      covered.add(1);
      ended.add(1, { reason });
      if (typeof sample.firstTokenMs === 'number') {
        firstToken.record(sample.firstTokenMs, { reason });
      }
      if (typeof sample.costUsd === 'number') cost.record(sample.costUsd);
    },
    turnResumed: (result) => resumes.add(1, { result }),
    toolEnded: (tool, isError, sample) => {
      usage.add(1, {
        category: sample.category,
        result: isError ? 'error' : 'ok',
      });
      chars.add(sample.textChars, { category: sample.category });
      if (sample.candidate)
        opportunities.add(1, { workflow: sample.candidate });
      toolCalls.add(1, {
        tool: toolLabel(tool),
        result: isError ? 'error' : 'ok',
      });
    },
    providerError: (kind) => providerErrors.add(1, { kind }),
    storeFailed: (op) => storeFailures.add(1, { op }),
    inboundDropped: (channel, reason) =>
      inboundDrops.add(1, { surface: channel, reason }),
    chatgpt: (state) => {
      chatgpt = state;
    },
    modelRouted: (route, reason) =>
      routes.add(1, { route, reason: reason ?? 'none' }),
    modelUsage: (model, profile, tokens) => {
      modelMessages.add(1, { model, profile });
      modelTokens.add(tokens.input, { model, profile, direction: 'input' });
      modelTokens.add(tokens.cacheRead, {
        model,
        profile,
        direction: 'cache_read',
      });
      modelTokens.add(tokens.cacheWrite, {
        model,
        profile,
        direction: 'cache_write',
      });
      modelTokens.add(tokens.output, { model, profile, direction: 'output' });
    },
    turnMetered: (record: TurnRecord) => {
      const shape = record.meter?.shape ?? 'none';
      const labels = {
        profile: record.profile,
        source: record.source ?? 'none',
        shape,
      };
      turnDuration.record(record.durationMs, labels);
      for (const [step, ms] of Object.entries(record.meter?.mintSteps ?? {})) {
        if (typeof ms === 'number') mintStep.record(ms, { step, shape });
      }
      const usage = record.meter?.usage;
      if (!usage) return;
      const at = { profile: record.profile, shape };
      if (usage.cpuSeconds !== null) sandboxCpu.record(usage.cpuSeconds, at);
      if (usage.memoryPeakBytes !== null) {
        sandboxMemory.record(usage.memoryPeakBytes, at);
      }
      if (usage.ioReadBytes !== null) {
        sandboxIo.record(usage.ioReadBytes, { ...at, direction: 'read' });
      }
      if (usage.ioWriteBytes !== null) {
        sandboxIo.record(usage.ioWriteBytes, { ...at, direction: 'write' });
      }
      if (usage.netRxBytes !== null) {
        sandboxNet.record(usage.netRxBytes, { ...at, direction: 'rx' });
      }
      if (usage.netTxBytes !== null) {
        sandboxNet.record(usage.netTxBytes, { ...at, direction: 'tx' });
      }
    },
    primaryFailed: (reason) => primaryFailures.add(1, { reason }),
    primaryUp: (up) => {
      primary = up;
    },
    webMessage: (person, kind) => webMessages.add(1, { person, kind }),
    personCapped: (person) => personCaps.add(1, { person }),
    snapshotOp: (op, result, bytes) => {
      snapshotOps.add(1, { op, result });
      if (typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0) {
        snapshotBytes.record(bytes, { op });
      }
    },
  };
  cached = { provider, instruments };
  return instruments;
}

export function lazyInstruments(): Instruments {
  return {
    identifyLimit: (limit) => getInstruments().identifyLimit(limit),
    discordVoice: (stage, latencyMs) =>
      getInstruments().discordVoice(stage, latencyMs),
    gatewayClosed: (code, fatal) => getInstruments().gatewayClosed(code, fatal),
    sandboxesLive: (count) => getInstruments().sandboxesLive(count),
    sandboxWaiters: (count, lane) =>
      getInstruments().sandboxWaiters(count, lane),
    queueDepth: (depth, lane) => getInstruments().queueDepth(depth, lane),
    turnsRunning: (count, lane) => getInstruments().turnsRunning(count, lane),
    spares: (ready, wanted) => getInstruments().spares(ready, wanted),
    minted: (result, sample) => getInstruments().minted(result, sample),
    executorConnected: (result, sample) =>
      getInstruments().executorConnected(result, sample),
    executorCall: (method, result, ms) =>
      getInstruments().executorCall(method, result, ms),
    executorDropped: (reason) => getInstruments().executorDropped(reason),
    githubAppReady: (ready) => getInstruments().githubAppReady(ready),
    crewBrokerDecision: (sample) =>
      getInstruments().crewBrokerDecision?.(sample),
    githubTokenMinted: (result) => getInstruments().githubTokenMinted(result),
    githubTokenStamped: (result) => getInstruments().githubTokenStamped(result),
    teardown: (reason) => getInstruments().teardown(reason),
    turnSandbox: (source) => getInstruments().turnSandbox(source),
    mcpUp: (server, up) => getInstruments().mcpUp(server, up),
    mcpCall: (server, result) => getInstruments().mcpCall(server, result),
    turnStarted: (profile, mode) => getInstruments().turnStarted(profile, mode),
    turnEnded: (reason, sample) => getInstruments().turnEnded(reason, sample),
    turnResumed: (result) => getInstruments().turnResumed(result),
    toolEnded: (...args) => getInstruments().toolEnded(...args),
    providerError: (kind) => getInstruments().providerError(kind),
    storeFailed: (op) => getInstruments().storeFailed(op),
    inboundDropped: (channel, reason) =>
      getInstruments().inboundDropped(channel, reason),
    chatgpt: (state) => getInstruments().chatgpt(state),
    modelRouted: (route, reason) => getInstruments().modelRouted(route, reason),
    modelUsage: (...args) => getInstruments().modelUsage(...args),
    turnMetered: (record) => getInstruments().turnMetered(record),
    primaryFailed: (reason) => getInstruments().primaryFailed(reason),
    primaryUp: (up) => getInstruments().primaryUp(up),
    webMessage: (person, kind) => getInstruments().webMessage(person, kind),
    personCapped: (person) => getInstruments().personCapped(person),
    snapshotOp: (op, result, bytes) =>
      getInstruments().snapshotOp?.(op, result, bytes),
  };
}
