import { useSyncExternalStore } from 'react';
import { usePoll } from '../../../poll.ts';
import { ApiError, api } from './api.ts';
import type { Me, Thread } from './types.ts';

export interface SessionsState {
  readonly me: Me | null;
  readonly threads: readonly Thread[];
  readonly loading: boolean;
  readonly unavailable: boolean;
  readonly drawerOpen: boolean;
}

const INITIAL_STATE: SessionsState = {
  me: null,
  threads: [],
  loading: true,
  unavailable: false,
  drawerOpen: false,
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
    loading: false,
    unavailable: false,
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

export function setSessionsDrawerOpen(open: boolean): void {
  setState((prev) =>
    prev.drawerOpen === open ? prev : { ...prev, drawerOpen: open },
  );
}

export function resetSessionsStore(): void {
  state = INITIAL_STATE;
  emit();
}

export function useSessionsDrawer(): readonly [
  boolean,
  (open: boolean) => void,
] {
  const snapshot = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot,
  );
  return [snapshot.drawerOpen, setSessionsDrawerOpen] as const;
}

export function hasActiveSession(threads: readonly Thread[]): boolean {
  return threads.some(
    (thread) =>
      thread.state === 'running' ||
      thread.state === 'queued' ||
      (thread.callPeers?.length ?? 0) > 0,
  );
}

export function useRailSessions(enabled = true): SessionsState {
  const snapshot = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot,
  );

  const pollMs = !enabled
    ? null
    : snapshot.unavailable
      ? null
      : hasActiveSession(snapshot.threads)
        ? 3_000
        : 20_000;

  usePoll(
    async (signal) => {
      try {
        const [me, threads] = await Promise.all([api.me(), api.threads()]);
        if (signal.aborted) return;
        setState((prev) => ({
          ...prev,
          me,
          threads,
          loading: false,
          unavailable: false,
        }));
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && error.status === 403) {
          setState((prev) => ({
            ...prev,
            loading: false,
            unavailable: true,
          }));
        } else {
          setState((prev) => ({
            ...prev,
            loading: false,
          }));
        }
      }
    },
    pollMs,
    [enabled],
  );

  return snapshot;
}
