import { asMessage } from './events.ts';
import type { Attachment, Me, Message, Thread } from './types.ts';

export const PAGE_SIZE = 50;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: init?.method ?? 'GET',
      headers:
        init?.body === undefined
          ? { accept: 'application/json' }
          : { accept: 'application/json', 'content-type': 'application/json' },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(0, 'mate cannot be reached right now.');
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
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

export const api = {
  me: () => call<Me>('/api/me'),
  instructions: () => call<{ text: string }>('/api/instructions'),
  saveInstructions: (text: string) =>
    call<{ text: string }>('/api/instructions', {
      method: 'PUT',
      body: { text },
    }),

  threads: async (): Promise<Thread[]> =>
    (await call<{ threads?: Thread[] }>('/api/threads')).threads ?? [],

  createThread: async (body: {
    text: string;
    profile?: string;
    model?: string;
    attachments?: Attachment[];
  }): Promise<Thread> =>
    (
      await call<{ thread: Thread }>('/api/threads', {
        method: 'POST',
        body,
      })
    ).thread,

  messages: async (
    thread: string,
    before?: string,
    limit = PAGE_SIZE,
  ): Promise<{ messages: Message[]; hasEarlier: boolean }> => {
    const query = new URLSearchParams({ limit: String(limit) });
    if (before) query.set('before', before);
    const path = `/api/threads/${encodeURIComponent(thread)}/messages?${query}`;
    const page = await call<{ messages?: unknown; hasEarlier?: boolean }>(path);
    return {
      messages: messages(page.messages),
      hasEarlier: page.hasEarlier === true,
    };
  },

  send: async (
    thread: string,
    body: { text: string; attachments?: Attachment[] },
  ): Promise<Message | null> =>
    asMessage(
      (
        await call<{ message?: unknown }>(
          `/api/threads/${encodeURIComponent(thread)}/messages`,
          { method: 'POST', body },
        )
      ).message,
    ),

  stop: (thread: string) =>
    call<object>(`/api/threads/${encodeURIComponent(thread)}/stop`, {
      method: 'POST',
    }),

  eventsUrl: (thread: string) =>
    `/api/threads/${encodeURIComponent(thread)}/events`,
};
