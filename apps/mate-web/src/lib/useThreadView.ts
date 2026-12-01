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
import type { Message } from './types.ts';

/**
 * One thread's messages and turn in flight: the newest page, then the event
 * stream on top. EventSource resends Last-Event-ID itself on a reconnect; a
 * `reset` means the server's ring moved on, so the page is fetched again.
 */
export function useThreadView(
  thread: string | null,
  busy: boolean,
  onTurnEnd: () => void,
  readOnly = false,
) {
  const [view, setView] = useState<ThreadView>(() => emptyView(busy));
  const [hasEarlier, setHasEarlier] = useState(false);
  const turnEnd = useRef(onTurnEnd);
  turnEnd.current = onTurnEnd;

  useEffect(() => {
    if (!thread || readOnly) return;
    const source = new EventSource(api.eventsUrl(thread));
    for (const type of EVENT_TYPES) {
      source.addEventListener(type, (event) => {
        const parsed = parseEvent(type, (event as MessageEvent<string>).data);
        if (!parsed) return;
        setView((current) => reduce(current, parsed));
        if (parsed.type === 'final') turnEnd.current();
      });
    }
    return () => source.close();
  }, [thread, readOnly]);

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
