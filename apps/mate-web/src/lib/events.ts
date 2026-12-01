import type { Message, ToolCall } from './types.ts';

export const EVENT_TYPES = [
  'message',
  'working',
  'live',
  'tool',
  'step',
  'final',
  'notice',
  'reset',
] as const;

export type ThreadEvent =
  | { type: 'message'; message: Message }
  | { type: 'working' }
  | { type: 'live'; text: string; status: string | null }
  | { type: 'tool'; tool: ToolCall }
  | { type: 'step'; text: string }
  | { type: 'final'; message: Message }
  | { type: 'notice'; text: string | null }
  | { type: 'reset' };

/** The turn in flight: the answer so far, its status line, tools and steps. */
export type LiveTurn = {
  text: string;
  status: string | null;
  tools: ToolCall[];
  steps: string[];
};

export type ThreadView = {
  messages: Message[];
  turn: LiveTurn | null;
  /** A turn was asked for and has not finished; the server may not have started it. */
  awaiting: boolean;
  notice: string | null;
  /** The event ring moved past this client: the messages must be refetched. */
  stale: boolean;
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

const time = (message: Message): number => {
  const parsed = Date.parse(message.createdAt);
  return Number.isNaN(parsed) ? Number.POSITIVE_INFINITY : parsed;
};

/** Messages by id, the later copy winning, oldest first. */
export function mergeMessages(
  current: readonly Message[],
  incoming: readonly Message[],
): Message[] {
  const byId = new Map<string, Message>();
  for (const message of current) byId.set(message.id, message);
  for (const message of incoming) byId.set(message.id, message);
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

/** A stored message that ends the turn in flight. */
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
  }
}

/** The messages a fetch returned, merged with what events already delivered. */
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

/** After a reset: the fetched page replaces what this client held. */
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
  return { id: v.id, title: text(v.title) || 'tool', state };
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
    text: text(v.text),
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

/** One SSE frame as an event, or null when it is malformed or unknown. */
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
    default:
      return null;
  }
}
