import { asMessage } from './events.ts';
import type {
  AdminOverview,
  Attachment,
  CodexSnapshot,
  EditableAdminSettings,
  Me,
  Message,
  Thread,
  UploadImage,
} from './types.ts';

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
  me: () => call<Me>('/api/mate/me'),
  instructions: () => call<{ text: string }>('/api/mate/instructions'),
  saveInstructions: (text: string) =>
    call<{ text: string }>('/api/mate/instructions', {
      method: 'PUT',
      body: { text },
    }),

  adminOverview: () => call<AdminOverview>('/api/mate/admin/overview'),
  startCodexLogin: async (): Promise<CodexSnapshot> =>
    (
      await call<{ codex: CodexSnapshot }>(
        '/api/mate/admin/providers/openai-codex/login',
        { method: 'POST' },
      )
    ).codex,
  cancelCodexLogin: async (): Promise<CodexSnapshot> =>
    (
      await call<{ codex: CodexSnapshot }>(
        '/api/mate/admin/providers/openai-codex/login',
        { method: 'DELETE' },
      )
    ).codex,
  logoutCodex: async (): Promise<CodexSnapshot> =>
    (
      await call<{ codex: CodexSnapshot }>(
        '/api/mate/admin/providers/openai-codex/logout',
        { method: 'POST' },
      )
    ).codex,
  testCodex: async (): Promise<CodexSnapshot> =>
    (
      await call<{ codex: CodexSnapshot }>(
        '/api/mate/admin/providers/openai-codex/test',
        { method: 'POST' },
      )
    ).codex,
  pauseRouting: async (minutes: number): Promise<CodexSnapshot> =>
    (
      await call<{ codex: CodexSnapshot }>('/api/mate/admin/routing/pause', {
        method: 'POST',
        body: { minutes },
      })
    ).codex,
  resumeRouting: async (): Promise<CodexSnapshot> =>
    (
      await call<{ codex: CodexSnapshot }>('/api/mate/admin/routing/resume', {
        method: 'POST',
      })
    ).codex,
  updateAdminSettings: (patch: EditableAdminSettings) =>
    call<AdminOverview>('/api/mate/admin/settings', {
      method: 'PATCH',
      body: patch,
    }),
  triggerAutomation: (job: 'custodian' | 'dreams') =>
    call<{ started: boolean; threadId?: string }>(
      `/api/mate/admin/automation/${job}/run`,
      { method: 'POST' },
    ),

  threads: async (): Promise<Thread[]> =>
    (await call<{ threads?: Thread[] }>('/api/mate/threads')).threads ?? [],

  createThread: async (body: {
    text: string;
    profile?: string;
    model?: string;
    attachments?: Attachment[];
    image?: UploadImage;
  }): Promise<Thread> =>
    (
      await call<{ thread: Thread }>('/api/mate/threads', {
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
    const path = `/api/mate/threads/${encodeURIComponent(thread)}/messages?${query}`;
    const page = await call<{ messages?: unknown; hasEarlier?: boolean }>(path);
    return {
      messages: messages(page.messages),
      hasEarlier: page.hasEarlier === true,
    };
  },

  send: async (
    thread: string,
    body: { text: string; attachments?: Attachment[]; image?: UploadImage },
  ): Promise<Message | null> =>
    asMessage(
      (
        await call<{ message?: unknown }>(
          `/api/mate/threads/${encodeURIComponent(thread)}/messages`,
          { method: 'POST', body },
        )
      ).message,
    ),

  stop: (thread: string) =>
    call<object>(`/api/mate/threads/${encodeURIComponent(thread)}/stop`, {
      method: 'POST',
    }),

  eventsUrl: (thread: string) =>
    `/api/mate/threads/${encodeURIComponent(thread)}/events`,
};
