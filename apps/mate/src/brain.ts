import { isDeepStrictEqual } from 'node:util';
import type { Context } from '@earendil-works/chord/context';
import { BACKGROUND_CONTEXT, withCancel } from '@earendil-works/chord/context';
import type { Context as ModelContext, Models } from '@earendil-works/pi-ai';
import { clampThinkingLevel } from '@earendil-works/pi-ai';
import {
  type Conversation,
  ConversationBusy,
  type ConversationRetryPolicy,
  type ConversationView,
  type ConversationWatch,
  createRegistry,
  DEFAULT_RETRY_POLICY,
  type DocumentWatch,
  defineExtension,
  type EntryRecord,
  type Extension,
  GenerationTask,
  Harness,
  hook,
  LiveDoc,
  type LiveState,
  ProviderDoc,
  type Registry,
  ROOT_CONVERSATION_ID,
  type SettledSubmissionRecord,
  type Storage,
  type SubmissionId,
  section,
  ToolTask,
  type UserInput,
} from '@earendil-works/pi-durable';
import {
  createBashTool,
  createEditTool,
  createReadTool,
  createWriteTool,
} from '@earendil-works/pi-durable/tools';
import { deleteStorage, openStorage } from '@repo/pi-store-postgres';
import type { SQL } from 'bun';
import { agentTerminal } from './agent-terminal.ts';
import type { CrewAnalytics } from './analytics.ts';
import { FLOW_STATUS, siteImportAudio } from './audio-import.ts';
import type {
  BrainProfile,
  BridgedTool,
  McpBridge,
  ModelSetup,
} from './brain-inputs.ts';
import { KTHX_TOOL_PREFIX } from './brain-inputs.ts';
import {
  type Brain,
  type BrainSession,
  BrainUnavailable,
  type InterruptedRun,
  type SubagentDetailView,
  type SubagentTranscriptItem,
  TurnAbandoned,
  type TurnContext,
} from './brain-port.ts';
import { type Person, type ThreadRef, threadKey } from './channel.ts';
import { type Clock, type Handle, systemClock } from './clock.ts';
import { inspectInput, type PromptObservation } from './context-size.ts';
import { type CrewAccess, crewTools } from './crew-mcp.ts';
import { siteExportWav } from './disco.ts';
import { narrowSitePolicy } from './github-policy.ts';
import { handoffTool } from './handoff.ts';
import {
  agentEmail,
  automationEmail,
  DEFAULT_IDENTITY_DOMAIN,
} from './identity.ts';
import { attachImageTool } from './image-tool.ts';
import type { PersonalInstructions } from './instructions.ts';
import {
  type EphemeralSandboxHandle,
  type Executor,
  type SandboxGoneReason,
  type SandboxState,
  type TeardownReason,
  type ThreadExecutor,
  type ThreadExecutorHooks,
  type TurnIdentityContext,
  type TurnLease,
  WORKSPACE,
} from './lease.ts';
import { type Log, plain } from './log.ts';
import { mcpAudio, withMcpHeaders } from './mcp.ts';
import {
  type Instruments,
  lazyInstruments,
  type ProviderErrorKind,
} from './metrics.ts';
import { profileModel, webModels } from './model.ts';
import { personalChatFor } from './people.ts';
import { promptForTurn } from './profile.ts';
import {
  authorizationId,
  BASE_TOOLS,
  type BaseTool,
  HANDOFF_TOOL,
  jobProfile,
  lists,
  type Profile,
  runProfile,
  sweepable,
} from './profiles.ts';
import { CHECKPOINT_GUIDANCE } from './prompt-defaults.ts';
import {
  RADIO_PRINCIPAL,
  RADIO_PROFILE,
  RADIO_TOOL,
  type Radio,
} from './radio.ts';
import {
  privateRecall,
  RECALL_THREAD_TOOL,
  type RecallSource,
  recallTools,
} from './recall.ts';
import { redact } from './redact.ts';
import { rexTool } from './rex-tool.ts';
import { fallbackError, type RouteEvent } from './route.ts';
import type { PromptResult, PromptSink } from './sandbox.ts';
import { readTurnMemory, type ScopedMemoryReader } from './scoped-memory.ts';
import type { SubagentStreamView, WorkerToolGate } from './session-stream.ts';
import {
  type ArtifactEventPayload,
  type ArtifactStore,
  type KthxSitesClient,
  scopedSiteTools,
  siteToolsForThread,
} from './site-tools.ts';
import { skillTools } from './skill-tools.ts';
import {
  type Database,
  isStoreUnavailable,
  PostgresMemberStore,
  PostgresThreadStore,
  storeError,
} from './store.ts';
import { opencodeRetired, storedModel } from './stored-model.ts';
import {
  admitMessage,
  confirmWhenIdle,
  interventionSection,
  retryableRun,
  runNumber,
  stopAssignment,
  waitForTurnAssignments,
} from './subagent-lifecycle.ts';
import {
  enabledSubagentRoles,
  peerToolBoundaryFingerprint,
  SUBAGENT_ROLES,
  validateSubagentDelegation,
} from './subagent-roles.ts';
import {
  matchesWorker,
  reportHandoffTool,
  SubagentAnchorTask,
  SubagentMetaDoc,
  type SubagentMetaState,
  type SubagentRecord,
  SubagentRegistryDoc,
  type SubagentRegistryState,
  SubagentReporterTask,
  subagentTools,
  subagentUsage,
} from './subagents.ts';
import { currentTeamLimits } from './team-chat.ts';
import { teamMemoryTool } from './team-memory-tool.ts';
import type { TeamRegistry } from './teams.ts';
import { canRunThreadProfile } from './thread-access.ts';
import type { ThreadRow, ThreadRowPatch, ThreadStore } from './thread-store.ts';
import { buildThreadTurnContext } from './threads.ts';
import { type TurnEvent, TurnTranslator, toolTitle } from './turn.ts';
import type { TurnMeter } from './turn-meter.ts';
import { WAKE_TOOL, type Wakes, wakeTool } from './wakes.ts';
import { managesConnectors } from './web-admin.ts';
import type { AudioTakes } from './web-audio.ts';
import type { WebImage } from './web-image.ts';

export const PROVIDER_TIMEOUT_MS = 240_000;
export const TIMEOUT_GRACE_MS = 30_000;
export const STOP_GRACE_MS = 15_000;
export const DISCARD_DEADLINE_MS = 30_000;
export const MCP_BOOT_WAIT_MS = 10_000;
export const OPEN_TIMEOUT_MS = 15_000;
export const HARNESS_CLOSE_MS = 10_000;
export const ABANDON_CLOSE_MS = 5_000;
export const FAULT_LIMIT = 2;
export const QUARANTINE_LIMIT = 3;
const QUARANTINE_WINDOW_MS = 3_600_000;
const FORGET_WAIT_MS = 10_000;
const SWEEP_BATCH = 100;
const EXTENSION = 'mate';
const ORCHESTRATION_EXTENSION = 'mate-orchestration';
const CTX = BACKGROUND_CONTEXT;

export const RECOVERING =
  "Crew is still recovering this thread's memory — try again in a minute";
export const SET_ASIDE =
  "Crew set this thread's memory aside after repeated faults and starts it afresh — send that again";
export const NO_TEXT =
  '[Crew: this message has no text. Crew passes on only the text of a message, not its attachments.]';

export interface SessionSource {
  open(id: string): Promise<Storage>;
  delete(id: string): Promise<void>;
}

export function postgresSessions(sql: SQL): SessionSource {
  return {
    open: (id) => openStorage(sql, id),
    delete: (id) => deleteStorage(sql, id),
  };
}

export interface BrainTimeouts {
  open: number;
  harnessClose: number;
  timeoutGrace: number;
  stopGrace: number;
  discard: number;
  abandonClose: number;
  mcpBootWait: number;
  forgetWait: number;
}

export interface PiBrainDeps {
  scopedMemory?: ScopedMemoryReader;
  teams?: Pick<TeamRegistry, 'readMemory' | 'proposeMemory'>;
  resolvePerson?: (id: string) => Person | undefined;
  accessSignal?: (id: string) => AbortSignal;
  activePerson?: (
    channel: ThreadRef['channel'],
    author: string,
  ) => string | undefined;
  promptSource?: Pick<
    Awaited<ReturnType<typeof import('./profile.ts').loadPromptSource>>,
    'eligible' | 'repository'
  >;
  instructions?: PersonalInstructions;
  db: Pick<Database, 'up'>;
  store: ThreadStore;
  sessions: SessionSource;
  executor: Executor;
  setup: ModelSetup;
  defaultProfile?: () => string;
  profiles: ReadonlyMap<string, BrainProfile>;
  webModels?: readonly string[];
  mcp: McpBridge | null;
  members?: import('./thread-store.ts').MemberStore;
  wakes?: Wakes | null;
  recall?: RecallSource | null;
  kthxSites?: KthxSitesClient | null;
  kthxPublicZone?: string;
  identityDomain?: string;
  artifacts?: ArtifactStore | null;
  radio?: Pick<Radio, 'tool' | 'publishingTool'>;
  terminalTargets?: () => readonly string[];
  terminalDial?: Parameters<typeof agentTerminal>[2];
  audio?: Pick<AudioTakes, 'add'>;
  crewAccess?: (person: string) => CrewAccess | undefined;
  personLogin?: (person: string) => string | undefined;
  onArtifact?: (ref: ThreadRef, payload: ArtifactEventPayload) => void;
  onImage?: (ref: ThreadRef, image: WebImage) => Promise<void>;
  onSubagent?: (key: string, view: SubagentStreamView) => void;
  workspaceRoot?: string;
  onSandbox?: (
    key: string,
    name: string | null,
    pod?: string,
    state?: SandboxState,
    activeSnapshotId?: string | null,
  ) => void;
  log: Log;
  clock?: Clock;
  metrics?: Instruments;
  meter?: TurnMeter | null;
  analytics?: Pick<CrewAnalytics, 'saveChild'>;
  retry?: Partial<ConversationRetryPolicy>;
  timeouts?: Partial<BrainTimeouts>;
}

interface Turn {
  steer?: TurnContext['steer'];
  resuming?: boolean;
  readonly crewOwner?: true;
  delegationProfile?: BrainProfile;
  rex?: TurnContext['rex'];
  personalPersona: string | null;
  privatePrompt?: string | undefined;
  observation?: PromptObservation | undefined;
  userMemory?: string;
  recordMemory?: (() => Promise<void>) | undefined;
  memoryPrompt?: string | undefined;
  memoryChecked?: boolean;
  agentMemory?: string;
  teamMemory?: { text: string; revision: number };
  readonly translator: TurnTranslator;
  readonly asker: string;
  readonly requester?: string;
  readonly turnContext?: TurnIdentityContext;
  readonly leaseStop: AbortController;
  lease: TurnLease | null;
  submission: SubmissionId | null;
  live: boolean;
  cancelRequested: boolean;
  stopped: boolean;
  timedOut: boolean;
  abandoned: boolean;
  readonly cutOff: Promise<CutOff>;
  cut(why: CutOff): void;
  readonly poisoned: Promise<never>;
  poison(error: unknown): void;
  grace: Handle | null;
  readonly done: Promise<void>;
  resolve(): void;
}

type CutOff = 'expired' | 'stopped';

interface LiveSubagentState {
  usage: ReturnType<typeof subagentUsage>;
  text: string;
  currentTool: string | null;
  toolCount: number;
  turns: number;
}

interface ThreadBrain {
  readonly key: string;
  readonly ref: ThreadRef;
  readonly executor: ThreadExecutor;
  row: ThreadRow;
  profile: BrainProfile;
  declaredProfile: Profile;
  harness: Harness;
  root: Conversation;
  registry: Registry;
  events: ConversationWatch;
  rootProviderSessionId: string | null;
  readonly publishedSubagents: Map<string, SubagentStreamView>;
  readonly meteredChildren: Map<string, string>;
  subagentRegistryWatch: DocumentWatch<SubagentRegistryState> | null;
  attachingSubagentWatch: boolean;
  childWatches: Map<string, ConversationWatch>;
  attachingChildWatches: Set<string>;
  liveSubagentText: Map<string, LiveSubagentState>;
  ephemerals: Map<string, ProfileEphemeral>;
  pendingEphemerals: Map<string, Promise<ProfileEphemeral>>;
  open: OpenRun | null;
  interrupted: InterruptedRun | null;
  resumed: boolean;
  workspaceReset: SandboxGoneReason | null;
  faults: number;
  broken: boolean;
  closing: Promise<void> | null;
  closed: boolean;
  turn: Turn | null;
}

interface OpenRun {
  readonly submission: SubmissionId;
  readonly calls: readonly { id: string; name: string; args: unknown }[];
}

type ProfileEphemeral = { profile: Profile; handle: EphemeralSandboxHandle };

class ChildDelegationDenied extends Error {}

class HarnessFault extends Error {
  override readonly name = 'HarnessFault';
  constructor(cause: unknown) {
    super('the pi session failed', { cause });
  }
}

function isClosed(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message === 'Harness is closed' ||
      error.message === 'Session is closed')
  );
}

