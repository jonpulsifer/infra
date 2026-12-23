import type {
  ArtifactEvent,
  ArtifactVisibility,
  ContextInspector,
  Message,
  PresenceState,
  SandboxState,
  SnapshotEvent,
  SubagentHandoff,
  SubagentIsolation,
  SubagentStatus,
  SubagentSummary,
  ThreadSnapshot,
  ToolCall,
  ToolCallSubagentSummary,
} from './types.ts';

export const EVENT_TYPES = [
  'message',
  'working',
  'live',
  'tool',
  'step',
  'subagent',
  'final',
  'notice',
  'delivery',
  'reset',
  'state',
  'artifact',
  'snapshot',
  'presence',
] as const;

export type ThreadEvent =
  | { type: 'message'; message: Message }
  | { type: 'working' }
  | {
      type: 'state';
      busy: boolean;
      sandbox?: string | null;
      sandboxState?: SandboxState;
      activeSnapshotId?: string | null;
      workerMetricsUrl?: string | null;
    }
  | { type: 'live'; text: string; status: string | null }
  | { type: 'tool'; tool: ToolCall }
  | { type: 'step'; text: string }
  | { type: 'subagent'; subagent: SubagentSummary }
  | { type: 'final'; message: Message }
  | { type: 'delivery'; text: string | null }
  | { type: 'notice'; text: string | null }
  | { type: 'reset' }
  | { type: 'artifact'; artifact: ArtifactEvent }
  | { type: 'snapshot'; snapshot: SnapshotEvent }
  | { type: 'presence'; presence: PresenceState };

export type LiveTurn = {
  text: string;
  status: string | null;
  tools: ToolCall[];
  steps: string[];
};

export type ThreadView = {
  messages: Message[];
  turn: LiveTurn | null;
  awaiting: boolean;
  delivery?: string | null;
  notice: string | null;
  stale: boolean;
  sandbox?: string | null;
  sandboxState?: SandboxState;
  activeSnapshotId?: string | null;
  workerMetricsUrl?: string | null;
};

export const emptyView = (awaiting = false): ThreadView => ({
  messages: [],
  turn: null,
  awaiting,
  notice: null,
  stale: false,
});

export const isRunning = (view: ThreadView): boolean =>
  view.awaiting || view.turn !== null;

export function runningModel(view: ThreadView): string | null {
  const steps = view.turn?.steps ?? [];
  for (let index = steps.length - 1; index >= 0; index--) {
    const step = steps[index] ?? '';
    if (step.startsWith('Model: '))
      return (
        step.slice('Model: '.length).split(' · Fallback:', 1)[0]?.trim() || null
      );
  }
  return null;
}

const time = (message: Message): number => {
  const parsed = Date.parse(message.createdAt);
  return Number.isNaN(parsed) ? Number.POSITIVE_INFINITY : parsed;
};

export function mergeMessages(
  current: readonly Message[],
  incoming: readonly Message[],
): Message[] {
  const byId = new Map<string, Message>();
  for (const message of current) byId.set(message.id, message);
  for (const message of incoming) {
    const prev = byId.get(message.id);
    if (!prev) {
      byId.set(message.id, message);
      continue;
    }
    byId.set(message.id, {
      ...message,
      ...(message.role === 'assistant' &&
      prev.role === 'assistant' &&
      !message.authorName &&
      prev.authorName
        ? { authorName: prev.authorName }
        : {}),
      tools: message.tools.length > 0 ? message.tools : prev.tools,
      steps: message.steps.length > 0 ? message.steps : prev.steps,
      outcome: message.outcome ?? prev.outcome,
    });
  }
  return [...byId.values()]
    .map((message, index) => ({ message, index }))
    .sort((a, b) => time(a.message) - time(b.message) || a.index - b.index)
    .map(({ message }) => message);
}

const blankTurn = (): LiveTurn => ({
  text: '',
  status: null,
  tools: [],
  steps: [],
});

function upsertTool(tools: readonly ToolCall[], tool: ToolCall): ToolCall[] {
  const index = tools.findIndex((t) => t.id === tool.id);
  if (index === -1) return [...tools, tool];
  return tools.map((t, i) => (i === index ? tool : t));
}

