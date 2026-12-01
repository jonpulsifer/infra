import type { ThreadMessageLike } from '@assistant-ui/react';
import type { LiveTurn, ThreadView } from './events.ts';
import type { Message, Outcome, ToolCall } from './types.ts';

/** What the runtime holds: a stored message, or the turn in flight. */
export type Item =
  | { kind: 'message'; message: Message }
  | { kind: 'live'; id: string; turn: LiveTurn };

/** What the message components read from `metadata.custom`. */
export type Custom = {
  author?: string;
  outcome?: Outcome | null;
  status?: string | null;
  steps?: string[];
};

export const LIVE_ID = 'live';

export function items(view: ThreadView): Item[] {
  const stored: Item[] = view.messages.map((message) => ({
    kind: 'message',
    message,
  }));
  if (!view.turn) return stored;
  return [...stored, { kind: 'live', id: LIVE_ID, turn: view.turn }];
}

const toolPart = (tool: ToolCall) =>
  ({
    type: 'tool-call',
    toolCallId: tool.id,
    toolName: tool.title,
    args: { state: tool.state },
    result: tool.state === 'in_progress' ? undefined : tool.state,
    isError: tool.state === 'error',
  }) as const;

const assistantContent = (text: string, tools: readonly ToolCall[]) => [
  ...tools.map(toolPart),
  ...(text ? [{ type: 'text' as const, text }] : []),
];

function status(outcome: Outcome | null): ThreadMessageLike['status'] {
  switch (outcome) {
    case 'stopped':
      return { type: 'incomplete', reason: 'cancelled' };
    case 'failed':
      return { type: 'incomplete', reason: 'error' };
    case 'done':
      return { type: 'complete', reason: 'stop' };
    default:
      return { type: 'complete', reason: 'unknown' };
  }
}

const date = (iso: string): Date | undefined => {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
};

export function toThreadMessage(item: Item): ThreadMessageLike {
  if (item.kind === 'live') {
    const custom: Custom = {
      status: item.turn.status,
      steps: item.turn.steps,
    };
    return {
      id: item.id,
      role: 'assistant',
      content: assistantContent(item.turn.text, item.turn.tools),
      status: { type: 'running' },
      metadata: { custom },
    };
  }

  const { message } = item;
  const base = { id: message.id, createdAt: date(message.createdAt) };
  switch (message.role) {
    case 'user':
      return {
        ...base,
        role: 'user',
        content: [{ type: 'text', text: message.text }],
        metadata: { custom: { author: message.author } satisfies Custom },
      };
    case 'notice':
      return {
        ...base,
        role: 'system',
        content: [{ type: 'text', text: message.text }],
      };
    case 'assistant': {
      const custom: Custom = { outcome: message.outcome, steps: message.steps };
      return {
        ...base,
        role: 'assistant',
        content: assistantContent(message.text, message.tools),
        status: status(message.outcome),
        metadata: { custom },
      };
    }
  }
}
