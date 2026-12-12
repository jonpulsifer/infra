import { useSyncExternalStore } from 'react';
import { usePoll } from '../../../poll.ts';
import { ApiError, api } from './api.ts';
import type { Me, Thread } from './types.ts';

export interface SessionsState {
  readonly me: Me | null;
  readonly threads: readonly Thread[];
  readonly loading: boolean;
  readonly unavailable: boolean;
}

const INITIAL_STATE: SessionsState = {
  me: null,
  threads: [],
  loading: true,
  unavailable: false,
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
    loading: false,
    unavailable: false,
  }));
}

export function upsertMateThread(thread: Thread): void {
  setState((prev) => ({
    ...prev,
    threads: [thread, ...prev.threads.filter((item) => item.id !== thread.id)],
    loading: false,
    unavailable: false,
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

export function useRailSessions(enabled = true): SessionsState {
  const snapshot = useSessionSnapshot();
  const polling = enabled && !snapshot.unavailable;

  usePoll(
    async (signal) => {
      if (!polling) return;
      const me = await api.me();
      if (!signal.aborted) publishMateMe(me);
    },
    polling ? 60_000 : null,
  );

  usePoll(
    async (signal) => {
      if (!polling) return;
      try {
        const threads = await api.threads('web');
        if (signal.aborted) return;
        setState((prev) => ({
          ...prev,
          threads: [
            ...threads.filter((item) => !item.source),
            ...prev.threads.filter((item) => item.source),
          ],
          loading: false,
          unavailable: false,
        }));
      } catch (error) {
        if (signal.aborted) return;
        setState((prev) => ({
          ...prev,
          loading: false,
          unavailable: error instanceof ApiError && error.status === 403,
        }));
      }
    },
    polling ? (hasActiveSession(snapshot.threads) ? 3_000 : 5_000) : null,
  );

  usePoll(
    async (signal) => {
      if (!polling) return;
      const threads = await api.threads('external');
      if (signal.aborted) return;
      setState((prev) => ({
        ...prev,
        threads: [
          ...prev.threads.filter((item) => !item.source),
          ...threads.filter((item) => item.source),
        ],
      }));
    },
    polling ? (hasActiveSession(snapshot.threads) ? 5_000 : 10_000) : null,
  );

  return snapshot;
}