const endsTurn = (message: Message): boolean =>
  message.role === 'notice' ||
  (message.role === 'assistant' && message.outcome !== null);

export function reduce(view: ThreadView, event: ThreadEvent): ThreadView {
  switch (event.type) {
    case 'message': {
      const messages = mergeMessages(view.messages, [event.message]);
      if (!endsTurn(event.message)) return { ...view, messages };
      return { ...view, messages, turn: null, awaiting: false };
    }
    case 'state':
      if (
        !event.busy &&
        !isRunning(view) &&
        event.sandbox === undefined &&
        event.sandboxState === undefined &&
        event.activeSnapshotId === undefined &&
        event.workerMetricsUrl === undefined
      )
        return view;
      return {
        ...view,
        ...(event.busy
          ? { awaiting: view.turn === null }
          : { turn: null, awaiting: false }),
        ...(event.sandbox !== undefined
          ? {
              sandbox: event.sandbox,
              sandboxState: event.sandbox
                ? ('active' as const)
                : ('none' as const),
              activeSnapshotId: null,
            }
          : {}),
        ...(event.sandboxState !== undefined
          ? { sandboxState: event.sandboxState }
          : {}),
        ...(event.activeSnapshotId !== undefined
          ? { activeSnapshotId: event.activeSnapshotId }
          : {}),
        ...(event.workerMetricsUrl !== undefined
          ? { workerMetricsUrl: event.workerMetricsUrl }
          : {}),
      };
    case 'working':
      return { ...view, turn: blankTurn(), awaiting: false };
    case 'live':
      return {
        ...view,
        turn: {
          ...(view.turn ?? blankTurn()),
          text: event.text,
          status: event.status,
        },
      };
    case 'tool': {
      const turn = view.turn ?? blankTurn();
      return {
        ...view,
        turn: { ...turn, tools: upsertTool(turn.tools, event.tool) },
      };
    }
    case 'step': {
      const turn = view.turn ?? blankTurn();
      return { ...view, turn: { ...turn, steps: [...turn.steps, event.text] } };
    }
    case 'final':
      return {
        ...view,
        messages: mergeMessages(view.messages, [event.message]),
        turn: null,
        awaiting: false,
      };
    case 'delivery':
      return { ...view, delivery: event.text };
    case 'notice':
      return { ...view, notice: event.text };
    case 'reset':
      return { ...emptyView(), stale: true };
    case 'artifact':
    case 'snapshot':
    case 'presence':
    case 'subagent':
      return view;
  }
}

export function compareAssignment(a: SubagentSummary, b: SubagentSummary) {
  const created = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (created) return created;
  if (a.run !== undefined && b.run !== undefined) {
    if (a.run !== b.run) return a.run - b.run;
    const phase = (item: SubagentSummary) =>
      item.status === 'aborted'
        ? 3
        : item.stopping
          ? 2
          : item.status === 'running'
            ? 0
            : 1;
    const progress = phase(a) - phase(b);
    if (progress) return progress;
  }
  return Date.parse(a.updatedAt) - Date.parse(b.updatedAt) || 0;
}

export function mergeSubagents(
  current: readonly SubagentSummary[],
  incoming: readonly SubagentSummary[],
  atRequest: readonly SubagentSummary[],
): SubagentSummary[] {
  const before = new Set(atRequest);
  const byId = new Map(current.map((item) => [item.id, item]));
  for (const item of incoming) {
    const previous = byId.get(item.id);
    if (previous) {
      const order = compareAssignment(item, previous);
      if (order < 0 || (order === 0 && !before.has(previous))) continue;
    }
    byId.set(item.id, item);
  }
  return [...byId.values()].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
}

export function upsertSubagent(
  current: readonly SubagentSummary[],
  incoming: SubagentSummary,
): SubagentSummary[] {
  return mergeSubagents(current, [incoming], current);
}

export function loaded(
  view: ThreadView,
  messages: readonly Message[],
): ThreadView {
  return { ...view, messages: mergeMessages(messages, view.messages) };
}