export function withSession(
  models: Models,
  sessionId: string,
  privatePrompt: () => string | undefined,
  getRootProviderId: () => string | null,
  setRootProviderId: (id: string) => void,
  observe?: (input: ModelContext) => void,
  retiredCheckpointModel?: () => ModelSetup['model'] | undefined,
): Models {
  const isRootRequest = (requested?: string): boolean => {
    if (!requested) return true;
    const known = getRootProviderId();
    if (known === null) {
      setRootProviderId(requested);
      return true;
    }
    return requested === known;
  };
  const personalize = (context: ModelContext): ModelContext => {
    const prompt = privatePrompt();
    if (!prompt) return context;
    const messages = context.messages.slice();
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (message?.role !== 'system' || !message.sections?.mate) continue;
      messages[i] = {
        ...message,
        sections: { ...message.sections, mate: prompt },
      };
      return { ...context, messages };
    }
    return context;
  };
  const tagged = {
    getModel: ((provider, id) =>
      (provider === 'opencode-go' ? retiredCheckpointModel?.() : undefined) ??
      models.getModel(provider, id)) satisfies Models['getModel'],
    streamSimple: ((model, context, options) => {
      const root = isRootRequest(options?.sessionId);
      const input = root ? personalize(context) : context;
      if (root) observe?.(input);
      return models.streamSimple(model, input, {
        ...options,
        sessionId: root
          ? sessionId
          : `${sessionId}:sub:${options?.sessionId ?? ''}`,
      });
    }) satisfies Models['streamSimple'],
    completeSimple: (async (model, context, options) => {
      const request = {
        ...options,
        sessionId: `${sessionId}:compact:${options?.sessionId ?? ''}`,
      };
      const checkpoint = (retry = ''): ModelContext => ({
        ...context,
        messages: context.messages.map((message, index) =>
          index === 0 && message.role === 'system'
            ? {
                ...message,
                content: `${message.content}\n\n${CHECKPOINT_GUIDANCE}${retry}`,
              }
            : message,
        ),
      });
      const first = await models.completeSimple(model, checkpoint(), request);
      const incomplete =
        first.stopReason === 'length' ||
        first.stopReason === 'toolUse' ||
        (first.stopReason === 'stop' &&
          (!first.content.some(
            (block) => block.type === 'text' && block.text.trim(),
          ) ||
            first.content.some((block) => block.type === 'toolCall')));
      if (!incomplete || options?.signal?.aborted) return first;
      return models.completeSimple(
        model,
        checkpoint(
          '\n\nMake the checkpoint concise. Prioritize unfinished work, exact next steps, and verification still owed. Output only the checkpoint.',
        ),
        { ...request, reasoning: undefined },
      );
    }) satisfies Models['completeSimple'],
  };
  return new Proxy(models, {
    get(target, key) {
      if (key in tagged) return tagged[key as keyof typeof tagged];
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function live(view: ConversationView): LiveState {
  return (view.docs['pi.live'] ?? {}) as LiveState;
}

function openRun(view: ConversationView): OpenRun | null {
  const submission = live(view).run?.inputs[0];
  if (submission === undefined) return null;
  for (const entry of [...view.entries].reverse()) {
    const message = entry.model?.[0];
    if (message?.role !== 'assistant') continue;
    return {
      submission,
      calls: message.content.flatMap((block) =>
        block.type === 'toolCall'
          ? [{ id: block.id, name: block.name, args: block.arguments }]
          : [],
      ),
    };
  }
  return { submission, calls: [] };
}

function lastAsked(view: ConversationView): number | null {
  for (const entry of [...view.entries].reverse()) {
    const message = entry.model?.[0];
    if (message?.role === 'user') return message.timestamp;
  }
  return null;
}

function toolCall(view: ConversationView, callId: string) {
  const committed = view.entries.flatMap(
    (entry) =>
      entry.model?.flatMap((message) =>
        message.role === 'assistant'
          ? message.content.filter((block) => block.type === 'toolCall')
          : [],
      ) ?? [],
  );
  const partial = view.docs['pi.live'] as LiveState | undefined;
  return [
    ...committed,
    ...(partial?.generation?.message?.content ?? []).filter(
      (block) => block.type === 'toolCall',
    ),
  ].find((block) => block.id === callId);
}

function toolResult(
  view: ConversationView,
  callId: string,
): EntryRecord | undefined {
  return [...view.entries]
    .reverse()
    .find((entry) =>
      entry.model?.some(
        (message) =>
          message.role === 'toolResult' && message.toolCallId === callId,
      ),
    );
}

export function turnEvents(
  before: ConversationView,
  after: ConversationView,
): TurnEvent[] {
  const result: TurnEvent[] = [];
  const old = live(before);
  const now = live(after);
  const active = !!now.compactions?.length;
  if (active !== !!old.compactions?.length)
    result.push({ type: 'compressing', active });
  const lastId = before.entries.at(-1)?.id ?? 0;
  for (const entry of after.entries) {
    if (entry.id <= lastId) continue;
    if (entry.kind === 'pi.compaction')
      result.push({ type: 'compressed', entry });
    const message = entry.model?.[0];
    if (message?.role === 'assistant')
      result.push({ type: 'message_end', entry });
  }
  const earlier = old.generation?.message;
  const partial = now.generation?.message;
  if (
    partial &&
    (!earlier ||
      old.run?.taskId !== now.run?.taskId ||
      earlier.timestamp !== partial.timestamp)
  ) {
    result.push({ type: 'message_start', message: partial });
  } else if (partial && earlier && partial !== earlier) {
    result.push({
      type: 'message_update',
      changes: [{ type: 'message', message: partial }],
    });
  }
  if (
    now.generation?.retry &&
    now.generation.retry.at !== old.generation?.retry?.at
  ) {
    result.push({ type: 'auto_retry_start', attempt: now.generation.attempt });
  }
  const oldSlots = [...(old.tools ?? []), ...(old.nestedTools ?? [])];
  const newSlots = [...(now.tools ?? []), ...(now.nestedTools ?? [])];
  const completions: TurnEvent[] = [];
  const prior = new Map(oldSlots.map((slot) => [slot.callId, slot]));
  for (const slot of newSlots) {
    const previous = prior.get(slot.callId);
    if (
      slot.status !== 'pending' &&
      (!previous || previous.status === 'pending')
    ) {
      const call =
        toolCall(after, slot.callId) ?? toolCall(before, slot.callId);
      result.push({
        type: 'tool_execution_start',
        toolCallId: slot.callId,
        toolName: slot.name,
        args: 'arguments' in slot ? slot.arguments : call?.arguments,
      });
    }
    if (slot.status === 'done' && previous?.status !== 'done') {
      completions.push({
        type: 'tool_execution_end',
        toolCallId: slot.callId,
        toolName: slot.name,
        entry: toolResult(after, slot.callId),
        result: 'summary' in slot ? slot.summary : undefined,
      });
    }
    prior.delete(slot.callId);
  }
  for (const slot of prior.values()) {
    if (slot.status === 'done') continue;
    completions.push({
      type: 'tool_execution_end',
      toolCallId: slot.callId,
      toolName: slot.name,
      entry: toolResult(after, slot.callId),
      result: 'summary' in slot ? slot.summary : undefined,
    });
  }
  for (const entry of after.entries) {
    if (entry.id <= lastId) continue;
    const message = entry.model?.[0];
    if (message?.role !== 'toolResult') continue;
    const callId = message.toolCallId;
    if (
      prior.has(callId) ||
      oldSlots.some((slot) => slot.callId === callId) ||
      newSlots.some((slot) => slot.callId === callId)
    )
      continue;
    const call = toolCall(after, callId) ?? toolCall(before, callId);
    if (!call) continue;
    result.push({
      type: 'tool_execution_start',
      toolCallId: callId,
      toolName: call.name,
      args: call.arguments,
    });
    completions.push({
      type: 'tool_execution_end',
      toolCallId: callId,
      toolName: call.name,
      entry,
    });
  }
  result.push(...completions);
  if (old.run && !now.run) result.push({ type: 'run_end' });
  return result;
}

export function resetNote(reason: SandboxGoneReason): string {
  return `[Crew: this thread's worker was deleted (${reason}) since your last turn. The next tool call starts a fresh checkout at /workspace; uncommitted work from earlier turns is gone.]`;
}

export function providerErrorKind(routed: string): ProviderErrorKind {
  const message = fallbackError(routed) ?? routed;
  if (
    /usage.?limit|available balance|insufficient_quota|quota|billing|budget/i.test(
      message,
    )
  ) {
    return 'limit';
  }
  if (
    /\b40[13]\b|unauthori[sz]ed|forbidden|api.?key|Provider is not configured|signed in to ChatGPT|ChatGPT sign-in/i.test(
      message,
    )
  ) {
    return 'auth';
  }
  if (/timed? ?out|timeout/i.test(message)) return 'timeout';
  return 'other';
}

function explain(error: unknown): string {
  const cause =
    error instanceof HarnessFault && error.cause !== undefined
      ? error.cause
      : error;
  return redact(storeError(cause));
}

function errorResult(error: string, turn?: Turn): PromptResult {
  return {
    stopReason: 'error',
    error: redact(error),
    firstTokenMs: turn?.translator.firstTokenMs ?? null,
    costUsd: turn?.translator.costUsd ?? null,
  };
}

class ClosedUnderTurn extends Error {
  override readonly name = 'ClosedUnderTurn';
}

export class PiBrain implements Brain {
  private readonly threads = new Map<string, ThreadBrain>();
  private readonly keyLocks = new Map<string, Promise<void>>();
  private readonly writes = new Map<string, Set<Promise<void>>>();
  private readonly baseTools: readonly BridgedTool[];
  private readonly clock: Clock;
  private readonly metrics: Instruments;
  private readonly timeouts: BrainTimeouts;
  private quarantines: number[] = [];
  private draining = false;

  constructor(private readonly deps: PiBrainDeps) {
    this.clock = deps.clock ?? systemClock;
    this.metrics = deps.metrics ?? lazyInstruments();
    this.timeouts = {
      open: OPEN_TIMEOUT_MS,
      harnessClose: HARNESS_CLOSE_MS,
      timeoutGrace: TIMEOUT_GRACE_MS,
      stopGrace: STOP_GRACE_MS,
      discard: DISCARD_DEADLINE_MS,
      abandonClose: ABANDON_CLOSE_MS,
      mcpBootWait: MCP_BOOT_WAIT_MS,
      forgetWait: FORGET_WAIT_MS,
      ...deps.timeouts,
    };
    this.baseTools = [
      { ...createReadTool(), replay: 'safe' },
      createWriteTool(),
      createEditTool(),
      createBashTool(),
    ];
    deps.mcp?.onChange(() => {
      for (const tb of this.threads.values()) {
        this.installExtensions(tb.registry, tb.profile, tb.row);
      }
    });
    deps.setup.router?.onRoute((event) => this.routed(event));
  }

  async open(row: ThreadRow): Promise<BrainSession> {
    if (!this.deps.db.up()) {
      throw new BrainUnavailable('mate-db is not up yet');
    }
    const opening = this.withKey(row.key, () => this.openLocked(row));
    const late = await this.within(opening, this.timeouts.open);
    if (late === 'late') {
      this.metrics.storeFailed('open');
      throw new BrainUnavailable(
        `opening the session took over ${this.timeouts.open / 1000}s`,
      );
    }
    const session = late.value;
    const queued = row.queued;
    if (!queued?.length) return session;
    const steered = await this.opened(session).harness.commit(async (tx) => {
      const ids: string[] = [];
      for (const { message } of queued) {
        if (
          await tx.submissionByRequest(
            ROOT_CONVERSATION_ID,
            `web-steer:${message.id}`,
          )
        )
          ids.push(message.id);
      }
      return ids;
    }, CTX);
    return { ...session, steered };
  }

  async prompt(
    session: BrainSession,
    text: string,
    sink: PromptSink,
    context: TurnContext,
  ): Promise<PromptResult> {
    const tb = this.opened(session);
    if (tb.turn) return errorResult('a turn is already running here');
    return this.run(tb, sink, context, async (turn) => {
      const refused = await this.ready(tb);
      if (refused) return refused;
      if (turn.abandoned) throw new ClosedUnderTurn();
      const before = tb.declaredProfile;
      this.refreshAgent(tb, context.asker);
      if (before !== tb.declaredProfile)
        return errorResult('Chat permissions changed. Retry this turn.');
      let profile = tb.profile;
      if (context.model) {
        const { setup } = this.deps;
        const slash = context.model.indexOf('/');
        const selected = setup.direct.getModel(
          context.model.slice(0, slash),
          context.model.slice(slash + 1),
        );
        if (
          tb.ref.channel !== 'web' ||
          !selected ||
          !(this.deps.webModels ?? webModels(setup)).includes(context.model)
        ) {
          return errorResult('This model is not available.');
        }
        profile = {
          ...profile,
          model: selected,
          thinking: clampThinkingLevel(selected, profile.thinking),
        };
      }
      if (tb.ref.channel === 'web') {
        if (context.effort)
          profile = {
            ...profile,
            thinking: clampThinkingLevel(profile.model, context.effort),
          };
        await this.configureProfile(tb, profile);
      }
      turn.delegationProfile = profile;
      const images = context.images ?? (context.image ? [context.image] : []);
      if (images.length && !profile.model.input.includes('image')) {
        return errorResult(
          'This chat model cannot read images. Open a new chat with an image-capable model.',
        );
      }
      const reset = session.resumed ? tb.workspaceReset : null;
      const said = text.trim()
        ? text
        : images.length
          ? images.length === 1
            ? 'Please look at the attached image.'
            : 'Please look at the attached images.'
          : NO_TEXT;
      const input = reset ? `${resetNote(reset)}\n\n${said}` : said;
      this.refreshAgent(tb, context.asker);
      if (before !== tb.declaredProfile)
        return errorResult('Chat permissions changed. Retry this turn.');
      turn.lease = tb.executor.beginTurn(
        {
          ...this.leaseOptions(turn),
          turnContext:
            turn.turnContext ??
            this.defaultTurnContext(tb.profile.profile, tb.row, context.asker),
        },
        tb.profile.profile,
      );
      const admitted = await this.admit(
        tb,
        turn,
        images.length ? [{ type: 'text', text: input }, ...images] : input,
        profile,
        context.wake ? 'mate.wake' : undefined,
      );
      if (typeof admitted !== 'number') return admitted;
      if (tb.workspaceReset) {
        tb.workspaceReset = null;
        this.write(tb.key, { workspaceReset: null });
      }
      return await this.drive(tb, turn, admitted);
    });
  }

  async resume(
    session: BrainSession,
    sink: PromptSink,
    context: TurnContext,
  ): Promise<PromptResult> {
    const tb = this.opened(session);
    if (tb.turn) return errorResult('a turn is already running here');
    return this.run(tb, sink, context, async (turn) => {
      if (this.deps.mcp) {
        await this.deps.mcp.ready(this.timeouts.mcpBootWait);
      }
      const before = tb.declaredProfile;
      this.refreshAgent(tb, context.asker);
      if (before !== tb.declaredProfile)
        return errorResult('Chat permissions changed. Retry this turn.');
      const open = tb.interrupted ? tb.open : null;
      if (!open) return { stopReason: 'end_turn' };
      const reset = tb.workspaceReset;
      if (reset) {
        if (!(await this.discardOpen(tb))) return errorResult(RECOVERING);
        if (turn.abandoned) throw new ClosedUnderTurn();
        await this.configureProfile(tb);
      }
      for (const call of reset ? [] : open.calls) {
        turn.translator.seed(call.id, call.name, call.args);
      }
      if (turn.abandoned) throw new ClosedUnderTurn();
      turn.lease = tb.executor.beginTurn(
        {
          ...this.leaseOptions(turn),
          turnContext:
            turn.turnContext ??
            this.defaultTurnContext(tb.profile.profile, tb.row, context.asker),
        },
        tb.profile.profile,
      );
      await turn.lease.warm();
      if (reset) {
        const input = `${resetNote(reset)}

Continue only the interrupted request from the saved conversation. Check the actual state and results of any interrupted actions before making changes. Never repeat an action with uncertain effects. If the request or outcome cannot be verified, pause and ask for clarification.`;
        const admitted = await this.admit(
          tb,
          turn,
          input,
          tb.profile,
          'mate.resume',
        );
        if (typeof admitted !== 'number') return admitted;
        tb.workspaceReset = null;
        this.write(tb.key, { workspaceReset: null });
        return this.drive(tb, turn, admitted);
      }
      tb.interrupted = null;
      turn.live = true;
      turn.resuming = true;
      const result = await this.drive(tb, turn, open.submission);
      if (result.stopReason === 'end_turn') await this.configureProfile(tb);
      return result;
    });
  }

  async discard(session: BrainSession): Promise<void> {
    const tb = this.threads.get(session.key);
    if (!tb?.interrupted) return;
    try {
      if (!(await this.discardOpen(tb))) {
        this.deps.log.warn('the interrupted run would not stop in time', {
          key: tb.key,
        });
      }
    } catch (error) {
      await this.fault(tb, error);
    }
  }

  async cancel(session: BrainSession): Promise<boolean> {
    const tb = this.threads.get(session.key);
    if (!tb) return false;
    const turn = tb.turn;
    if (!turn) {
      const reg = await tb.harness.snapshot(SubagentRegistryDoc, CTX);
      if (
        this.threads.get(session.key) !== tb ||
        tb.turn ||
        !Object.values(reg?.items ?? {}).some(
          (item) => item.status === 'running',
        )
      )
        return false;
      this.abortRun(tb);
      return true;
    }
    turn.stopped = true;
    if (turn.submission !== null) this.stop(tb, turn);
    else turn.cancelRequested = true;
    return true;
  }

  async release(ref: ThreadRef, reason: TeardownReason): Promise<void> {
    await this.withKey(threadKey(ref), () =>
      this.releaseLocked(ref, reason),
    ).catch((error) =>
      this.deps.log.warn('release failed', {
        key: threadKey(ref),
        error: plain(error),
      }),
    );
  }

  async releaseHarness(ref: ThreadRef): Promise<void> {
    const key = threadKey(ref);
    await this.withKey(key, async () => {
      const tb = this.threads.get(key);
      if (!tb) return;
      this.threads.delete(key);
      await this.cleanupSubagentResources(tb);
      await this.within(
        tb.harness.close(CTX).catch(() => {}),
        this.timeouts.harnessClose,
      );
    }).catch((error) =>
      this.deps.log.warn('releaseHarness failed', {
        key,
        error: plain(error),
      }),
    );
  }

  async forget(ref: ThreadRef): Promise<void> {
    const { store, sessions, log } = this.deps;
    const key = threadKey(ref);
    const running = this.threads.get(key)?.turn;
    if (running) {
      void this.cancel({ key, ref, resumed: false, interrupted: null });
      await this.within(running.done, this.timeouts.forgetWait);
    }
    await this.withKey(key, async () => {
      const known = this.threads.get(key)?.row;
      const row = (await store.get(key).catch(() => undefined)) ?? known;
      await this.releaseLocked(ref, 'thread-deleted');
      const ids = row ? [row.sessionId, ...row.quarantined] : [key];
      for (const id of new Set(ids)) {
        await sessions.delete(id).catch((error) =>
          log.warn('a session could not be deleted', {
            key,
            sessionId: id,
            error: plain(error),
          }),
        );
      }
      await this.deps.executor.deleteThreadSnapshots?.(key).catch((error) =>
        log.warn('thread snapshots could not be deleted', {
          key,
          error: plain(error),
        }),
      );
    }).catch((error) =>
      log.warn('forget failed', { key, error: plain(error) }),
    );
  }

  async abandon(): Promise<void> {
    this.draining = true;
    const running = [...this.threads.values()].flatMap((tb) =>
      tb.turn ? [{ tb, turn: tb.turn }] : [],
    );
    await Promise.all(
      running.map(async ({ tb, turn }) => {
        turn.abandoned = true;
        turn.translator.stop();
        await this.cleanupSubagentResources(tb);
        await this.within(
          tb.harness.close(CTX).catch(() => {}),
          this.timeouts.abandonClose,
        );
        await turn.lease?.abandon();
      }),
    );
  }

  async sweep(before: number): Promise<void> {
    const { store, sessions, log } = this.deps;
    let rows: ThreadRow[];
    try {
      rows = await store.closedBefore(
        before,
        SWEEP_BATCH,
        sweepable(
          new Map(
            [...this.deps.profiles].map(([id, entry]) => [id, entry.profile]),
          ),
          this.deps.defaultProfile?.(),
        ),
      );
    } catch (error) {
      log.warn('the retention sweep could not list threads', {
        error: plain(error),
      });
      return;
    }
    for (const row of rows) {
      await this.withKey(row.key, async () => {
        if (this.threads.has(row.key)) return;
        const deleted = await store.deleteClosed(row.key, before);
        if (!deleted) return;
        for (const id of new Set([deleted.sessionId, ...deleted.quarantined])) {
          await sessions.delete(id);
        }
        await this.deps.executor
          .deleteThreadSnapshots?.(row.key)
          .catch(() => {});
        log.info('retention deleted a thread', {
          key: row.key,
          sessions: 1 + deleted.quarantined.length,
        });
      }).catch((error) =>
        log.warn('retention could not delete a thread', {
          key: row.key,
          error: plain(error),
        }),
      );
    }
  }

  private opened(session: BrainSession): ThreadBrain {
    if (this.draining) throw new TurnAbandoned('Crew is shutting down');
    const tb = this.threads.get(session.key);
    if (!tb) throw new BrainUnavailable('the thread is not open');
    return tb;
  }

  private async run(
    tb: ThreadBrain,
    sink: PromptSink,
    context: TurnContext,
    body: (turn: Turn) => Promise<PromptResult>,
  ): Promise<PromptResult> {
    this.refreshAgent(tb, context.asker);
    if (
      tb.profile.profile.team &&
      context.turnContext &&
      context.turnContext.identity.agentId !==
        tb.profile.profile.team.coordinator
    )
      throw new BrainUnavailable('Team coordinator changed. Retry this turn.');
    if (this.deps.resolvePerson) {
      const id = this.deps.activePerson?.(tb.ref.channel, context.asker);
      const person = id && this.deps.resolvePerson(id);
      context = {
        ...context,
        turnContext: buildThreadTurnContext(
          { profile: tb.profile.profile, row: tb.row },
          id ? (this.deps.personLogin?.(id) ?? null) : null,
          person ? person.name : null,
          this.deps.identityDomain,
          tb.profile.profile.team
            ? context.turnContext?.identity.displayName
            : undefined,
        ),
      };
    }
    const active = tb.declaredProfile;
    const turn = this.startTurn(tb, sink, context);
    turn.rex = context.rex;
    if (!context.rex) turn.steer = context.steer;
    const actor = this.deps.activePerson?.(tb.ref.channel, context.asker);
    const access = actor ? this.deps.accessSignal?.(actor) : undefined;
    const revoke = () => {
      if (tb.turn === turn)
        void this.cancel({
          key: tb.row.key,
          ref: tb.ref,
          resumed: false,
          interrupted: null,
        });
    };
    access?.addEventListener('abort', revoke, { once: true });
    let result: PromptResult | null = null;
    try {
      const personal = tb.profile.profile.personalChat;
      const direct =
        personal &&
        context.directPersonal &&
        actor === context.asker &&
        tb.ref.channel === 'web' &&
        (await this.privateAudience(tb.row, context.asker));
      if (personal && (tb.ref.channel !== 'web' || direct)) {
        turn.personalPersona =
          (await this.deps.instructions?.persona(
            tb.ref.channel,
            context.asker,
          )) ?? null;
      }
      if (active.team) {
        if (!this.deps.teams)
          throw new BrainUnavailable('Team memory unavailable');
        turn.teamMemory = await this.deps.teams.readMemory(active.team.id);
      } else if (this.deps.scopedMemory) {
        const personId = direct ? actor : undefined;
        try {
          const memory = await readTurnMemory(
            this.deps.scopedMemory,
            {
              ...(tb.profile.profile.personalChat
                ? {}
                : { agentId: tb.row.profile }),
              ...(personId ? { personId } : {}),
            },
            (record) => {
              turn.recordMemory = record;
            },
          );
          turn.agentMemory = memory.agent;
          turn.userMemory = memory.privateUser;
          turn.memoryChecked = personId === context.asker;
        } catch {
          this.deps.log.warn('Scoped turn memory unavailable');
        }
      }
      this.refreshAgent(tb, context.asker);
      if (tb.declaredProfile !== active)
        throw new BrainUnavailable(
          'Chat permissions changed. Retry this turn.',
        );
      result = await body(turn);
    } catch (error) {
      result = await this.failed(tb, turn, error);
    } finally {
      access?.removeEventListener('abort', revoke);
      await this.endTurn(tb, turn, result);
    }
    const notice = turn.translator.fellBack
      ? (this.deps.setup.router?.claimNotice() ?? null)
      : null;
    return notice ? { ...result, notice } : result;
  }

  private routed(event: RouteEvent): void {
    if (!event.sessionId) return;
    for (const tb of this.threads.values()) {
      if (
        tb.row.sessionId !== event.sessionId &&
        !event.sessionId.startsWith(`${tb.row.sessionId}:sub:`)
      ) {
        continue;
      }
      tb.turn?.translator.routed(event, event.sessionId === tb.row.sessionId);
      return;
    }
  }

  private async privateAudience(row: ThreadRow, asker: string) {
    if (!this.deps.members || row.person !== asker) return false;
    try {
      const [current, members] = await Promise.all([
        this.deps.store.get(row.key),
        this.deps.members.listForThread(row.key),
      ]);
      return (
        current?.person === asker &&
        current.ref.channel === 'web' &&
        current.sessionId === row.sessionId &&
        current.profile === row.profile &&
        !current.automationId &&
        !current.automationOrigin &&
        !current.archived &&
        !current.spaceId &&
        !current.turn?.team &&
        (current.visibility ?? 'private') === 'private' &&
        members.every((m) => m.personId === asker)
      );
    } catch {
      return false;
    }
  }

  private startTurn(
    tb: ThreadBrain,
    sink: PromptSink,
    { asker, turnContext, requester, crewOwner }: TurnContext,
  ): Turn {
    let resolve = () => {};
    const done = new Promise<void>((settle) => {
      resolve = settle;
    });
    let cut = (_: CutOff) => {};
    const cutOff = new Promise<CutOff>((settle) => {
      cut = settle;
    });
    let poison = (_: unknown) => {};
    const poisoned = new Promise<never>((_, reject) => {
      poison = reject;
    });
    poisoned.catch(() => {});
    const turn: Turn = {
      ...(crewOwner ? { crewOwner } : {}),
      asker,
      ...(turnContext ? { turnContext } : {}),
      ...(requester ? { requester } : {}),
      personalPersona: null,
      translator: new TurnTranslator(
        sink,
        this.clock,
        this.metrics,
        this.deps.retry?.maxRetries ?? DEFAULT_RETRY_POLICY.maxRetries,
        tb.profile.profile.id,
        tb.ref.channel === 'web'
          ? (provider, id) =>
              this.deps.setup.direct.getModel(provider, id)?.contextWindow
          : undefined,
      ),
      leaseStop: new AbortController(),
      lease: null,
      submission: null,
      live: false,
      poisoned,
      poison,
      cancelRequested: false,
      stopped: false,
      timedOut: false,
      abandoned: false,
      cutOff,
      cut,
      grace: null,
      done,
      resolve,
    };
    tb.turn = turn;
    return turn;
  }

  private leaseOptions(turn: Turn) {
    return {
      onEvent: (event: Parameters<TurnTranslator['lease']>[0]) =>
        turn.translator.lease(event),
      signal: turn.leaseStop.signal,
    };
  }

  private async endTurn(
    tb: ThreadBrain,
    turn: Turn,
    result: PromptResult | null,
  ): Promise<void> {
    turn.leaseStop.abort();
    await this.closeEphemerals(tb);
    if (!turn.abandoned) {
      const summary = turn.lease ? await turn.lease.finish() : null;
      const failed = result?.stopReason === 'error';
      const { translator } = turn;
      this.deps.meter?.record({
        thread: tb.key,
        profile: tb.profile.profile.id,
        model: translator.model,
        stopReason: result?.stopReason ?? 'none',
        startedAt: translator.started,
        durationMs: this.clock.now() - translator.started,
        firstTokenMs: translator.firstTokenMs,
        sandbox: summary?.sandbox ?? null,
        source: summary?.source ?? null,
        meter: summary?.meter ?? null,
        tokens: { ...translator.tokens },
        costUsd: translator.costUsd,
        tools: translator.toolCount,
        activity: translator.activity.snapshot(),
      });
      this.deps.log[failed ? 'warn' : 'info']('turn ended', {
        key: tb.key,
        stopReason: result?.stopReason ?? null,
        error: result?.error ?? null,
        firstTokenMs: turn.translator.firstTokenMs,
        sandbox: summary?.sandbox ?? null,
        source: summary?.source ?? null,
        stamped: summary?.stamped ?? false,
        tools: turn.translator.toolCount,
        costUsd: turn.translator.costUsd,
        route: turn.translator.route,
      });
      turn.translator.end();
    }
    if (tb.turn === turn) tb.turn = null;
    if (turn.grace) this.clock.cancel(turn.grace);
    turn.resolve();
  }

  private async ready(tb: ThreadBrain): Promise<PromptResult | null> {
    if (tb.broken) {
      if (tb.closing && !tb.closed) return errorResult(RECOVERING);
      const setAside = tb.faults >= FAULT_LIMIT;
      await this.withKey(tb.key, () => this.openLocked(tb.row));
      if (setAside) return { ...errorResult(SET_ASIDE), reset: true };
      if (tb.interrupted && !(await this.discardOpen(tb))) {
        return errorResult(RECOVERING);
      }
    }
    return null;
  }

  private async admit(
    tb: ThreadBrain,
    turn: Turn,
    input: UserInput,
    profile: BrainProfile,
    kind?: 'mate.wake' | 'mate.resume',
  ): Promise<SubmissionId | PromptResult> {
    for (let attempt = 0; ; attempt++) {
      turn.live = true;
      try {
        const submission = await this.pi(() =>
          tb.root.submit(
            {
              type: 'input',
              content: input,
              whenBusy: 'reject',
              ...(kind && { entry: { kind } }),
            },
            CTX,
          ),
        );
        return submission.id;
      } catch (error) {
        if (!(error instanceof ConversationBusy)) throw error;
      }
      turn.live = false;
      tb.interrupted = {
        operationId: String(tb.open?.submission ?? ''),
        startedAt: this.clock.now(),
      };
      if (attempt > 0 || !(await this.discardOpen(tb))) {
        return errorResult(RECOVERING);
      }
      await this.configureProfile(tb, profile);
    }
  }

  private declaredProfile(row: ThreadRow): BrainProfile | undefined {
    const declared = this.deps.profiles.get(row.profile);
    if (!declared?.profile.personalChat || row.automationId) return declared;
    const person = row.person
      ? this.deps.resolvePerson?.(row.person)
      : undefined;
    const profiles = new Map(
      [...this.deps.profiles].map(([id, entry]) => [id, entry.profile]),
    );
    const profile = personalChatFor(person, profiles);
    return profile ? { ...declared, profile } : undefined;
  }

  private refreshAgent(tb: ThreadBrain, asker: string): void {
    const declared =
      tb.turn && tb.declaredProfile.team
        ? tb.profile
        : this.declaredProfile(tb.row);
    if (!declared)
      throw new BrainUnavailable('Chat permissions are unavailable');
    const personId = this.deps.activePerson?.(tb.ref.channel, asker);
    const person = personId ? this.deps.resolvePerson?.(personId) : undefined;
    if (
      declared.profile.personalChat &&
      !tb.row.automationId &&
      (!person || person.id !== tb.row.person)
    ) {
      throw new BrainUnavailable('Personal chat can run only for its owner');
    }
    if (
      this.deps.resolvePerson &&
      (declared.profile.mode === 'interactive' || tb.row.automationId)
    ) {
      const ceiling = person && this.deps.profiles.get(person.profile)?.profile;
      const active = this.activeTeamProfile(tb.row);
      const live = active
        ? this.deps.profiles.get(tb.row.profile)?.profile
        : declared.profile;
      if (
        !canRunThreadProfile(
          person,
          live,
          ceiling,
          active,
          !!tb.row.automationId,
        )
      )
        throw new BrainUnavailable('Chat exceeds your current permissions');
    }
    if (
      declared.prompts === tb.profile.prompts &&
      declared.profile === tb.declaredProfile
    )
      return;
    tb.declaredProfile = declared.profile;
    if (tb.profile.profile.workspace?.key !== declared.profile.workspace?.key) {
      tb.workspaceReset = 'lost';
    }
    tb.profile = {
      ...(declared.profile.team && !tb.row.model ? declared : tb.profile),
      prompts: declared.prompts,
      profile: runProfile(declared.profile, tb.row.automationId),
    };
    this.installExtensions(tb.registry, tb.profile, tb.row);
  }

  private async configureProfile(
    tb: ThreadBrain,
    profile = tb.profile,
  ): Promise<void> {
    const model = {
      provider: profile.model.provider,
      modelId: profile.model.id,
    };
    const agent = await this.pi(() => tb.root.agent(CTX));
    if (
      agent.model?.provider !== model.provider ||
      agent.model.modelId !== model.modelId ||
      agent.thinkingLevel !== profile.thinking
    ) {
      await this.pi(() =>
        tb.root.configure({ model, thinkingLevel: profile.thinking }, CTX),
      );
    }
  }

  private async pi<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ConversationBusy) throw error;
      if (isClosed(error)) throw new ClosedUnderTurn(plain(error));
      throw new HarnessFault(error);
    }
  }

  private async drive(
    tb: ThreadBrain,
    turn: Turn,
    id: SubmissionId,
  ): Promise<PromptResult> {
    turn.submission = id;
    if (turn.cancelRequested) this.stop(tb, turn);
    const ms = tb.profile.turnTimeoutMs;
    const minutes = ms / 60_000;
    const timeout = this.clock.after(ms, () => {
      turn.timedOut = true;
      this.abortRun(tb);
      this.giveUp(turn, 'expired', this.timeouts.timeoutGrace);
    });
    const { context, cancel } = withCancel(CTX);
    try {
      const settling = this.pi(async () => {
        const submission = await tb.harness.submission(id, CTX);
        if (!submission) throw new Error(`pi lost submission ${id}`);
        const outcome = await submission.wait(CTX);
        if (outcome.status === 'done' && !turn.stopped && !turn.timedOut)
          await waitForTurnAssignments(tb.harness, context);
        return outcome;
      });
      settling.catch(() => {});
      const settled = await Promise.race([
        settling,
        turn.cutOff,
        turn.poisoned,
      ]);
      if (settled === 'expired' || settled === 'stopped') {
        if (turn.abandoned) throw new ClosedUnderTurn();
        this.deps.log.warn('the run would not settle; closing its harness', {
          key: tb.key,
          after: settled,
        });
        await this.closeBroken(tb);
        return settled === 'expired'
          ? errorResult(`turn ran past ${minutes} min`, turn)
          : {
              stopReason: 'cancelled',
              firstTokenMs: turn.translator.firstTokenMs,
              costUsd: turn.translator.costUsd,
            };
      }
      tb.faults = 0;
      if (settled.status === 'done') {
        if (turn.timedOut)
          return errorResult(`turn ran past ${minutes} min`, turn);
        if (turn.stopped)
          return {
            stopReason: 'cancelled',
            firstTokenMs: turn.translator.firstTokenMs,
            costUsd: turn.translator.costUsd,
          };
      }
      return this.outcome(turn, settled, minutes);
    } finally {
      cancel();
      this.clock.cancel(timeout);
    }
  }

  private stop(tb: ThreadBrain, turn: Turn): void {
    this.abortRun(tb);
    this.giveUp(turn, 'stopped', this.timeouts.stopGrace);
  }

  private giveUp(turn: Turn, why: CutOff, ms: number): void {
    turn.grace ??= this.clock.after(ms, () => turn.cut(why));
  }

  private outcome(
    turn: Turn,
    settled: SettledSubmissionRecord,
    minutes: number,
  ): PromptResult {
    const result = {
      firstTokenMs: turn.translator.firstTokenMs,
      costUsd: turn.translator.costUsd,
    };
    if (settled.status === 'done') return { stopReason: 'end_turn', ...result };
    const detail =
      typeof settled.detail === 'string' && settled.detail
        ? settled.detail
        : null;
    switch (settled.reason) {
      case 'aborted':
        return turn.timedOut
          ? {
              ...result,
              stopReason: 'error',
              error: `turn ran past ${minutes} min`,
            }
          : { stopReason: 'cancelled', ...result };
      case 'model_error': {
        const message = detail ?? 'the run failed';
        this.metrics.providerError(providerErrorKind(message));
        return { ...result, stopReason: 'error', error: redact(message) };
      }
      default:
        return {
          ...result,
          stopReason: 'error',
          error: redact(
            `the run ended unanswered (${settled.reason})${detail ? `: ${detail}` : ''}`,
          ),
        };
    }
  }

  private async failed(
    tb: ThreadBrain,
    turn: Turn,
    error: unknown,
  ): Promise<PromptResult> {
    if (error instanceof BrainUnavailable) throw error;
    const closed = error instanceof ClosedUnderTurn;
    if (closed && turn.abandoned) {
      throw new TurnAbandoned('Crew is shutting down');
    }
    if (!(closed || error instanceof HarnessFault)) {
      this.deps.log.error('the turn hit a bug in Crew', {
        key: tb.key,
        error: plain(error),
      });
      return errorResult(`the turn failed: ${plain(error)}`, turn);
    }
    await this.fault(tb, error);
    return errorResult(
      `Crew lost its session state mid-turn: ${explain(error)}`,
      turn,
    );
  }

  private async fault(tb: ThreadBrain, error: unknown): Promise<void> {
    tb.faults += 1;
    this.metrics.storeFailed('fault');
    this.deps.log.error('the harness faulted', {
      key: tb.key,
      faults: tb.faults,
      error: plain(error),
      cause: explain(error),
    });
    await this.closeBroken(tb);
  }

  private async closeBroken(tb: ThreadBrain): Promise<void> {
    await this.within(this.closeHarness(tb), this.timeouts.harnessClose);
  }

  private closeHarness(tb: ThreadBrain): Promise<void> {
    tb.broken = true;
    if (!tb.closing) {
      tb.closed = false;
      const harness = tb.harness;
      tb.closing = this.cleanupSubagentResources(tb)
        .catch(() => {})
        .then(() => harness.close(CTX))
        .catch(() => {})
        .finally(() => {
          if (tb.harness === harness) tb.closed = true;
        });
    }
    return tb.closing;
  }

  private abortRun(tb: ThreadBrain): void {
    void tb.root.abort(CTX, { background: true }).catch((error) =>
      this.deps.log.warn('the run could not be aborted', {
        key: tb.key,
        error: plain(error),
      }),
    );
  }

  private async discardOpen(tb: ThreadBrain): Promise<boolean> {
    const deadline = this.timeouts.discard;
    const abort = (ctx: Context) => this.pi(() => tb.root.abort(ctx));
    if ((await this.bounded(abort, deadline)) === 'late') {
      this.deps.log.info(
        'the abort ran past its deadline; waiting for the run',
        { key: tb.key },
      );
      const idle = (ctx: Context) => this.pi(() => tb.root.waitForIdle(ctx));
      if ((await this.bounded(idle, deadline)) === 'late') return false;
    }
    tb.interrupted = null;
    tb.open = null;
    return true;
  }

  private async bounded(
    work: (ctx: Context) => Promise<unknown>,
    ms: number,
  ): Promise<'done' | 'late'> {
    const { context, cancel } = withCancel(CTX);
    const timer = this.clock.after(ms, () => cancel(new Error('deadline')));
    try {
      await work(context);
      return 'done';
    } catch (error) {
      if (context.abortSignal?.aborted) return 'late';
      throw error;
    } finally {
      this.clock.cancel(timer);
    }
  }

  private async openLocked(row: ThreadRow): Promise<BrainSession> {
    const existing = this.threads.get(row.key);
    if (existing && !existing.broken) return this.sessionOf(existing);
    let current = existing?.row ?? row;
    if (existing) {
      await this.closeHarness(existing);
      if (existing.faults >= FAULT_LIMIT) {
        current = await this.quarantine(current, 'faults in a row');
        existing.faults = 0;
      }
    }
    try {
      return await this.attach(current);
    } catch (error) {
      throw this.unavailable(current, error);
    }
  }

  private sessionOf(tb: ThreadBrain): BrainSession {
    return {
      key: tb.key,
      ref: tb.ref,
      resumed: tb.resumed,
      interrupted: tb.interrupted,
    };
  }

  private unavailable(row: ThreadRow, error: unknown): BrainUnavailable {
    if (error instanceof BrainUnavailable) return error;
    this.metrics.storeFailed('open');
    const level = isStoreUnavailable(error) ? 'warn' : 'error';
    this.deps.log[level]('the session could not be opened', {
      key: row.key,
      sessionId: row.sessionId,
      error: plain(error),
      cause: explain(error),
    });
    return new BrainUnavailable(
      `the session could not be opened: ${explain(error)}`,
      { cause: error },
    );
  }

  private async quarantine(row: ThreadRow, why: string): Promise<ThreadRow> {
    const now = this.clock.now();
    this.quarantines = this.quarantines.filter(
      (at) => now - at < QUARANTINE_WINDOW_MS,
    );
    if (this.quarantines.length >= QUARANTINE_LIMIT) {
      this.deps.log.error(
        'too many sessions set aside this hour; refusing to set aside another',
        { key: row.key, sessionId: row.sessionId },
      );
      throw new BrainUnavailable('the session store looks broken');
    }
    this.quarantines.push(now);
    const sessionId = `${row.key}~${row.quarantined.length + 1}`;
    const quarantined = [...row.quarantined, row.sessionId];
    try {
      await this.deps.store.patch(row.key, { sessionId, quarantined });
    } catch (error) {
      const at = this.quarantines.indexOf(now);
      if (at >= 0) this.quarantines.splice(at, 1);
      throw this.unavailable(row, error);
    }
    this.metrics.storeFailed('quarantine');
    this.deps.log.error('a session was set aside', {
      key: row.key,
      from: row.sessionId,
      to: sessionId,
      why,
    });
    const fresh = { ...row, sessionId, quarantined };
    const tb = this.threads.get(row.key);
    if (tb) tb.row = fresh;
    return fresh;
  }

  private async attach(saved: ThreadRow): Promise<BrainSession> {
    const { setup, sessions } = this.deps;
    const retired = opencodeRetired(setup);
    const row =
      saved.ref.channel === 'web' && retired
        ? { ...saved, model: storedModel(saved.model, retired) }
        : saved;
    const declared = this.declaredProfile(row);
    if (!declared) {
      throw new BrainUnavailable(`profile ${row.profile} is not declared`);
    }
    const base = row.automationId
      ? { ...declared, profile: runProfile(declared.profile, row.automationId) }
      : declared;
    if (
      row.model &&
      (row.ref.channel !== 'web' ||
        !(this.deps.webModels ?? webModels(setup)).includes(row.model))
    ) {
      throw new BrainUnavailable('thread model is no longer available');
    }
    const selected =
      row.model &&
      setup.direct.getModel(
        row.model.slice(0, row.model.indexOf('/')),
        row.model.slice(row.model.indexOf('/') + 1),
      );
    const choice =
      selected &&
      profileModel(
        setup,
        'thread model',
        row.model!,
        clampThinkingLevel(selected, row.effort ?? base.thinking),
      );
    const profile = choice ? { ...base, ...choice } : base;
    const known = this.threads.get(row.key);
    const executor =
      known?.executor ??
      this.deps.executor.thread(row.ref, this.hooks(row.key), profile.profile);
    const registry = createRegistry();
    this.installExtensions(registry, profile, row);
    const storage = await sessions.open(row.sessionId);
    let harness: Harness | null = null;
    let rootProviderSessionId: string | null = null;
    try {
      const opened: Harness = await Harness.open(
        storage,
        {
          models: withSession(
            setup.models,
            row.sessionId,
            () => {
              const thread = this.threads.get(row.key);
              return thread?.row.sessionId === row.sessionId
                ? thread.turn?.privatePrompt
                : undefined;
            },
            () =>
              this.threads.get(row.key)?.rootProviderSessionId ??
              rootProviderSessionId,
            (id) => {
              rootProviderSessionId = id;
              const thread = this.threads.get(row.key);
              if (thread) thread.rootProviderSessionId = id;
            },
            (input) => {
              const thread = this.threads.get(row.key);
              const turn =
                thread?.row.sessionId === row.sessionId ? thread.turn : null;
              if (
                turn?.recordMemory &&
                turn.memoryPrompt &&
                input.messages.some(
                  (m) =>
                    m.role === 'system' &&
                    m.sections?.mate === turn.memoryPrompt,
                )
              ) {
                void turn.recordMemory().catch(() => {});
                turn.recordMemory = undefined;
              }
              if (turn && row.ref.channel === 'web') {
                const { sizes, inspector } = inspectInput(
                  input,
                  this.deps.mcp?.status?.() ?? [],
                  null,
                  turn.observation,
                );
                turn.translator.sizes = sizes;
                turn.translator.inspector = inspector;
              }
            },
            retired
              ? () => {
                  const thread = this.threads.get(row.key);
                  return thread?.row.sessionId === row.sessionId &&
                    thread.turn?.resuming
                    ? thread.profile.model
                    : undefined;
                }
              : undefined,
          ),
          registry,
          settings: {
            stream: { timeoutMs: PROVIDER_TIMEOUT_MS },
            compaction: { backgroundTokens: 8192 },
            ...(this.deps.retry ? { retry: this.deps.retry } : {}),
          },
          env: (target, context) =>
            this.resolveEnv(
              row,
              this.threads.get(row.key)?.profile.profile ?? profile.profile,
              executor,
              target,
              context,
            ),
          now: () => this.clock.now(),
          onReport: (error) => {
            if (harness) this.reported(row.key, harness, error);
          },
        },
        CTX,
      );
      harness = opened;
      const model = {
        provider: profile.model.provider,
        modelId: profile.model.id,
      };
      const root = await opened.root(CTX, {
        agent: { model, thinkingLevel: profile.thinking },
        init: async (tx, id) => {
          const providerState = await tx.doc(ProviderDoc, id);
          rootProviderSessionId = providerState.sessionId;
        },
      });
      if (rootProviderSessionId === null) {
        const providerState = await opened.snapshot(ProviderDoc, root.id, CTX);
        rootProviderSessionId = providerState?.sessionId ?? null;
      }
      const events = await root.watch(CTX);
      const open = openRun(events.value);
      if (!open) {
        const agent = await root.agent(CTX);
        if (
          agent.model?.provider !== model.provider ||
          agent.model.modelId !== model.modelId ||
          agent.thinkingLevel !== profile.thinking
        ) {
          await root.configure({ model, thinkingLevel: profile.thinking }, CTX);
        }
      }
      const fresh = {
        declaredProfile: declared.profile,
        row,
        profile,
        harness: opened,
        root,
        registry,
        events,
        rootProviderSessionId,
        publishedSubagents: new Map(),
        meteredChildren: new Map(),
        subagentRegistryWatch: null,
        attachingSubagentWatch: false,
        childWatches: known?.childWatches ?? new Map(),
        attachingChildWatches: known?.attachingChildWatches ?? new Set(),
        liveSubagentText: known?.liveSubagentText ?? new Map(),
        ephemerals: known?.ephemerals ?? new Map(),
        pendingEphemerals: known?.pendingEphemerals ?? new Map(),
        open,
        interrupted: open
          ? {
              operationId: String(open.submission),
              startedAt: lastAsked(events.value) ?? this.clock.now(),
            }
          : null,
        resumed: events.value.entries.length > 0,
        broken: false,
        closing: null,
        closed: false,
      };
      const tb: ThreadBrain = known
        ? Object.assign(known, fresh)
        : {
            key: row.key,
            ref: row.ref,
            executor,
            workspaceReset: row.workspaceReset,
            faults: 0,
            turn: null,
            ...fresh,
          };
      this.subscribe(row.key, opened, events);
      this.threads.set(row.key, tb);
      this.installExtensions(registry, profile, row);
      await this.ensureSubagentWatcher(tb);
      return this.sessionOf(tb);
    } catch (error) {
      if (harness) await harness.close(CTX).catch(() => {});
      throw new HarnessFault(error);
    }
  }

  private identityEmailForRow(profile: Profile, row: ThreadRow): string {
    const domain = this.deps.identityDomain ?? DEFAULT_IDENTITY_DOMAIN;
    if (row.automationId) {
      return automationEmail(
        {
          slug: row.automationSlug,
          name: row.topic?.title,
          id: row.automationId,
        },
        domain,
      );
    }
    return agentEmail(authorizationId(profile), domain);
  }

  private defaultTurnContext(
    profile: Profile,
    row: ThreadRow,
    _asker: string,
  ): TurnIdentityContext {
    const humanLogin = row.person ? this.deps.personLogin?.(row.person) : null;
    const email = this.identityEmailForRow(profile, row);
    return {
      identity: {
        kind: 'agent',
        email,
        displayName: profile.id,
        agentId: authorizationId(profile),
        ...(row.automationSlug ? { automationSlug: row.automationSlug } : {}),
        ...(humanLogin ? { createdByHuman: humanLogin } : {}),
      },
      ...(profile.githubPolicy ? { githubPolicy: profile.githubPolicy } : {}),
      ...(profile.siteAccess ? { siteAccess: profile.siteAccess } : {}),
      ...(profile.enginePolicy ? { enginePolicy: profile.enginePolicy } : {}),
    };
  }

  previewTools(
    profile: Profile,
    channel: ThreadRef['channel'],
    person: string,
  ): string[] {
    const ref = { channel, chat: 'preview', thread: 'preview' };
    const active =
      this.deps.profiles.get(profile.id) ??
      this.deps.profiles.values().next().value;
    if (!active) throw Error('No profiles available');
    return this.extensions(
      { ...active, profile },
      {
        ref,
        key: threadKey(ref),
        state: 'open',
        person,
        profile: profile.id,
        sessionId: 'preview',
        quarantined: [],
        sandbox: null,
        workspaceReset: null,
        turns: 0,
        turn: null,
        model: null,
        createdAt: 0,
        updatedAt: 0,
      },
    ).flatMap(
      (ext) =>
        ext.tools?.filter((tool) => !tool.deferred).map((tool) => tool.name) ??
        [],
    );
  }

  private installExtensions(
    registry: Registry,
    profile: BrainProfile,
    row: ThreadRow,
  ): void {
    const [core, orchestration] = this.extensions(profile, row);
    registry.install(core);
    registry.install(orchestration);
  }

  private extensions(
    profile: BrainProfile,
    row: ThreadRow,
  ): [Extension, Extension] {
    const {
      wakes,
      recall,
      kthxSites,
      kthxPublicZone,
      artifacts,
      personLogin,
      onArtifact,
      onImage,
    } = this.deps;
    const { ref } = row;
    const key = threadKey(ref);
    const createdByHuman = row.person
      ? (personLogin?.(row.person) ?? null)
      : null;
    const agentIdentityEmail = this.identityEmailForRow(profile.profile, row);
    const dynamicEngineHeaders = (): Record<string, string> => {
      const turnCtx = this.threads.get(key)?.turn?.turnContext;
      const email = turnCtx?.identity.email ?? agentIdentityEmail;
      const policy = turnCtx?.enginePolicy ?? profile.profile.enginePolicy;
      const headers: Record<string, string> = {
        'X-Kthx-Owner-Login': email,
        'X-Kthx-Principal-Kind': 'agent',
      };
      if (policy) {
        headers['X-Kthx-Engine-Role'] = policy.role;
        if (policy.allowedApps && policy.allowedApps.length > 0) {
          headers['X-Kthx-Engine-Apps'] = policy.allowedApps.join(',');
        }
        if (policy.allowedCommands && policy.allowedCommands.length > 0) {
          headers['X-Kthx-Engine-Commands'] = policy.allowedCommands.join(',');
        }
      } else {
        headers['X-Kthx-Engine-Role'] = 'viewer';
      }
      return headers;
    };
    const wake =
      wakes && lists(profile.profile, WAKE_TOOL)
        ? [wakeTool(ref, () => this.asker(key), wakes)]
        : [];
    const recalls =
      recall && lists(profile.profile, RECALL_THREAD_TOOL)
        ? recallTools(
            privateRecall(
              recall,
              this.deps.store,
              this.deps.members,
              key,
              () => {
                const asker = this.asker(key);
                if (ref.channel !== 'web' || !asker || profile.profile.team)
                  return;
                const person = this.deps.activePerson?.(ref.channel, asker);
                return person === row.person ? person : undefined;
              },
              row.sessionId,
            ),
            () => this.clock.now(),
          )
        : [];
    const sites =
      kthxSites &&
      artifacts &&
      profile.profile.grants.kthxSites &&
      profile.profile.siteTools !== false
        ? siteToolsForThread({
            threadKey: key,
            ownerLogin: agentIdentityEmail,
            access: row.automationOrigin?.siteAccess
              ? narrowSitePolicy(
                  profile.profile.siteAccess ?? {},
                  row.automationOrigin.siteAccess,
                )
              : profile.profile.siteAccess,
            allowUnboundSites: profile.profile.installationAuthority === true,
            principalKind: 'agent',
            createdByHuman,
            publicZone: kthxPublicZone ?? 'kthx.dev',
            client: kthxSites,
            artifacts,
            onArtifact: (payload) => onArtifact?.(ref, payload),
          })
        : [];
    const excluded: BaseTool[] = [];
    const core = defineExtension({
      name: EXTENSION,
      hooks: [
        hook(GenerationTask, {
          afterTools: async (_assistant, _results, api, context) => {
            if (api.conversationId !== ROOT_CONVERSATION_ID) return undefined;
            const tb = this.threads.get(key);
            const turn = tb?.turn;
            if (!tb || !turn?.steer) return undefined;
            await turn.steer((id, text) =>
              tb.harness.commit(async (tx) => {
                const { run, tools } = await tx.doc(
                  LiveDoc,
                  ROOT_CONVERSATION_ID,
                );
                if (
                  !tools ||
                  !run ||
                  run.inputs[0] !== turn.submission ||
                  tb.turn !== turn ||
                  turn.cancelRequested ||
                  turn.timedOut ||
                  turn.abandoned
                )
                  return false;
                await tb.root.admit(tx, {
                  type: 'input',
                  content: text,
                  requestId: `web-steer:${id}`,
                  whenBusy: 'steer',
                  whenIdle: 'reject',
                });
                return true;
              }, context),
            );
            return undefined;
          },
        }),
        hook(ToolTask, {
          beforeTool: async (_call, api, context) => {
            if (api.conversationId === ROOT_CONVERSATION_ID) return;
            const meta = await api.snapshot(
              SubagentMetaDoc,
              api.conversationId,
              context,
            );
            const registry = await api.snapshot(SubagentRegistryDoc, context);
            const item = meta && registry?.items[meta.subagentId];
            if (
              !meta ||
              !item ||
              item.conversationId !== api.conversationId ||
              !matchesWorker(item, meta) ||
              item.stopping ||
              item.status === 'aborted'
            )
              return { block: 'Worker unavailable' };
            if (item.toolsHeld) return { sleep: { until: api.now() + 1000 } };
            try {
              this.currentPeer(row, meta);
            } catch {
              return { block: 'Worker permissions unavailable' };
            }
          },
        }),
      ],
      tools: [
        ...this.listedTools(profile.profile, excluded, dynamicEngineHeaders),
        ...(this.deps.promptSource
          ? skillTools(async (api) => {
              const agent = await api.agent(CTX);
              const child = api.conversationId !== ROOT_CONVERSATION_ID;
              const meta = child
                ? await api.snapshot(SubagentMetaDoc, api.conversationId, CTX)
                : null;
              if (child && !meta?.subagentId) return [];
              let peer: Profile | null;
              try {
                peer = meta ? this.currentPeer(row, meta) : null;
              } catch (error) {
                if (error instanceof ChildDelegationDenied) return [];
                throw error;
              }
              const active =
                peer ??
                (meta?.agent
                  ? this.deps.profiles.get(meta.agent)?.profile
                  : profile.profile);
              const parentProfile = peer
                ? this.declaredProfile(row)?.profile
                : profile.profile;
              if (!active || !parentProfile) return [];
              const names = agent.tools.map((t) => t.name);
              const eligible = this.deps.promptSource!.eligible(active, names);
              if (!meta?.agent) return eligible;
              const parent = new Set(
                this.deps
                  .promptSource!.eligible(parentProfile, names)
                  .map((s) => s.name),
              );
              return eligible.filter((skill) => parent.has(skill.name));
            })
          : []),
        ...recalls,
        ...sites,
        reportHandoffTool(),
        ...(onImage && ref.channel === 'web' && lists(profile.profile, 'read')
          ? [
              attachImageTool(
                () =>
                  this.asker(key)
                    ? this.threads.get(key)?.executor.env
                    : undefined,
                (image) => onImage(ref, image),
              ),
            ]
          : []),
      ],
      sections: [
        section(
          'mate',
          async (input, context) => {
            if (input.conversationId !== ROOT_CONVERSATION_ID) {
              const meta = await input.read.snapshot(
                SubagentMetaDoc,
                input.conversationId,
                context,
              );
              try {
                if (!meta?.subagentId)
                  throw new ChildDelegationDenied(
                    'Child execution metadata unavailable',
                  );
                this.currentPeer(row, meta);
              } catch (error) {
                if (!(error instanceof ChildDelegationDenied)) throw error;
                return 'Agent unavailable. Stop and report the blocker.';
              }
              const child = meta.agent
                ? this.deps.profiles.get(meta.agent)
                : meta.isolation === 'ephemeral-sandbox' &&
                    profile.profile.personalCheckout
                  ? { ...profile, profile: jobProfile(profile.profile) }
                  : profile;
              if (!child)
                return 'Agent unavailable. Stop and report the blocker.';
              const toolNames = input.agent.tools.map((tool) => tool.name);
              const childProfile =
                meta?.agent && this.deps.promptSource
                  ? {
                      ...child,
                      profile: {
                        ...child.profile,
                        skills: this.deps.promptSource
                          .eligible(profile.profile, toolNames)
                          .map((s) => s.name)
                          .filter(
                            (name) =>
                              !child.profile.skills ||
                              child.profile.skills.includes(name),
                          ),
                      },
                    }
                  : child;
              return promptForTurn(childProfile, ref.channel, {
                toolNames,
                repository: await this.deps.promptSource?.repository(
                  child.profile,
                  toolNames,
                ),
                subagent: {
                  instructions:
                    meta?.instructions ||
                    SUBAGENT_ROLES.researcher.instructions,
                  workspace: meta?.cwd,
                },
              });
            }
            const turn = this.threads.get(key)?.turn;
            const toolNames = input.agent.tools.map((tool) => tool.name);
            let included: boolean | undefined;
            const facts = {
              observePrivateMemory: (value: boolean) => {
                included = value;
              },
              repository: await this.deps.promptSource?.repository(
                profile.profile,
                toolNames,
              ),
              scopedMemory: turn?.teamMemory?.text ?? turn?.agentMemory,
              requester: turn?.requester,
              toolNames,
            };
            let observed: PromptObservation['facts'] | undefined;
            const observeFacts = (value: PromptObservation['facts']) => {
              observed = value;
            };
            const prompt = promptForTurn(profile, ref.channel, {
              ...facts,
              observeFacts,
            });
            if (turn) {
              if (
                ref.channel === 'web' &&
                (turn.userMemory || turn.personalPersona) &&
                !(await this.privateAudience(row, turn.asker))
              ) {
                turn.userMemory = '';
                turn.personalPersona = null;
                turn.recordMemory = undefined;
              }
              turn.privatePrompt =
                turn.personalPersona || turn.userMemory
                  ? promptForTurn(profile, ref.channel, {
                      ...facts,
                      personalPersona: turn.personalPersona,
                      privateMemory: turn.userMemory,
                      observeFacts,
                    })
                  : undefined;
              turn.memoryPrompt =
                included || observed?.agentMemory
                  ? (turn.privatePrompt ?? prompt)
                  : undefined;
              const memory =
                included === undefined ||
                (profile.profile.personalChat && !turn.memoryChecked)
                  ? 'unknown'
                  : included
                    ? 'included'
                    : 'not included';
              turn.observation =
                observed && ref.channel === 'web'
                  ? {
                      prompt: turn.privatePrompt ?? prompt,
                      facts: observed,
                      ...(row.person &&
                      turn.asker === row.person &&
                      !row.automationId &&
                      (row.visibility ?? 'private') === 'private'
                        ? {
                            decisions: {
                              owner: row.person,
                              excluded,
                              memory,
                            },
                          }
                        : {}),
                    }
                  : undefined;
            }
            return prompt;
          },
          { tag: false },
        ),
      ],
    });
    const orchestration = defineExtension({
      name: ORCHESTRATION_EXTENSION,
      sections: [interventionSection],
      tools: [
        ...(profile.profile.team && this.deps.teams
          ? [
              teamMemoryTool(async (text) => {
                const thread = this.threads.get(key);
                const turn = thread?.turn;
                const team = profile.profile.team;
                if (
                  !team ||
                  !turn?.teamMemory ||
                  turn.stopped ||
                  turn.abandoned ||
                  !this.deps.teams ||
                  thread?.row.sessionId !== row.sessionId ||
                  this.declaredProfile(row)?.profile.team?.coordinator !==
                    team.coordinator
                )
                  return false;
                await this.deps.teams.proposeMemory(
                  team.id,
                  text,
                  turn.teamMemory.revision,
                  team.coordinator,
                );
                return true;
              }),
            ]
          : []),
        ...this.connectorTools(row, profile.profile, dynamicEngineHeaders),
        ...wake,
        ...(ref.channel === 'web' &&
        profile.profile.personalChat &&
        authorizationId(profile.profile) === profile.profile.id &&
        !row.automationId &&
        row.person &&
        !profile.profile.team &&
        (row.visibility ?? 'private') === 'private' &&
        !row.automationOrigin &&
        this.deps.crewAccess
          ? crewTools(async (name, tx) => {
              const turn = this.threads.get(key)?.turn;
              if (
                !turn?.crewOwner ||
                turn.abandoned ||
                turn.stopped ||
                turn.cancelRequested
              )
                return;
              if (tx)
                await tx`SELECT 1 FROM mate_threads WHERE key=${key} FOR UPDATE`;
              const [current, members] = await Promise.all([
                (tx ? new PostgresThreadStore(tx) : this.deps.store).get(key),
                (tx
                  ? new PostgresMemberStore(tx)
                  : this.deps.members
                )?.listForThread(key),
              ]);
              const asker = this.asker(key);
              if (
                !asker ||
                this.threads.get(key)?.turn !== turn ||
                asker !== row.person ||
                !current ||
                current.person !== asker ||
                current.ref.channel !== 'web' ||
                current.profile !== row.profile ||
                current.sessionId !== row.sessionId ||
                current.automationId ||
                current.automationOrigin ||
                current.archived ||
                current.turn?.team ||
                current.spaceId ||
                (current.visibility ?? 'private') !== 'private' ||
                !members ||
                members.some((m) => m.personId !== asker)
              )
                return;
              const live = this.declaredProfile(current)?.profile;
              const access = this.deps.crewAccess?.(asker);
              if (
                !live ||
                live.team ||
                !live.personalChat ||
                live.id !== access?.person.profile ||
                authorizationId(live) !== live.id ||
                !lists(live, name) ||
                access?.person.id !== asker
              )
                return;
              return {
                ...access,
                preview: (agent) => ({
                  identity: this.identityEmailForRow(agent, current),
                  tools: this.previewTools(agent, 'web', asker),
                }),
                sites: this.deps.kthxSites,
                thread: current.key,
                turnKey: turn.leaseStop.signal,
              };
            }).filter((tool) => lists(profile.profile, tool.name))
          : []),
        ...(ref.channel === 'web' &&
        profile.profile.installationAuthority === true &&
        !row.automationId
          ? [
              rexTool(() => {
                const turn = this.threads.get(key)?.turn;
                return turn && !turn.stopped && turn.asker === row.person
                  ? turn.rex
                  : undefined;
              }),
            ]
          : []),
        ...(profile.profile.tools.subagents
          ? subagentTools({
              installedProfile: profile.profile,
              currentPeer: (meta) => this.currentPeer(row, meta),
              parentProfile: () => {
                const thread = this.threads.get(key);
                const active =
                  thread?.turn?.delegationProfile ?? thread?.profile ?? profile;
                return {
                  ...active,
                  profile: this.delegationProfile(
                    row,
                    currentTeamLimits(
                      active.profile,
                      this.deps.profiles.get(row.profile)?.profile,
                    ),
                  ),
                };
              },
              profiles: this.deps.profiles,
              setup: this.deps.setup,
              ...(this.deps.webModels
                ? { availableModels: this.deps.webModels }
                : {}),
              workspaceRoot: this.deps.workspaceRoot ?? WORKSPACE,
              coreExtensionName: EXTENSION,
              releaseEphemeral: (subId) =>
                this.releaseEphemeral(this.threads.get(key), subId),
              onRegistryHint: () => {
                const current = this.threads.get(key);
                if (current) void this.ensureSubagentWatcher(current);
              },
            })
          : []),
        ...(lists(profile.profile, HANDOFF_TOOL) ? [handoffTool()] : []),
      ],
      tasks: [SubagentAnchorTask, SubagentReporterTask],
    });
    return [core, orchestration];
  }

  private connectorTools(
    row: ThreadRow,
    profile: Profile,
    engineHeaders: () => Record<string, string>,
  ): BridgedTool[] {
    const human = row.person && this.deps.personLogin?.(row.person);
    const siteTools =
      this.deps.kthxSites && human && profile.privateSiteTools?.length
        ? scopedSiteTools(
            this.deps.kthxSites,
            this.identityEmailForRow(profile, row),
            human,
          )
        : [];
    const scoped = profile.privateSiteTools !== undefined;
    const connectorAccess = (person: string, name: string) => {
      const access = this.deps.crewAccess?.(person);
      if (
        !access ||
        access.person.id !== person ||
        !managesConnectors(access.admin, access.person)
      )
        return;
      const { admin } = access;
      if (
        (scoped || name === RADIO_TOOL) &&
        ((admin.crewOperator &&
          admin.crewOperator() !== access.person.profile) ||
          !admin.scopedOptions?.(access.person).tools.includes(name))
      )
        return;
      return access;
    };
    const studio = (
      current: ThreadRow | undefined,
      agent: Profile | undefined,
    ) => {
      if (
        !current?.person ||
        !agent?.radio ||
        current.profile !== RADIO_PROFILE ||
        agent.id !== RADIO_PROFILE ||
        authorizationId(agent) !== RADIO_PROFILE ||
        current.automationId ||
        current.automationOrigin ||
        current.archived ||
        current.sessionId !== row.sessionId ||
        current.person !== row.person ||
        current.ref.channel !== 'web' ||
        (current.visibility ?? 'private') !== 'private' ||
        agent.team ||
        agent.personalChat ||
        agent.tools.base.length ||
        agent.tools.subagents ||
        agent.tools.mcp.length ||
        agent.privateSiteTools?.length ||
        this.identityEmailForRow(agent, current) !== RADIO_PRINCIPAL
      )
        return false;
      return !!connectorAccess(
        current.person,
        RADIO_TOOL,
      )?.admin.isScopedAgent?.(RADIO_PROFILE);
    };
    const radio = profile.radio
      ? this.deps.radio?.tool(
          async () => {
            const turn = this.threads.get(row.key)?.turn;
            if (
              !turn?.crewOwner ||
              turn.abandoned ||
              this.asker(row.key) !== row.person
            )
              return false;
            const identity = (
              turn.turnContext ??
              this.defaultTurnContext(profile, row, turn.asker)
            ).identity;
            if (
              identity.kind !== 'agent' ||
              identity.email !== RADIO_PRINCIPAL ||
              identity.agentId !== RADIO_PROFILE ||
              identity.automationSlug
            )
              return false;
            const current = await this.deps.store.get(row.key);
            const members = await this.deps.members?.listForThread(row.key);
            return !!(
              members?.every((m) => m.personId === row.person) &&
              current &&
              this.threads.get(row.key)?.turn === turn &&
              !turn.stopped &&
              studio(current, this.declaredProfile(current)?.profile)
            );
          },
          row,
          this.deps.audio,
        )
      : undefined;
    const allowed = (
      current: ThreadRow | undefined,
      agent: Profile | undefined,
      tool: BridgedTool,
    ) => {
      const { name } = tool;
      if (name === RADIO_TOOL) return tool === radio && studio(current, agent);
      if (
        current?.ref.channel !== 'web' ||
        current.automationId ||
        !current.person ||
        current.person !== row.person ||
        current.profile !== row.profile ||
        agent?.id !== current.profile ||
        (current.visibility ?? 'private') !== 'private'
      )
        return false;
      const access = connectorAccess(current.person, name);
      if (!access) return false;
      return siteTools.includes(tool)
        ? agent.privateSiteTools?.includes(name) &&
            !agent.team &&
            !agent.personalChat &&
            authorizationId(agent) === agent.id &&
            human === this.deps.personLogin?.(current.person) &&
            this.identityEmailForRow(agent, current) ===
              this.identityEmailForRow(profile, row)
        : (authorizationId(agent) === access.person.profile &&
            lists(agent, name)) ||
            agent.privateMcp?.includes(name);
    };
    const tools = [
      ...siteTools,
      ...(radio ? [radio] : []),
      ...(this.deps.mcp?.ownerTools?.() ?? []),
      ...(this.deps.mcp?.tools() ?? []).filter(
        (tool) =>
          tool.name.startsWith(KTHX_TOOL_PREFIX) &&
          profile.privateMcp?.includes(tool.name),
      ),
    ];
    const selected = tools.filter((tool) => allowed(row, profile, tool));
    const write = siteTools.find(
      (t) => t.name === 'site_write_files' && selected.includes(t),
    );
    const status = selected.find((t) => t.name === FLOW_STATUS);
    const sites = this.deps.kthxSites;
    const guard = (
      required: BridgedTool[],
      conversationId: typeof ROOT_CONVERSATION_ID,
      context: Context,
    ) => {
      const turn = this.threads.get(row.key)?.turn;
      return async () => {
        const current = await this.deps.store.get(row.key);
        const members = await this.deps.members?.listForThread(row.key);
        for (const tool of required) {
          const elevenLabs = tool.name.startsWith('elevenlabs_');
          if (
            (scoped || elevenLabs) &&
            (!turn?.crewOwner ||
              this.threads.get(row.key)?.turn !== turn ||
              current?.sessionId !== row.sessionId ||
              current.automationOrigin ||
              current.archived ||
              (elevenLabs && !this.deps.mcp?.ownerTools?.().includes(tool)))
          )
            throw Error('Private owner grant required');
          if (
            conversationId !== ROOT_CONVERSATION_ID ||
            !allowed(current, this.declaredProfile(row)?.profile, tool) ||
            this.asker(row.key) !== row.person ||
            !members ||
            members.some((m) => m.personId !== row.person)
          )
            throw Error('An authorized private thread is required');
          if (siteTools.includes(tool)) {
            const identity = turn?.turnContext?.identity;
            if (
              turn?.abandoned ||
              turn?.stopped ||
              context.abortSignal?.aborted ||
              (identity &&
                (identity.kind !== 'agent' ||
                  identity.agentId !== profile.id ||
                  identity.automationSlug ||
                  identity.email !== this.identityEmailForRow(profile, row)))
            )
              throw Error('Direct agent identity required');
          }
        }
        return current;
      };
    };
    const registrations = selected.map<BridgedTool>((tool) => ({
      ...tool,
      execute: async (params, api, context) => {
        const turn = this.threads.get(row.key)?.turn;
        const elevenLabs = tool.name.startsWith('elevenlabs_');
        const authorize = guard([tool], api.conversationId, context);
        const current = await authorize();
        const audio = this.deps.audio;
        if (audio && turn && current?.person && elevenLabs) {
          const owner = current.person;
          const batch = crypto.randomUUID().slice(0, 8);
          return mcpAudio.run(
            async (data, index) => {
              if (!(await authorize().catch(() => false))) return false;
              if (
                turn.stopped ||
                turn.abandoned ||
                context.abortSignal?.aborted
              )
                return false;
              return (
                (await audio.add(
                  { thread: row.key, owner },
                  `Take ${index} - ${batch}.mp3`,
                  data,
                  'agent',
                )) === 'ok'
              );
            },
            () => tool.execute(params, api, context),
          );
        }
        if (tool.name.startsWith(KTHX_TOOL_PREFIX)) {
          return withMcpHeaders(engineHeaders(), () =>
            tool.execute(params, api, context),
          );
        }
        return tool.execute(params, api, context);
      },
    }));
    if (write && status && sites?.importAudio) {
      registrations.push(
        siteImportAudio(
          sites,
          this.identityEmailForRow(profile, row),
          status,
          (api, context) => guard([write, status], api.conversationId, context),
        ),
      );
    }
    const read = siteTools.find(
      (t) => t.name === 'site_read_files' && selected.includes(t),
    );
    if (
      sites &&
      read &&
      write &&
      profile.id === RADIO_PROFILE &&
      this.identityEmailForRow(profile, row) === RADIO_PRINCIPAL &&
      !row.automationOrigin &&
      !row.spaceId
    ) {
      registrations.push(
        siteExportWav(
          sites,
          () => this.threads.get(row.key)?.executor.env,
          (api, context) => {
            const authorize = guard([read, write], api.conversationId, context);
            return async () => {
              const live = await authorize();
              if (
                !live ||
                live.spaceId ||
                this.identityEmailForRow(profile, live) !== RADIO_PRINCIPAL
              )
                throw Error('Private studio required');
            };
          },
        ),
      );
    }
    return [...registrations, ...this.agentActions(row, profile)];
  }

  private agentActions(row: ThreadRow, profile: Profile): BridgedTool[] {
    const targets = this.deps.terminalTargets;
    if (
      (!profile.radioPublishing && !profile.terminalHosts?.length) ||
      profile.personalChat ||
      profile.team ||
      profile.id !== row.profile ||
      authorizationId(profile) !== row.profile ||
      row.automationSlug?.match(/^scoped-[a-f0-9]{32}$/)
    )
      return [];
    const enabled = targets?.() ?? [];
    const hosts = (profile.terminalHosts ?? []).filter(
      (g) =>
        enabled.includes(g.host) &&
        (g.access === 'diagnostics' ||
          g.access === 'shell' ||
          profile.id === RADIO_PROFILE),
    );
    const guard = (conversation: typeof ROOT_CONVERSATION_ID) => {
      const turn = this.threads.get(row.key)?.turn;
      return async (
        grant: NonNullable<Profile['terminalHosts']>[number] | 'publish',
      ) => {
        if (!turn || conversation !== ROOT_CONVERSATION_ID) return false;
        const shell = grant !== 'publish' && grant.access === 'shell';
        const [current, members] = await Promise.all([
          this.deps.store.get(row.key),
          shell ? this.deps.members?.listForThread(row.key) : undefined,
        ]);
        const actor = this.deps.activePerson?.(row.ref.channel, turn.asker);
        const access = actor && this.deps.crewAccess?.(actor);
        const live = current && this.declaredProfile(current)?.profile;
        const identity = turn.turnContext?.identity;
        if (
          current?.state !== 'open' ||
          current.turn?.team ||
          current.archived ||
          current.sessionId !== row.sessionId ||
          current.profile !== profile.id ||
          current.automationId !== row.automationId ||
          !live ||
          live.team ||
          live.personalChat ||
          live.id !== profile.id ||
          authorizationId(live) !== profile.id ||
          !access ||
          access.person.id !== actor ||
          (!access.person.agentAccess &&
            access.person.profile !== profile.id) ||
          !canRunThreadProfile(
            access.person,
            live,
            this.deps.profiles.get(access.person.profile)?.profile,
            undefined,
            !!current.automationId,
          ) ||
          identity?.kind !== 'agent' ||
          identity.agentId !== profile.id ||
          identity.email !== this.identityEmailForRow(live, current) ||
          this.threads.get(row.key)?.turn !== turn ||
          turn.stopped ||
          turn.cancelRequested ||
          turn.timedOut ||
          turn.abandoned ||
          turn.leaseStop.signal.aborted
        )
          return false;
        if (grant === 'publish')
          return (
            live.radioPublishing === true &&
            live.id === RADIO_PROFILE &&
            !live.radio &&
            !current.automationId &&
            !current.automationOrigin &&
            identity.email === RADIO_PRINCIPAL
          );
        if (
          !targets?.().includes(grant.host) ||
          !live.terminalHosts?.some(
            (g) => g.host === grant.host && g.access === grant.access,
          )
        )
          return false;
        return (
          !shell ||
          (current.ref.channel === 'web' &&
            !current.spaceId &&
            (current.visibility ?? 'private') === 'private' &&
            current.person === actor &&
            members?.every((m) => m.personId === actor) === true &&
            live.sandbox.network !== 'mate-sandbox-reader' &&
            access.admin.isSuperAdmin?.(access.person) === true &&
            access.admin.canManageAgents?.(access.person) === true)
        );
      };
    };
    const tools = agentTerminal(hosts, guard, this.deps.terminalDial);
    if (
      profile.radioPublishing &&
      !profile.radio &&
      profile.id === RADIO_PROFILE &&
      !row.automationId &&
      !row.automationOrigin &&
      this.identityEmailForRow(profile, row) === RADIO_PRINCIPAL &&
      this.deps.radio
    ) {
      tools.push(
        this.deps.radio.publishingTool((conversation) => {
          const allowed = guard(conversation);
          return () => allowed('publish');
        }),
      );
    }
    return tools;
  }

  private asker(key: string): string | null {
    const turn = this.threads.get(key)?.turn;
    return turn && !turn.stopped ? turn.asker : null;
  }

  private listedTools(
    profile: Profile,
    excluded: BaseTool[],
    engineHeaders?: () => Record<string, string>,
  ): BridgedTool[] {
    const byName = new Map<string, BridgedTool>();
    for (const tool of [...this.baseTools, ...(this.deps.mcp?.tools() ?? [])]) {
      if (!lists(profile, tool.name)) {
        const base = BASE_TOOLS.find((name) => name === tool.name);
        if (base && this.baseTools.includes(tool)) excluded.push(base);
        continue;
      }
      if (!byName.has(tool.name)) {
        if (engineHeaders && tool.name.startsWith(KTHX_TOOL_PREFIX)) {
          byName.set(tool.name, {
            ...tool,
            execute: (params, signal, context) =>
              withMcpHeaders(engineHeaders(), () =>
                tool.execute(params, signal, context),
              ),
          });
        } else {
          byName.set(tool.name, tool);
        }
      }
    }
    return [...byName.values()];
  }

  private subscribe(
    key: string,
    harness: Harness,
    events: ConversationWatch,
  ): void {
    let previous = events.value;
    events.start(async (call) => {
      if (call.kind !== 'value') return;
      const current = call.value;
      const changes = turnEvents(previous, current);
      previous = current;
      const tb = this.threads.get(key);
      const turn = tb?.harness === harness ? tb.turn : null;
      if (!turn?.live) return;
      for (const event of changes) {
        try {
          if (event.type === 'auto_retry_start' && this.deps.setup.router)
            this.deps.setup.router.health.retries++;
          turn.translator.event(event);
        } catch (error) {
          this.deps.log.warn('a view change could not be drawn', {
            key,
            type: event.type,
            error: plain(error),
          });
        }
      }
    });
  }

  private reported(key: string, harness: Harness, error: unknown): void {
    this.deps.log.warn('pi reported a failure', {
      key,
      error: plain(error),
      cause: redact(storeError(error)),
    });
    const current = () => {
      const tb = this.threads.get(key);
      return tb?.harness === harness ? tb : null;
    };
    const tb = current();
    if (tb && isStoreUnavailable(error)) {
      tb.broken = true;
      tb.turn?.poison(new HarnessFault(error));
      return;
    }
    void harness
      .commit(() => undefined, CTX)
      .catch((poison) => {
        const tb = current();
        if (!tb || isClosed(poison)) return;
        tb.broken = true;
        const why = poison instanceof Error ? poison.cause : undefined;
        tb.turn?.poison(new HarnessFault(why ?? poison));
      });
  }

  private hooks(key: string): ThreadExecutorHooks {
    return {
      onSandbox: (name, pod) => {
        const tb = this.threads.get(key);
        if (tb) {
          tb.workspaceReset = null;
          tb.row = {
            ...tb.row,
            sandbox: name,
            sandboxState: 'active',
            activeSnapshotId: null,
            workspaceReset: null,
          };
        }
        this.write(key, {
          sandbox: name,
          sandboxState: 'active',
          activeSnapshotId: null,
          workspaceReset: null,
        });
        this.deps.onSandbox?.(key, name, pod, 'active', null);
      },
      onSandboxSuspended: (name, snapshotId) => {
        const sandboxState: SandboxState = name
          ? 'suspended'
          : snapshotId
            ? 'snapshotted'
            : 'none';
        const activeSnapshotId = name ? null : (snapshotId ?? null);
        const tb = this.threads.get(key);
        if (tb) {
          tb.workspaceReset = null;
          tb.row = {
            ...tb.row,
            sandbox: name,
            sandboxState,
            activeSnapshotId,
            workspaceReset: null,
          };
        }
        this.write(key, {
          sandbox: name,
          sandboxState,
          activeSnapshotId,
          workspaceReset: null,
        });
        this.deps.onSandbox?.(
          key,
          name,
          undefined,
          sandboxState,
          activeSnapshotId,
        );
      },
      onSandboxGone: (reason) => {
        const tb = this.threads.get(key);
        if (tb) {
          tb.workspaceReset = reason;
          tb.row = {
            ...tb.row,
            sandbox: null,
            sandboxState: 'none',
            activeSnapshotId: null,
            workspaceReset: reason,
          };
        }
        this.write(key, {
          sandbox: null,
          sandboxState: 'none',
          activeSnapshotId: null,
          workspaceReset: reason,
        });
        this.deps.onSandbox?.(key, null, undefined, 'none', null);
      },
    };
  }

  private write(key: string, patch: ThreadRowPatch): void {
    const pending = this.writes.get(key) ?? new Set<Promise<void>>();
    this.writes.set(key, pending);
    const write: Promise<void> = this.deps.store
      .patch(key, patch)
      .catch((error) => {
        this.metrics.storeFailed('rows');
        this.deps.log.warn('a thread row could not be written', {
          key,
          error: plain(error),
        });
      })
      .finally(() => pending.delete(write));
    pending.add(write);
  }

  private async releaseLocked(
    ref: ThreadRef,
    reason: TeardownReason,
  ): Promise<void> {
    const key = threadKey(ref);
    const tb = this.threads.get(key);
    if (tb) {
      this.threads.delete(key);
      await this.cleanupSubagentResources(tb);
      await this.within(
        tb.harness.close(CTX).catch(() => {}),
        this.timeouts.harnessClose,
      );
    }
    await this.deps.executor.release(ref, reason);
    await Promise.allSettled([...(this.writes.get(key) ?? [])]);
  }

  private delegationProfile(row: ThreadRow, profile: Profile): Profile {
    const turn = this.threads.get(row.key)?.turn;
    const delegationLimits = [row.automationOrigin, turn?.turnContext].flatMap(
      (scope) =>
        scope
          ? [
              {
                ...(scope.githubPolicy
                  ? { githubPolicy: scope.githubPolicy }
                  : {}),
                ...(scope.siteAccess ? { siteAccess: scope.siteAccess } : {}),
                ...(scope.enginePolicy
                  ? { enginePolicy: scope.enginePolicy }
                  : {}),
              },
            ]
          : [],
    );
    return delegationLimits.length ? { ...profile, delegationLimits } : profile;
  }

  activeTeamProfile(row: ThreadRow) {
    const thread = this.threads.get(row.key);
    return thread?.row.sessionId === row.sessionId &&
      thread.turn &&
      thread.declaredProfile.team
      ? thread.declaredProfile
      : undefined;
  }

  private currentPeer(
    installed: ThreadRow,
    meta: Readonly<SubagentMetaState>,
  ): Profile | null {
    const local =
      (!meta.agent || meta.agent === installed.profile) &&
      (!meta.ephemeralProfileId ||
        meta.ephemeralProfileId === installed.profile);
    if (
      local &&
      !installed.profile.startsWith('team_') &&
      !meta.peerToolBoundaryFingerprint &&
      !this.threads.get(installed.key)?.profile.profile.personalCheckout
    )
      return null;
    const row = this.threads.get(installed.key)?.row;
    if (
      !row ||
      row.sessionId !== installed.sessionId ||
      row.profile !== installed.profile
    )
      throw new ChildDelegationDenied('Child thread unavailable');
    const installedParent = this.activeTeamProfile(row);
    const live = this.declaredProfile(row)?.profile;
    const parent = installedParent
      ? currentTeamLimits(installedParent, live)
      : live;
    const peer = local
      ? parent
      : meta.agent
        ? this.deps.profiles.get(meta.agent)?.profile
        : undefined;
    if (
      !parent ||
      parent.id !== row.profile ||
      !peer ||
      (!local &&
        (peer.id !== meta.agent ||
          peer.id !== meta.ephemeralProfileId ||
          meta.isolation !== 'ephemeral-sandbox'))
    ) {
      throw new ChildDelegationDenied('Child delegation unavailable');
    }
    const parentProfile = this.delegationProfile(
      row,
      runProfile(parent, row.automationId),
    );
    const role = enabledSubagentRoles(parentProfile).find(
      ({ roleSpec }) => roleSpec.id === meta.role,
    )?.roleSpec;
    if (!role || role.readOnly !== meta.readOnly) {
      throw new ChildDelegationDenied(
        'Child delegation role is no longer valid',
      );
    }
    if (
      meta.peerToolBoundaryFingerprint !==
      peerToolBoundaryFingerprint(parentProfile, peer, role)
    )
      throw new ChildDelegationDenied(
        'Child tool permissions changed; launch a new worker',
      );
    if (local) {
      if (
        parentProfile.personalCheckout?.workerPolicy &&
        meta.isolation !== 'ephemeral-sandbox'
      )
        throw new ChildDelegationDenied(
          'Personal GitHub grants require an isolated worker',
        );
      return null;
    }
    const denial = validateSubagentDelegation({
      parentProfile,
      roleSpec: role,
      agentProfile: peer,
      requestedIsolation: meta.isolation,
    });
    if (denial) throw new ChildDelegationDenied(denial);
    return peer;
  }

  private async resolveEnv(
    row: ThreadRow,
    rootProfile: Profile,
    executor: ThreadExecutor,
    target: {
      readonly conversationId: import('@earendil-works/pi-durable').ConversationId;
      readonly cwd?: string;
      readonly read: import('@earendil-works/pi-durable').DocumentReader;
    },
    context: Context,
  ) {
    if (target.conversationId === ROOT_CONVERSATION_ID) {
      return executor.env;
    }
    const meta = await target.read.snapshot(
      SubagentMetaDoc,
      target.conversationId,
      context,
    );
    if (!meta?.subagentId) throw Error('Child execution metadata unavailable');
    const peer = this.currentPeer(row, meta);
    if (meta.isolation === 'ephemeral-sandbox') {
      const tb = this.threads.get(row.key);
      if (!tb || tb.row.sessionId !== row.sessionId)
        throw Error('Child thread unavailable');
      const existing = tb.ephemerals.get(meta.subagentId);
      if (existing) {
        if (peer && existing.profile !== peer) {
          throw new ChildDelegationDenied('Child sandbox profile has changed');
        }
        return existing.handle.env;
      }
      let pending = tb.pendingEphemerals.get(meta.subagentId);
      if (!pending) {
        if (!this.deps.executor.ephemeralSandbox) {
          throw new Error(
            'Executor does not support ephemeral sandboxes for cross-profile subagents',
          );
        }
        const targetProfile =
          peer ??
          (meta.ephemeralProfileId
            ? this.deps.profiles.get(meta.ephemeralProfileId)?.profile
            : rootProfile.personalCheckout
              ? jobProfile(rootProfile)
              : rootProfile);
        if (!targetProfile) throw Error('Child profile unavailable');
        const scoped =
          meta.readOnly && targetProfile.workspace
            ? {
                ...targetProfile,
                workspace: {
                  ...targetProfile.workspace,
                  setup: '',
                  skills: [],
                },
              }
            : targetProfile;
        pending = this.deps.executor
          .ephemeralSandbox({
            parentRef: row.ref,
            subagentId: meta.subagentId,
            profile: scoped,
            turnContext: this.defaultTurnContext(
              targetProfile,
              row,
              tb.turn?.asker ?? '',
            ),
            ...(context.abortSignal ? { signal: context.abortSignal } : {}),
          })
          .then(async (handle) => {
            try {
              const current = this.currentPeer(row, meta);
              if (current && targetProfile !== current) {
                throw new ChildDelegationDenied(
                  'Child sandbox profile has changed',
                );
              }
            } catch (error) {
              await handle.close().catch(() => {});
              throw error;
            }
            const worker = { profile: targetProfile, handle };
            tb.ephemerals.set(meta.subagentId, worker);
            return worker;
          });
        tb.pendingEphemerals.set(meta.subagentId, pending);
      }
      try {
        const worker = await pending;
        const current = this.currentPeer(row, meta);
        if (current && worker.profile !== current) {
          throw new ChildDelegationDenied('Child sandbox profile has changed');
        }
        return worker.handle.env;
      } finally {
        if (tb.pendingEphemerals.get(meta.subagentId) === pending) {
          tb.pendingEphemerals.delete(meta.subagentId);
        }
      }
    }
    const cwd = target.cwd || meta.cwd;
    return executor.envFor ? executor.envFor(cwd) : executor.env;
  }

  private async releaseEphemeral(
    tb: ThreadBrain | undefined,
    subagentId: string,
  ): Promise<void> {
    if (!tb) return;
    const pending = tb.pendingEphemerals.get(subagentId);
    if (pending) {
      await pending.catch(() => {});
    }
    const worker = tb.ephemerals.get(subagentId);
    if (!worker) return;
    tb.ephemerals.delete(subagentId);
    await worker.handle.close().catch(() => {});
  }

  private async closeEphemerals(tb: ThreadBrain): Promise<void> {
    if (tb.pendingEphemerals.size > 0) {
      await Promise.allSettled([...tb.pendingEphemerals.values()]);
    }
    const handles = [...tb.ephemerals.values()];
    tb.ephemerals.clear();
    await Promise.allSettled(handles.map(({ handle }) => handle.close()));
  }

  private async cleanupSubagentResources(tb: ThreadBrain): Promise<void> {
    if (tb.subagentRegistryWatch) {
      await tb.subagentRegistryWatch.stop().catch(() => {});
      tb.subagentRegistryWatch = null;
    }
    const watches = [...tb.childWatches.values()];
    tb.childWatches.clear();
    tb.attachingChildWatches.clear();
    tb.liveSubagentText.clear();
    await Promise.allSettled(watches.map((watch) => watch.stop()));
    await this.closeEphemerals(tb);
  }

  private async ensureSubagentWatcher(tb: ThreadBrain): Promise<void> {
    if (
      tb.subagentRegistryWatch ||
      tb.attachingSubagentWatch ||
      tb.broken ||
      tb.closed
    ) {
      return;
    }
    tb.attachingSubagentWatch = true;
    try {
      const watch = await tb.harness
        .watchDoc(SubagentRegistryDoc, CTX)
        .catch(() => undefined);
      if (!watch || tb.broken || tb.closed || tb.subagentRegistryWatch) {
        if (watch) await watch.stop().catch(() => {});
        return;
      }
      tb.subagentRegistryWatch = watch;
      this.syncSubagentRegistry(tb, watch.value);
      watch.start(async (call) => {
        if (call.kind === 'value') {
          this.syncSubagentRegistry(tb, call.value);
        }
      });
    } finally {
      tb.attachingSubagentWatch = false;
    }
  }

  private readonly confirmingStops = new WeakMap<ThreadBrain, Set<string>>();

  private observeSubagentStop(tb: ThreadBrain, record: SubagentRecord) {
    const watching = this.confirmingStops.get(tb) ?? new Set<string>();
    if (watching.has(record.id)) return;
    this.confirmingStops.set(tb, watching);
    watching.add(record.id);
    void confirmWhenIdle(
      tb.harness,
      record,
      {
        now: () => this.clock.now(),
        release: (id) => this.releaseEphemeral(tb, id),
      },
      CTX,
    )
      .catch(() => {})
      .finally(() => watching.delete(record.id));
  }

  private syncSubagentRegistry(
    tb: ThreadBrain,
    reg: Readonly<SubagentRegistryState>,
  ): void {
    for (const record of Object.values(reg.items)) {
      this.emitSubagentUpdate(tb, record);
      if (record.stopping) this.observeSubagentStop(tb, record);
      const { analytics, log } = this.deps;
      const version = JSON.stringify([
        record.updatedAt,
        record.status,
        record.totalTokens,
        record.turns,
        record.toolCount,
      ]);
      if (analytics && tb.meteredChildren.get(record.id) !== version) {
        tb.meteredChildren.set(record.id, version);
        void analytics
          .saveChild(tb.row.sessionId, tb.profile.profile.id, record)
          .catch((error: unknown) => {
            if (tb.meteredChildren.get(record.id) === version)
              tb.meteredChildren.delete(record.id);
            log.warn('the turn meter could not store a child', {
              error: plain(error),
            });
          });
      }
      if (record.status === 'running') {
        if (
          !tb.childWatches.has(record.id) &&
          !tb.attachingChildWatches.has(record.id)
        ) {
          void this.watchChildConversation(tb, record);
        }
      } else {
        const watch = tb.childWatches.get(record.id);
        if (watch) {
          tb.childWatches.delete(record.id);
          void watch.stop().catch(() => {});
        }
        tb.liveSubagentText.delete(record.id);
      }
    }
  }

  private async watchChildConversation(
    tb: ThreadBrain,
    record: SubagentRecord,
  ): Promise<void> {
    if (tb.attachingChildWatches.has(record.id) || tb.broken || tb.closed) {
      return;
    }
    tb.attachingChildWatches.add(record.id);
    try {
      const conv = await tb.harness
        .conversation(record.conversationId, CTX)
        .catch(() => undefined);
      if (!conv || tb.broken || tb.closed) return;
      const watch = await conv.watch(CTX).catch(() => undefined);
      if (!watch || tb.broken || tb.closed) {
        if (watch) await watch.stop().catch(() => {});
        return;
      }
      tb.childWatches.set(record.id, watch);
      const usageByMessage = new WeakMap<
        object,
        ReturnType<typeof subagentUsage>
      >();
      const publishView = (view: ConversationView) => {
        const liveState = live(view);
        const partial = liveState.generation?.message;
        const text = partial
          ? partial.content
              .filter((block) => block.type === 'text')
              .map((block) => block.text)
              .join('')
          : '';
        const runningSlot = (liveState.tools ?? []).find(
          (slot) => slot.status !== 'done',
        );
        const currentTool = runningSlot
          ? toolTitle(
              runningSlot.name,
              toolCall(view, runningSlot.callId)?.arguments,
            )
          : null;
        let toolCount = 0;
        let turns = 0;
        const usage = subagentUsage(undefined);
        for (const entry of view.entries) {
          const message = entry.model?.[0];
          if (message?.role !== 'assistant') continue;
          turns += 1;
          let delta = usageByMessage.get(message);
          if (!delta) {
            delta = subagentUsage({
              models: {
                [`${message.provider}/${message.model}`]: message.usage,
              },
              tools: {},
            });
            usageByMessage.set(message, delta);
          }
          usage.costUsd += delta.costUsd;
          usage.totalTokens += delta.totalTokens;
          usage.costEstimated ||= delta.costEstimated;
          for (const block of message.content) {
            if (block.type === 'toolCall') toolCount += 1;
          }
        }
        toolCount += (liveState.tools ?? []).filter(
          (slot) => slot.status !== 'done',
        ).length;
        tb.liveSubagentText.set(record.id, {
          usage,
          text: redact(text),
          currentTool,
          toolCount,
          turns,
        });
        const latest =
          tb.subagentRegistryWatch?.value.items[record.id] ?? record;
        this.emitSubagentUpdate(tb, latest);
      };
      publishView(watch.value);
      watch.start(async (call) => {
        if (call.kind === 'value') publishView(call.value);
      });
    } finally {
      tb.attachingChildWatches.delete(record.id);
    }
  }

  private emitSubagentUpdate(tb: ThreadBrain, record: SubagentRecord): void {
    const liveOverlay = tb.liveSubagentText.get(record.id);
    const view = toSubagentStreamView(record, liveOverlay);
    if (isDeepStrictEqual(tb.publishedSubagents.get(record.id), view)) return;
    tb.publishedSubagents.set(record.id, view);
    this.deps.onSubagent?.(tb.key, view);
    if (!tb.turn?.live) return;
    const state =
      record.status === 'running'
        ? 'in_progress'
        : record.status === 'done' || record.status === 'idle'
          ? 'complete'
          : 'error';
    const label = `subagent (${record.role}${record.agent ? `/${record.agent}` : ''}): ${record.title}`;
    tb.turn.translator.subagentTool({
      id: `subagent:${record.id}`,
      title: label,
      state,
      ...(state === 'error'
        ? {
            failure: record.status === 'aborted' ? 'interrupted' : 'failed',
            ...(record.error ? { diagnostic: record.error } : {}),
          }
        : {}),
      subagentId: record.id,
      subagent: {
        id: record.id,
        role: record.role,
        ...(record.agent ? { agent: record.agent } : {}),
        model: record.model,
        isolation: record.isolation,
        status: record.status,
        ...(record.worktree ? { branch: record.worktree.branch } : {}),
        currentTool: view.currentTool ?? null,
        toolCount: view.toolCount,
        turns: view.turns,
        costUsd: view.costUsd,
        costEstimated: view.costEstimated ?? false,
        totalTokens: view.totalTokens ?? 0,
        summary: view.handoff?.summary ?? null,
      },
    });
  }

  async listSubagents(
    row: ThreadRow,
    includePendingReview = false,
  ): Promise<SubagentStreamView[]> {
    const tb = this.threads.get(row.key);
    if (tb && !tb.broken) {
      if (tb.row.sessionId !== row.sessionId) return [];
      const reg = await tb.harness
        .snapshot(SubagentRegistryDoc, CTX)
        .catch(() => undefined);
      return Object.values(reg?.items ?? {})
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((record) =>
          toSubagentStreamView(
            record,
            tb.liveSubagentText.get(record.id),
            includePendingReview,
          ),
        );
    }
    const storage = await this.deps.sessions
      .open(row.sessionId)
      .catch(() => null);
    if (!storage) return [];
    let harness: Harness | null = null;
    try {
      harness = await Harness.open(
        storage,
        {
          models: this.deps.setup.models,
          registry: createRegistry(),
          readOnly: true,
        },
        CTX,
      );
      const reg = await harness
        .snapshot(SubagentRegistryDoc, CTX)
        .catch(() => undefined);
      return Object.values(reg?.items ?? {})
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((record) =>
          toSubagentStreamView(record, undefined, includePendingReview),
        );
    } catch {
      return [];
    } finally {
      await harness?.close(CTX).catch(() => {});
    }
  }

  async subagentTranscript(
    row: ThreadRow,
    subagentId: string,
    includePendingReview = false,
  ): Promise<SubagentDetailView | null> {
    const tb = this.threads.get(row.key);
    if (tb && !tb.broken) {
      if (tb.row.sessionId !== row.sessionId) return null;
      const reg = await tb.harness
        .snapshot(SubagentRegistryDoc, CTX)
        .catch(() => undefined);
      const record = reg?.items[subagentId];
      if (!record) return null;
      const conv = await tb.harness
        .conversation(record.conversationId, CTX)
        .catch(() => undefined);
      if (!conv) return null;
      const page = await conv.entries(
        { order: 'ascending' },
        200,
        undefined,
        CTX,
      );
      const liveOverlay = tb.liveSubagentText.get(subagentId);
      const transcript = entriesToTranscript(page.items, liveOverlay?.text);
      return {
        subagent: toSubagentStreamView(
          record,
          liveOverlay,
          includePendingReview,
        ),
        transcript,
      };
    }
    const storage = await this.deps.sessions
      .open(row.sessionId)
      .catch(() => null);
    if (!storage) return null;
    let harness: Harness | null = null;
    try {
      harness = await Harness.open(
        storage,
        {
          models: this.deps.setup.models,
          registry: createRegistry(),
          readOnly: true,
        },
        CTX,
      );
      const reg = await harness
        .snapshot(SubagentRegistryDoc, CTX)
        .catch(() => undefined);
      const record = reg?.items[subagentId];
      if (!record) return null;
      const conv = await harness
        .conversation(record.conversationId, CTX)
        .catch(() => undefined);
      if (!conv) return null;
      const page = await conv.entries(
        { order: 'ascending' },
        200,
        undefined,
        CTX,
      );
      return {
        subagent: toSubagentStreamView(record, undefined, includePendingReview),
        transcript: entriesToTranscript(page.items),
      };
    } catch {
      return null;
    } finally {
      await harness?.close(CTX).catch(() => {});
    }
  }

  async setWorkerGate(
    row: ThreadRow,
    id: string,
    target: WorkerToolGate & { createdAt: string },
    authorize?: () => boolean,
  ): Promise<boolean> {
    const tb = this.threads.get(row.key);
    if (!tb || tb.broken || row.archived || tb.row.sessionId !== row.sessionId)
      return false;
    const updated = await tb.harness.commit(async (tx) => {
      const reg = await tx.doc(SubagentRegistryDoc);
      const item = reg.items[id];
      if (
        !item ||
        this.threads.get(row.key) !== tb ||
        tb.broken ||
        tb.row.archived ||
        tb.row.sessionId !== row.sessionId ||
        new Date(item.createdAt).toISOString() !== target.createdAt
      )
        return null;
      const gate = workerGate(item);
      if (
        !gate ||
        gate.run !== target.run ||
        gate.revision !== target.revision ||
        gate.held === target.held
      )
        return null;
      const meta = await tx.doc(SubagentMetaDoc, item.conversationId);
      if (!matchesWorker(item, meta) || authorize?.() === false) return null;
      try {
        this.currentPeer(tb.row, meta);
      } catch (error) {
        if (error instanceof ChildDelegationDenied) return null;
        throw error;
      }
      item.gateRevision = gate.revision + 1;
      item.toolsHeld = target.held;
      item.updatedAt = this.clock.now();
      return JSON.parse(JSON.stringify(item)) as SubagentRecord;
    }, CTX);
    if (!updated) return false;
    this.emitSubagentUpdate(tb, updated);
    return true;
  }

  async stopSubagent(
    row: ThreadRow,
    subagentId: string,
    authorize?: () => boolean,
  ): Promise<boolean | 'stopping'> {
    const tb = this.threads.get(row.key);
    if (!tb || tb.broken || tb.row.sessionId !== row.sessionId) return false;
    const stopped = await stopAssignment(
      tb.harness,
      subagentId,
      {
        actor: 'human',
        now: () => this.clock.now(),
        release: (id) => this.releaseEphemeral(tb, id),
        current: () =>
          authorize?.() !== false &&
          this.threads.get(row.key) === tb &&
          !tb.broken &&
          tb.row.sessionId === row.sessionId,
      },
      CTX,
    );
    if (!stopped) return false;
    if (stopped.stopping) return 'stopping';
    this.emitSubagentUpdate(tb, stopped);
    return true;
  }

  async messageSubagent(
    row: ThreadRow,
    subagentId: string,
    text: string,
    steer = false,
    retryRun?: number,
    retryCreatedAt?: string,
    steerRun?: number,
    steerCreatedAt?: string,
    authorize?: () => boolean,
  ): Promise<boolean> {
    const tb = this.threads.get(row.key);
    if (
      !tb ||
      tb.broken ||
      tb.row.sessionId !== row.sessionId ||
      row.archived ||
      !text.trim()
    )
      return false;
    const admitted = await admitMessage(
      tb.harness,
      {
        actor: 'human',
        now: () => this.clock.now(),
        parentId: tb.row.profile,
        currentPeer: (meta) => this.currentPeer(tb.row, meta),
        current: () =>
          authorize?.() !== false &&
          this.threads.get(row.key) === tb &&
          !tb.broken &&
          tb.row.sessionId === row.sessionId &&
          !tb.row.archived,
        id: subagentId,
        text,
        steer,
        retryRun,
        retryCreatedAt,
        steerRun,
        steerCreatedAt,
      },
      CTX,
    );
    if (!admitted.ok) return false;
    const updated = admitted.record;
    this.emitSubagentUpdate(tb, updated);
    if (
      !tb.childWatches.has(updated.id) &&
      !tb.attachingChildWatches.has(updated.id)
    ) {
      void this.watchChildConversation(tb, updated);
    }
    return true;
  }

  private withKey<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.keyLocks.get(key) ?? Promise.resolve();
    const run = previous.then(work, work);
    const settled = run.then(
      () => {},
      () => {},
    );
    this.keyLocks.set(key, settled);
    void settled.then(() => {
      if (this.keyLocks.get(key) === settled) this.keyLocks.delete(key);
    });
    return run;
  }

  private async within<T>(
    work: Promise<T>,
    ms: number,
  ): Promise<{ value: T } | 'late'> {
    let timer: Handle | null = null;
    const late = new Promise<'late'>((resolve) => {
      timer = this.clock.after(ms, () => resolve('late'));
    });
    try {
      return await Promise.race([work.then((value) => ({ value })), late]);
    } finally {
      if (timer) this.clock.cancel(timer);
    }
  }
}

