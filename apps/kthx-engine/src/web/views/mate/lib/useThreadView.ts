import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { onCrewResume } from '../../../crew.ts';
import { api } from './api.ts';
import { EVENT_TYPES, parseEvent } from './events.ts';
import { TurnRecovery } from './turn-recovery.ts';
import type { ArtifactEvent, PresenceState, SnapshotEvent } from './types.ts';

export function useThreadView(
  thread: string | null,
  busy: boolean,
  onTurnEnd: () => void,
  onArtifact?: (event: ArtifactEvent) => void,
  onPresence?: (presence: PresenceState) => void,
  onSnapshot?: (event: SnapshotEvent) => void,
) {
  const recovery = useMemo(() => new TurnRecovery(thread, api, busy), [thread]);
  const display = useSyncExternalStore(
    recovery.subscribe,
    recovery.snapshot,
    recovery.snapshot,
  );
  const handlers = useRef({ onTurnEnd, onArtifact, onPresence, onSnapshot });
  handlers.current = { onTurnEnd, onArtifact, onPresence, onSnapshot };

  useEffect(() => {
    if (busy) recovery.hintBusy();
  }, [busy, recovery]);

  useEffect(() => {
    if (!thread) return;
    recovery.open();
    const stop = watchThread(
      thread,
      recovery.open,
      (offline) => {
        if (offline) recovery.disconnect();
      },
      (type, event, restart) => {
        const parsed = parseEvent(type, (event as MessageEvent<string>).data);
        if (!parsed) return;
        recovery.receive(parsed, restart);
        const { onTurnEnd, onArtifact, onPresence, onSnapshot } =
          handlers.current;
        if (parsed.type === 'final') onTurnEnd();
        if (parsed.type === 'artifact') onArtifact?.(parsed.artifact);
        if (parsed.type === 'presence') onPresence?.(parsed.presence);
        if (parsed.type === 'snapshot') onSnapshot?.(parsed.snapshot);
      },
    );
    return () => {
      stop();
      recovery.close();
    };
  }, [thread, recovery]);

  return {
    ...display,
    loadEarlier: recovery.loadEarlier,
    refreshSubagents: recovery.refreshSubagents,
    awaiting: recovery.awaiting,
    add: recovery.add,
  };
}

export function watchThread(
  thread: string,
  onOpen: () => void,
  onDisconnect: (offline: boolean) => void,
  onEvent: (
    type: (typeof EVENT_TYPES)[number],
    event: Event,
    restart: () => void,
  ) => void,
  silenceMs = 45_000,
  retryMs = 3_000,
) {
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout>;
  const connect = () => {
    const stream = new EventSource(api.eventsUrl(thread));
    source = stream;
    const restart = () => {
      if (stream !== source) return;
      stream.close();
      onDisconnect(true);
      connect();
    };
    const reset = () => {
      if (stream !== source) return;
      clearTimeout(timer);
      timer = setTimeout(restart, silenceMs);
    };
    reset();
    stream.addEventListener('open', () => {
      if (stream !== source) return;
      reset();
      onDisconnect(false);
      onOpen();
    });
    stream.addEventListener('ping', reset);
    stream.addEventListener('error', () => {
      if (stream !== source) return;
      onDisconnect(true);
      if (stream.readyState !== EventSource.CLOSED) return;
      source = null;
      clearTimeout(timer);
      timer = setTimeout(connect, retryMs);
    });
    for (const type of EVENT_TYPES) {
      stream.addEventListener(type, (event) => {
        if (stream !== source) return;
        reset();
        onEvent(type, event, restart);
      });
    }
  };
  connect();
  const unsubscribe = onCrewResume(() => {
    clearTimeout(timer);
    source?.close();
    source = null;
    onDisconnect(true);
    connect();
  });
  return () => {
    unsubscribe?.();
    clearTimeout(timer);
    source?.close();
    source = null;
  };
}
