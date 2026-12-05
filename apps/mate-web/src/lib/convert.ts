import type { ThreadMessageLike } from '@assistant-ui/react';
import type { LiveTurn, ThreadView } from './events.ts';
import type { Message, Outcome, ToolCall } from './types.ts';

export type Item =
  | { kind: 'message'; message: Message; imageUrl?: string }
  | { kind: 'live'; id: string; turn: LiveTurn };

export type Custom = {
  author?: string;
  outcome?: Outcome | null;
  status?: string | null;
  steps?: string[];
  tools?: ToolCall[];
};

export const LIVE_ID = 'live';

export function items(view: ThreadView, thread?: string): Item[] {
  const stored: Item[] = view.messages.map((message) => ({
    kind: 'message',
    message,
    ...(message.imageName && thread
      ? {
          imageUrl: `/api/threads/${encodeURIComponent(thread)}/images/${encodeURIComponent(message.id)}`,
        }
      : {}),
  }));
  if (!view.turn) return stored;
  return [...stored, { kind: 'live', id: LIVE_ID, turn: view.turn }];
}

const assistantContent = (text: string) =>
  text ? [{ type: 'text' as const, text }] : [];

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
      tools: item.turn.tools,
    };
    return {
      id: item.id,
      role: 'assistant',
      content: assistantContent(item.turn.text),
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
        content: [
          ...assistantContent(message.text),
          ...(item.imageUrl
            ? [{ type: 'image' as const, image: item.imageUrl }]
            : []),
        ],
        metadata: { custom: { author: message.author } satisfies Custom },
      };
    case 'notice':
      return {
        ...base,
        role: 'system',
        content: [{ type: 'text', text: message.text }],
      };
    case 'assistant': {
      const custom: Custom = {
        outcome: message.outcome,
        steps: message.steps,
        tools: message.tools,
      };
      return {
        ...base,
        role: 'assistant',
        content: assistantContent(message.text),
        status: status(message.outcome),
        metadata: { custom },
      };
    }
  }
}
