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
  const busyRef = useRef(busy);
  busyRef.current = busy;

  const fetchLatest = useCallback(
    async (merge: (view: ThreadView, page: Message[]) => ThreadView) => {
      if (!thread) return;
      const page = await api.messages(thread);
      setView((current) => merge(current, page.messages));
      setHasEarlier(page.hasEarlier);
    },
    [thread],
  );

  useEffect(() => {
    setView(emptyView(busyRef.current));
    setHasEarlier(false);
  }, [thread]);

  useEffect(() => {
    if (!busy) return;
    setView((current) =>
      current.turn === null ? { ...current, awaiting: true } : current,
    );
  }, [busy]);

  useEffect(() => {
    if (!thread) return;
    const source = new EventSource(api.eventsUrl(thread));
    source.addEventListener('open', () => {
      void fetchLatest(loaded).catch(() => {});
    });
    for (const type of EVENT_TYPES) {
      source.addEventListener(type, (event) => {
        const parsed = parseEvent(type, (event as MessageEvent<string>).data);
        if (!parsed) return;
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
      });
    }
    return () => source.close();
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

  return { view, hasEarlier, loadEarlier, awaiting, add };
}