function workerGate(record: SubagentRecord): WorkerToolGate | undefined {
  if (
    record.mode !== 'background' ||
    record.stopping ||
    record.status !== 'running' ||
    !record.reporterTaskId
  )
    return undefined;
  return {
    run: runNumber(record),
    revision: record.gateRevision ?? 0,
    held: record.toolsHeld === true,
  };
}

function toSubagentStreamView(
  record: SubagentRecord,
  liveOverlay?: LiveSubagentState,
  includePendingReview = false,
): SubagentStreamView {
  const running = record.status === 'running';
  const usage =
    running &&
    liveOverlay &&
    liveOverlay.usage.totalTokens > (record.totalTokens ?? 0)
      ? liveOverlay.usage
      : record;
  return {
    id: record.id,
    parentId: null,
    role: record.role,
    ...(record.agent ? { agent: record.agent } : {}),
    title: record.title,
    model: record.model,
    isolation: record.isolation,
    mode: record.mode,
    status: record.status,
    run: runNumber(record),
    ...(record.stopping ? { stopping: true } : {}),
    ...(record.lastIntervention
      ? { lastIntervention: record.lastIntervention }
      : {}),
    ...(includePendingReview === true && record.pendingReview?.length
      ? { pendingReview: record.pendingReview }
      : {}),
    retryRun: retryableRun(record),
    toolGate: workerGate(record),
    maxTurns: record.maxTurns,
    ...(record.worktree
      ? {
          branch: record.worktree.branch,
          worktreePath: record.worktree.path,
        }
      : {}),
    currentTool: running
      ? (liveOverlay?.currentTool ?? record.currentTool ?? null)
      : null,
    ...(running && liveOverlay?.text ? { liveText: liveOverlay.text } : {}),
    toolCount: running
      ? Math.max(record.toolCount, liveOverlay?.toolCount ?? 0)
      : record.toolCount,
    turns: running
      ? Math.max(record.turns, liveOverlay?.turns ?? 0)
      : record.turns,
    costUsd: usage.costUsd,
    costEstimated: usage.costEstimated ?? false,
    totalTokens: usage.totalTokens ?? 0,
    createdAt: new Date(record.createdAt).toISOString(),
    updatedAt: new Date(record.updatedAt).toISOString(),
    finishedAt:
      record.finishedAt !== undefined
        ? new Date(record.finishedAt).toISOString()
        : null,
    handoff: record.handoff ?? null,
    error: record.error ?? null,
  };
}

