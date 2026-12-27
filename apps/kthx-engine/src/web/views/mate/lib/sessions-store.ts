import { useSyncExternalStore } from 'react';
import { usePoll } from '../../../poll.ts';
import { ApiError, api } from './api.ts';
import type { Me, Thread } from './types.ts';

type ListState = 'loading' | 'ready' | 'failed' | 'refused';

export interface SessionsState {
  readonly me: Me | null;
  readonly threads: readonly Thread[];
  readonly web: ListState;
  readonly external: ListState;
}

const INITIAL_STATE: SessionsState = {
  me: null,
  threads: [],
  web: 'loading',
  external: 'loading',
};

let state: SessionsState = INITIAL_STATE;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function setState(updater: (prev: SessionsState) => SessionsState): void {
  const next = updater(state);
  if (next === state) return;
  state = next;
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): SessionsState {
  return state;
}

function getServerSnapshot(): SessionsState {
  return INITIAL_STATE;
}

export function publishMateMe(me: Me): void {
  setState((prev) => ({
    ...prev,
    me,
  }));
}

export function publishMateThreads(threads: readonly Thread[]): void {
  setState((prev) => ({
    ...prev,
    threads,
    web: 'ready',
    external: 'ready',
  }));
}

export function upsertMateThread(thread: Thread): void {
  setState((prev) => {
    const favourite =
      thread.favourite ??
      prev.threads.find((item) => item.id === thread.id)?.favourite;
    return {
      ...prev,
      threads: [
        { ...thread, favourite },
        ...prev.threads.filter((item) => item.id !== thread.id),
      ],
    };
  });
}

export function updateMateThreadPreferences(
  id: string,
  patch: Partial<
    Pick<Thread, 'archived' | 'favourite' | 'title' | 'topicPending'>
  >,
): void {
  setState((prev) => ({
    ...prev,
    threads: prev.threads.map((thread) =>
      thread.id === id ? { ...thread, ...patch } : thread,
    ),
  }));
}

export function resetSessionsStore(): void {
  state = INITIAL_STATE;
  emit();
}

export function hasActiveSession(threads: readonly Thread[]): boolean {
  return threads.some(
    (thread) =>
      thread.state === 'running' ||
      thread.state === 'queued' ||
      (thread.callPeers?.length ?? 0) > 0,
  );
}

export function useSessionSnapshot(): SessionsState {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

async function readScope(
  scope: 'web' | 'external',
  signal: AbortSignal,
): Promise<void> {
  try {
    const threads = await api.threads(scope);
    if (signal.aborted || state.web === 'refused') return;
    setState((prev) => ({
      ...prev,
      [scope]: 'ready',
      threads: [
        ...threads,
        ...prev.threads.filter(
          (item) => Boolean(item.source) === (scope === 'web'),
        ),
      ],
    }));
  } catch (error) {
    if (signal.aborted || state.web === 'refused') return;
    setState((prev) =>
      error instanceof ApiError && error.status === 403
        ? { ...INITIAL_STATE, web: 'refused' }
        : { ...prev, [scope]: 'failed' },
    );
  }
}

export function useRailSessions(enabled = true): SessionsState {
  const snapshot = useSessionSnapshot();
  const polling = enabled && snapshot.web !== 'refused';
  const live = hasActiveSession(snapshot.threads);

  usePoll(
    async (signal) => {
      if (!polling) return;
      const me = await api.me();
      if (!signal.aborted) publishMateMe(me);
    },
    polling ? 60_000 : null,
  );

  usePoll(
    (signal) => (polling ? readScope('web', signal) : Promise.resolve()),
    polling ? (live ? 3_000 : 5_000) : null,
  );

  usePoll(
    (signal) => (polling ? readScope('external', signal) : Promise.resolve()),
    polling ? (live ? 5_000 : 10_000) : null,
  );

  return snapshot;
}

export function useDefaultSprite() {
  return useSyncExternalStore(
    subscribe,
    () => state.me?.defaultSprite,
    () => undefined,
  );
}

export function patchMateSettings(
  me: Me,
  patch: Pick<
    Me,
    | 'personalProfile'
    | 'defaultSprite'
    | 'defaultModel'
    | 'spaces'
    | 'rexRegistry'
  >,
) {
  setState((prev) =>
    prev.me?.person.id === me.person.id
      ? { ...prev, me: { ...prev.me, ...patch } }
      : prev,
  );
}
