import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import {
  EVENT_TYPES,
  emptyView,
  loaded,
  parseEvent,
  reduce,
  refetched,
  type ThreadView,
} from './events.ts';
import type {
  ArtifactEvent,
  Message,
  PresenceState,
  SnapshotEvent,
  SubagentSummary,
} from './types.ts';

export function useThreadView(
  thread: string | null,
  busy: boolean,
  onTurnEnd: () => void,
  onArtifact?: (event: ArtifactEvent) => void,
  onPresence?: (presence: PresenceState) => void,
  onSnapshot?: (event: SnapshotEvent) => void,
  onSubagent?: (subagent: SubagentSummary) => void,
) {
  const [view, setView] = useState<ThreadView>(() => emptyView(busy));
  const [hasEarlier, setHasEarlier] = useState(false);
  const turnEnd = useRef(onTurnEnd);
  turnEnd.current = onTurnEnd;
  const artifactRef = useRef(onArtifact);
  artifactRef.current = onArtifact;
  const presenceRef = useRef(onPresence);
  presenceRef.current = onPresence;
  const snapshotRef = useRef(onSnapshot);
  snapshotRef.current = onSnapshot;
  const subagentRef = useRef(onSubagent);
  subagentRef.current = onSubagent;
  const streamReady = useRef(false);
  const [reconnecting, setReconnecting] = useState(false);
  const activeThread = useRef(thread);
  activeThread.current = thread;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  const fetchLatest = useCallback(
    async (merge: (view: ThreadView, page: Message[]) => ThreadView) => {
      if (!thread) return;
      const page = await api.messages(thread);
      if (thread !== activeThread.current) return;
      setView((current) => merge(current, page.messages));
      setHasEarlier(page.hasEarlier);
    },
    [thread],
  );

  useEffect(() => {
    streamReady.current = false;
    setReconnecting(false);
    setView(emptyView(busyRef.current));
    setHasEarlier(false);
  }, [thread]);

  useEffect(() => {
    if (!busy || streamReady.current) return;
    setView((current) =>
      current.turn === null ? { ...current, awaiting: true } : current,
    );
  }, [busy]);

  useEffect(() => {
    if (!thread) return;
    return watchThread(
      thread,
      () => void fetchLatest(loaded).catch(() => {}),
      setReconnecting,
      (type, event) => {
        const parsed = parseEvent(type, (event as MessageEvent<string>).data);
        if (!parsed) return;
        streamReady.current = true;
        if (parsed.type === 'artifact') {
          artifactRef.current?.(parsed.artifact);
          return;
        }
        if (parsed.type === 'snapshot') {
          snapshotRef.current?.(parsed.snapshot);
          return;
        }
        if (parsed.type === 'presence') {
          presenceRef.current?.(parsed.presence);
          return;
        }
        if (parsed.type === 'subagent') {
          subagentRef.current?.(parsed.subagent);
          return;
        }
        setView((current) => reduce(current, parsed));
        if (parsed.type === 'final') turnEnd.current();
      },
    );
  }, [thread, fetchLatest]);

  useEffect(() => {
    void fetchLatest(loaded).catch(() => {});
  }, [fetchLatest]);

  useEffect(() => {
    if (view.stale) void fetchLatest(refetched).catch(() => {});
  }, [view.stale, fetchLatest]);

  const oldest = view.messages[0]?.id;
  const loadEarlier = useCallback(async () => {
    if (!thread || !oldest) return;
    const page = await api.messages(thread, oldest);
    if (thread !== activeThread.current) return;
    setView((current) => loaded(current, page.messages));
    setHasEarlier(page.hasEarlier);
  }, [thread, oldest]);

  const awaiting = useCallback(
    (on: boolean) => setView((current) => ({ ...current, awaiting: on })),
    [],
  );

  const add = useCallback(
    (message: Message) =>
      setView((current) => reduce(current, { type: 'message', message })),
    [],
  );

  return {
    view: reconnecting ? { ...view, notice: 'Reconnecting to chat…' } : view,
    hasEarlier,
    loadEarlier,
    awaiting,
    add,
  };
}

export function watchThread(
  thread: string,
  onOpen: () => void,
  onDisconnect: (offline: boolean) => void,
  onEvent: (type: (typeof EVENT_TYPES)[number], event: Event) => void,
  silenceMs = 45_000,
  retryMs = 3_000,
) {
  let source: EventSource;
  let timer: ReturnType<typeof setTimeout>;
  const connect = () => {
    source = new EventSource(api.eventsUrl(thread));
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        source.close();
        onDisconnect(true);
        connect();
      }, silenceMs);
    };
    reset();
    source.addEventListener('open', () => {
      reset();
      onDisconnect(false);
      onOpen();
    });
    source.addEventListener('ping', reset);
    source.addEventListener('error', () => {
      onDisconnect(true);
      if (source.readyState !== EventSource.CLOSED) return;
      clearTimeout(timer);
      timer = setTimeout(connect, retryMs);
    });
    for (const type of EVENT_TYPES) {
      source.addEventListener(type, (event) => {
        reset();
        onEvent(type, event);
      });
    }
  };
  connect();
  return () => {
    clearTimeout(timer);
    source.close();
  };
}
