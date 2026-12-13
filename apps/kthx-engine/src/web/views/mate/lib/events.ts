import type {
  ArtifactEvent,
  ArtifactVisibility,
  Message,
  PresenceState,
  SandboxState,
  SnapshotEvent,
  ThreadSnapshot,
  ToolCall,
} from './types.ts';

export const EVENT_TYPES = [
  'message',
  'working',
  'live',
  'tool',
  'step',
  'final',
  'notice',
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
  | { type: 'final'; message: Message }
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
    if (step.startsWith('Model: ')) return step.slice('Model: '.length).trim();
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
      return event.busy
        ? {
            ...view,
            awaiting: view.turn === null,
            ...(event.sandbox !== undefined ? { sandbox: event.sandbox } : {}),
            ...(event.sandboxState !== undefined
              ? { sandboxState: event.sandboxState }
              : {}),
            ...(event.activeSnapshotId !== undefined
              ? { activeSnapshotId: event.activeSnapshotId }
              : {}),
            ...(event.workerMetricsUrl !== undefined
              ? { workerMetricsUrl: event.workerMetricsUrl }
              : {}),
          }
        : {
            ...view,
            turn: null,
            awaiting: false,
            ...(event.sandbox !== undefined ? { sandbox: event.sandbox } : {}),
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
    case 'notice':
      return { ...view, notice: event.text };
    case 'reset':
      return { ...view, stale: true };
    case 'artifact':
    case 'snapshot':
    case 'presence':
      return view;
  }
}

export function loaded(
  view: ThreadView,
  messages: readonly Message[],
): ThreadView {
  return {
    ...view,
    messages: mergeMessages(view.messages, messages),
    stale: false,
  };
}

export function refetched(
  view: ThreadView,
  messages: readonly Message[],
): ThreadView {
  return { ...view, messages: mergeMessages([], messages), stale: false };
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const text = (value: unknown): string =>
  typeof value === 'string' ? value : '';

function asTool(value: unknown): ToolCall | null {
  const v = record(value);
  if (!v || typeof v.id !== 'string') return null;
  const state =
    v.state === 'complete' || v.state === 'error' ? v.state : 'in_progress';
  const diagnostic = state === 'error' ? text(v.diagnostic).trim() : '';
  const { failure, afterSteps } = v;
  return {
    id: v.id,
    title: text(v.title) || 'tool',
    state,
    ...(diagnostic && { diagnostic }),
    ...(state === 'error' &&
      (failure === 'failed' ||
        failure === 'interrupted' ||
        failure === 'unknown') && { failure }),
    ...(typeof afterSteps === 'number' &&
      Number.isSafeInteger(afterSteps) &&
      afterSteps >= 0 && { afterSteps }),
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
    case 'notice':
      return { type, text: typeof v.text === 'string' ? v.text : null };
    case 'artifact': {
      if (typeof v.site !== 'string' || !v.site) return null;
      const vis: ArtifactVisibility =
        v.visibility === 'household' || v.visibility === 'public'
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