export function refetched(
  view: ThreadView,
  messages: readonly Message[],
): ThreadView {
  return { ...loaded(view, messages), stale: false };
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const text = (value: unknown): string =>
  typeof value === 'string' ? value : '';

const subagentStatusOf = (value: unknown): SubagentStatus =>
  value === 'idle' ||
  value === 'done' ||
  value === 'failed' ||
  value === 'aborted'
    ? value
    : 'running';

const isolationOf = (value: unknown): SubagentIsolation =>
  value === 'worktree' || value === 'ephemeral-sandbox' ? value : 'shared';

const stringList = (value: unknown): string[] | undefined =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : undefined;

function asToolSubagent(value: unknown): ToolCallSubagentSummary | undefined {
  const v = record(value);
  if (!v || typeof v.id !== 'string' || typeof v.role !== 'string') {
    return undefined;
  }
  return {
    id: v.id,
    role: v.role,
    ...(typeof v.agent === 'string' ? { agent: v.agent } : {}),
    ...(typeof v.model === 'string' ? { model: v.model } : {}),
    ...(v.isolation === 'shared' ||
    v.isolation === 'worktree' ||
    v.isolation === 'ephemeral-sandbox'
      ? { isolation: v.isolation }
      : {}),
    status: subagentStatusOf(v.status),
    ...(v.branch === null || typeof v.branch === 'string'
      ? { branch: v.branch }
      : {}),
    ...(v.currentTool === null || typeof v.currentTool === 'string'
      ? { currentTool: v.currentTool }
      : {}),
    ...(typeof v.toolCount === 'number' ? { toolCount: v.toolCount } : {}),
    ...(typeof v.turns === 'number' ? { turns: v.turns } : {}),
    ...usageFields(v),
    ...(typeof v.costUsd === 'number' ? { costUsd: v.costUsd } : {}),
    ...(v.summary === null || typeof v.summary === 'string'
      ? { summary: v.summary }
      : {}),
  };
}

function asSubagentHandoff(value: unknown): SubagentHandoff | null {
  const v = record(value);
  if (!v || typeof v.summary !== 'string') return null;
  const status =
    v.status === 'partial' || v.status === 'blocked' || v.status === 'failed'
      ? v.status
      : 'complete';
  const findings = stringList(v.findings);
  const filesChanged = stringList(v.filesChanged);
  const verification = stringList(v.verification);
  const nextSteps = stringList(v.nextSteps);
  const artifacts = stringList(v.artifacts);
  return {
    summary: v.summary,
    status,
    ...(findings ? { findings } : {}),
    ...(filesChanged ? { filesChanged } : {}),
    ...(verification ? { verification } : {}),
    ...(nextSteps ? { nextSteps } : {}),
    ...(artifacts ? { artifacts } : {}),
    source: v.source === 'text-fallback' ? 'text-fallback' : 'structured',
  };
}

export function asSubagent(value: unknown): SubagentSummary | null {
  const v = record(value);
  if (!v || typeof v.id !== 'string' || typeof v.role !== 'string') return null;
  const gate = record(v.toolGate);
  const pendingReview = stringList(v.pendingReview);
  return {
    id: v.id,
    parentId: typeof v.parentId === 'string' ? v.parentId : null,
    role: v.role,
    ...(typeof v.agent === 'string' ? { agent: v.agent } : {}),
    title: text(v.title) || v.role,
    model: text(v.model),
    isolation: isolationOf(v.isolation),
    mode: v.mode === 'background' ? 'background' : 'foreground',
    status: subagentStatusOf(v.status),
    ...(typeof v.stopping === 'boolean' ? { stopping: v.stopping } : {}),
    ...(isCount(v.run) && v.run > 0 ? { run: v.run } : {}),
    ...(pendingReview ? { pendingReview } : {}),
    ...(typeof v.lastIntervention === 'string'
      ? { lastIntervention: v.lastIntervention }
      : {}),
    ...(v.mode === 'background' &&
    v.status === 'failed' &&
    isCount(v.retryRun) &&
    v.retryRun > 0
      ? { retryRun: v.retryRun }
      : {}),
    ...(v.mode === 'background' &&
    v.status === 'running' &&
    gate &&
    isCount(gate.run) &&
    gate.run > 0 &&
    isCount(gate.revision) &&
    typeof gate.held === 'boolean'
      ? {
          toolGate: { run: gate.run, revision: gate.revision, held: gate.held },
        }
      : {}),
    ...(v.branch === null || typeof v.branch === 'string'
      ? { branch: v.branch }
      : {}),
    ...(v.worktreePath === null || typeof v.worktreePath === 'string'
      ? { worktreePath: v.worktreePath }
      : {}),
    ...(v.currentTool === null || typeof v.currentTool === 'string'
      ? { currentTool: v.currentTool }
      : {}),
    ...(typeof v.liveText === 'string' ? { liveText: v.liveText } : {}),
    toolCount: typeof v.toolCount === 'number' ? v.toolCount : 0,
    ...(isCount(v.maxTurns) && v.maxTurns > 0 ? { maxTurns: v.maxTurns } : {}),
    turns: typeof v.turns === 'number' ? v.turns : 0,
    ...usageFields(v),
    costUsd: typeof v.costUsd === 'number' ? v.costUsd : 0,
    createdAt: text(v.createdAt),
    updatedAt: text(v.updatedAt),
    ...(v.finishedAt === null || typeof v.finishedAt === 'string'
      ? { finishedAt: v.finishedAt }
      : {}),
    handoff: asSubagentHandoff(v.handoff),
    ...(v.error === null || typeof v.error === 'string'
      ? { error: v.error }
      : {}),
  };
}

function isCount(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
}

function isPromptTier(
  value: unknown,
): value is ContextInspector['tiers'][number] {
  return (
    value === 1 || value === 2 || value === 3 || value === 4 || value === 5
  );
}

function asContextInspector(value: unknown): ContextInspector | undefined {
  const data = record(value);
  if (
    !data ||
    Object.keys(data).length !==
      (Object.hasOwn(data, 'teamMemory') ? 12 : 11) ||
    (Object.hasOwn(data, 'teamMemory') && typeof data.teamMemory !== 'boolean')
  )
    return undefined;
  const {
    tiers,
    skills,
    repositoryInstructions,
    repositorySkills,
    agentMemory,
    sharedMemory,
    customPersona,
    agentInstructions,
    tools,
    shell,
    delegation,
  } = data;
  if (!Array.isArray(tiers) || tiers.length > 5) return undefined;
  const promptTiers = [...tiers];
  if (
    !promptTiers.every(isPromptTier) ||
    new Set(promptTiers).size !== promptTiers.length ||
    !isCount(skills) ||
    !isCount(repositoryInstructions) ||
    !isCount(repositorySkills) ||
    !isCount(tools) ||
    typeof agentMemory !== 'boolean' ||
    typeof sharedMemory !== 'boolean' ||
    typeof customPersona !== 'boolean' ||
    typeof agentInstructions !== 'boolean' ||
    typeof shell !== 'boolean' ||
    typeof delegation !== 'boolean'
  )
    return undefined;
  return {
    tiers: promptTiers,
    ...(typeof data.teamMemory === 'boolean'
      ? { teamMemory: data.teamMemory }
      : {}),
    skills,
    repositoryInstructions,
    repositorySkills,
    agentMemory,
    sharedMemory,
    customPersona,
    agentInstructions,
    tools,
    shell,
    delegation,
  };
}

type SnapshotDetails = {
  memory: 'included' | 'not included' | 'unknown';
  outsideBaseList: string[];
};
export const snapshotDetails = new WeakMap<ContextInspector, SnapshotDetails>();
function asTool(value: unknown): ToolCall | null {
  const v = record(value);
  if (!v || typeof v.id !== 'string') return null;
  const state =
    v.state === 'complete' || v.state === 'error' ? v.state : 'in_progress';
  const diagnostic = state === 'error' ? text(v.diagnostic).trim() : '';
  const { failure, afterSteps, durationMs, retryOf } = v;
  const tests = record(v.tests);
  const context = record(v.context);
  const inspector = asContextInspector(context?.inspector);
  const details = record(v.snapshotDetails);
  if (inspector && details && Object.keys(details).length === 2) {
    const { memory, outsideBaseList } = details;
    if (
      (memory === 'included' ||
        memory === 'not included' ||
        memory === 'unknown') &&
      Array.isArray(outsideBaseList) &&
      outsideBaseList.length <= 4 &&
      new Set(outsideBaseList).size === outsideBaseList.length &&
      outsideBaseList.every((name) =>
        ['read', 'write', 'edit', 'bash'].includes(name),
      )
    )
      snapshotDetails.set(inspector, { memory, outsideBaseList });
  }
  const subagent = asToolSubagent(v.subagent);
  return {
    id: v.id,
    title: text(v.title) || 'tool',
    ...(v.id === 'context' &&
    typeof context?.used === 'number' &&
    context.used >= 0 &&
    typeof context.limit === 'number' &&
    context.limit > 0
      ? {
          context: {
            used: context.used,
            limit: context.limit,
            ...(inspector && { inspector }),
            ...(Array.isArray(context.sizes) && {
              sizes: context.sizes.flatMap((item) => {
                const row = record(item);
                return typeof row?.label === 'string' &&
                  typeof row.tokens === 'number' &&
                  Number.isSafeInteger(row.tokens) &&
                  row.tokens >= 0
                  ? [{ label: row.label, tokens: row.tokens }]
                  : [];
              }),
            }),
          },
        }
      : {}),
    state,
    ...(diagnostic && { diagnostic }),
    ...(state !== 'in_progress' &&
      isCount(durationMs) &&
      durationMs > 0 && { durationMs }),
    ...(state === 'complete' &&
      Array.isArray(retryOf) &&
      retryOf.every((id) => typeof id === 'string') && { retryOf }),
    ...(state !== 'in_progress' &&
      tests &&
      isCount(tests.passed) &&
      isCount(tests.failed) &&
      isCount(tests.skipped) && {
        tests: {
          passed: tests.passed,
          failed: tests.failed,
          skipped: tests.skipped,
        },
      }),
    ...(state === 'error' &&
      (failure === 'failed' ||
        failure === 'interrupted' ||
        failure === 'unknown') && { failure }),
    ...(isCount(afterSteps) && { afterSteps }),
    ...(typeof v.subagentId === 'string' ? { subagentId: v.subagentId } : {}),
    ...(subagent ? { subagent } : {}),
  };
}

export function asMessage(value: unknown): Message | null {
  const v = record(value);
  if (!v || typeof v.id !== 'string') return null;
  const role =
    v.role === 'user' || v.role === 'notice' ? v.role : ('assistant' as const);
  const outcome =
    v.outcome === 'done' || v.outcome === 'stopped' || v.outcome === 'failed'
      ? v.outcome
      : null;
  return {
    id: v.id,
    role,
    author: text(v.author),
    ...(typeof v.authorId === 'string' ? { authorId: v.authorId } : {}),
    ...(typeof v.authorName === 'string' ? { authorName: v.authorName } : {}),
    ...(v.kind === 'prompt' || v.kind === 'note' ? { kind: v.kind } : {}),
    text: text(v.text),
    ...(typeof v.imageName === 'string' ? { imageName: v.imageName } : {}),
    ...(Array.isArray(v.imageNames)
      ? {
          imageNames: v.imageNames.filter(
            (name): name is string => typeof name === 'string',
          ),
        }
      : {}),
    tools: Array.isArray(v.tools)
      ? v.tools.map(asTool).filter((t): t is ToolCall => t !== null)
      : [],
    steps: Array.isArray(v.steps)
      ? v.steps.filter((s): s is string => typeof s === 'string')
      : [],
    outcome,
    createdAt: text(v.createdAt),
  };
}

export function parseEvent(type: string, data: string): ThreadEvent | null {
  let body: unknown;
  try {
    body = data ? JSON.parse(data) : {};
  } catch {
    return null;
  }
  const v = record(body) ?? {};
  switch (type) {
    case 'message':
    case 'final': {
      const message = asMessage(body);
      return message ? { type, message } : null;
    }
    case 'state':
      return typeof v.busy === 'boolean'
        ? {
            type,
            busy: v.busy,
            ...(v.sandbox === null || typeof v.sandbox === 'string'
              ? { sandbox: v.sandbox }
              : {}),
            ...(v.sandboxState === 'active' ||
            v.sandboxState === 'suspended' ||
            v.sandboxState === 'snapshotted' ||
            v.sandboxState === 'none'
              ? { sandboxState: v.sandboxState }
              : {}),
            ...(v.activeSnapshotId === null ||
            typeof v.activeSnapshotId === 'string'
              ? { activeSnapshotId: v.activeSnapshotId }
              : {}),
            ...(v.workerMetricsUrl === null ||
            typeof v.workerMetricsUrl === 'string'
              ? { workerMetricsUrl: v.workerMetricsUrl }
              : {}),
          }
        : null;
    case 'working':
    case 'reset':
      return { type };
    case 'live':
      return {
        type,
        text: text(v.text),
        status: typeof v.status === 'string' && v.status ? v.status : null,
      };
    case 'tool': {
      const tool = asTool(body);
      return tool ? { type, tool } : null;
    }
    case 'step':
      return { type, text: text(v.text) };
    case 'subagent': {
      const subagent = asSubagent(body);
      return subagent ? { type: 'subagent', subagent } : null;
    }
    case 'delivery':
    case 'notice':
      return { type, text: typeof v.text === 'string' ? v.text : null };
    case 'artifact': {
      if (typeof v.site !== 'string' || !v.site) return null;
      const vis: ArtifactVisibility =
        v.visibility === 'private' ||
        v.visibility === 'household' ||
        v.visibility === 'public'
          ? v.visibility
          : 'unlisted';
      const filesChanged = Array.isArray(v.filesChanged)
        ? v.filesChanged.filter((f): f is string => typeof f === 'string')
        : undefined;
      return {
        type: 'artifact',
        artifact: {
          site: v.site,
          url: text(v.url),
          title: typeof v.title === 'string' ? v.title : null,
          visibility: vis,
          version: typeof v.version === 'number' ? v.version : 1,
          pinnedToOps: v.pinnedToOps === true,
          pinnedTitle: typeof v.pinnedTitle === 'string' ? v.pinnedTitle : null,
          ...(filesChanged ? { filesChanged } : {}),
          ...(v.deleted === true ? { deleted: true } : {}),
        },
      };
    }
    case 'snapshot': {
      if (v.action === 'deleted' && typeof v.snapshotId === 'string') {
        return {
          type: 'snapshot',
          snapshot: { action: 'deleted', snapshotId: v.snapshotId },
        };
      }
      if (
        (v.action === 'created' || v.action === 'restored') &&
        typeof v.snapshot === 'object' &&
        v.snapshot !== null &&
        typeof (v.snapshot as ThreadSnapshot).id === 'string'
      ) {
        return {
          type: 'snapshot',
          snapshot: {
            action: v.action,
            snapshot: v.snapshot as ThreadSnapshot,
          },
        };
      }
      return null;
    }
    case 'presence': {
      const participants = Array.isArray(v.participants)
        ? v.participants
            .map(record)
            .filter((p): p is Record<string, unknown> => p !== null)
            .map((p) => ({
              personId: text(p.personId),
              name: text(p.name),
              ...(typeof p.joinedAt === 'number'
                ? { joinedAt: p.joinedAt }
                : {}),
            }))
            .filter((p) => Boolean(p.personId))
        : [];
      const typing = Array.isArray(v.typing)
        ? v.typing
            .map(record)
            .filter((p): p is Record<string, unknown> => p !== null)
            .map((p) => ({
              personId: text(p.personId),
              name: text(p.name),
            }))
            .filter((p) => Boolean(p.personId))
        : [];
      return { type: 'presence', presence: { participants, typing } };
    }
    default:
      return null;
  }
}

function usageFields(v: Record<string, unknown>) {
  return {
    ...(typeof v.costEstimated === 'boolean'
      ? { costEstimated: v.costEstimated }
      : {}),
    ...(typeof v.totalTokens === 'number'
      ? { totalTokens: v.totalTokens }
      : {}),
  };
}

export function subagentUsageLabel(
  item: Partial<
    Pick<SubagentSummary, 'costUsd' | 'costEstimated' | 'totalTokens'>
  >,
) {
  const amount = item.costUsd;
  if (amount && amount > 0)
    return (
      (item.costEstimated ? 'est. ' : '') +
      (amount < 0.0001 ? '<$0.0001' : `$${amount.toFixed(4)}`)
    );
  return item.totalTokens && item.totalTokens > 0
    ? `${item.totalTokens.toLocaleString('en-US')} tokens`
    : '—';
}