function entriesToTranscript(
  entries: readonly EntryRecord[],
  liveText?: string,
): SubagentTranscriptItem[] {
  const items: SubagentTranscriptItem[] = [];
  for (const entry of entries) {
    for (const message of entry.model ?? []) {
      const timestamp =
        typeof message.timestamp === 'number'
          ? new Date(message.timestamp).toISOString()
          : undefined;
      if (message.role === 'user') {
        const text =
          typeof message.content === 'string'
            ? message.content
            : message.content
                .filter((b) => b.type === 'text')
                .map((b) => b.text)
                .join('\n');
        if (text.trim()) {
          items.push({
            id: `${entry.id}:user`,
            role: 'user',
            text: redact(text),
            ...(timestamp ? { timestamp } : {}),
          });
        }
      } else if (message.role === 'assistant') {
        const text = message.content
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('');
        if (text.trim()) {
          items.push({
            id: `${entry.id}:assistant`,
            role: 'assistant',
            text: redact(text),
            ...(timestamp ? { timestamp } : {}),
          });
        }
        for (const block of message.content) {
          if (block.type !== 'toolCall') continue;
          items.push({
            id: `${entry.id}:call:${block.id}`,
            role: 'tool',
            toolName: block.name,
            text: toolTitle(block.name, block.arguments),
            ...(timestamp ? { timestamp } : {}),
          });
        }
      } else if (message.role === 'toolResult') {
        const raw = message.content
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('\n');
        const cleaned = redact(raw).trim();
        const clipped =
          cleaned.length > 1_200 ? `${cleaned.slice(0, 1_199)}…` : cleaned;
        items.push({
          id: `${entry.id}:res:${message.toolCallId}`,
          role: 'tool',
          toolName: message.toolName,
          toolState: message.isError ? 'error' : 'complete',
          isError: message.isError,
          text: clipped,
          ...(timestamp ? { timestamp } : {}),
        });
      }
    }
  }
  if (liveText?.trim()) {
    items.push({
      id: 'live-partial',
      role: 'assistant',
      text: redact(liveText),
    });
  }
  return items;
}
