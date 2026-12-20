import { ArrowDown } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import {
  ConversationContent,
  ConversationScrollButton,
} from '../../ui/ai-elements/conversation.tsx';
import { useMessageScroller } from '../../ui/message-scroller.tsx';
import type { Drafts } from './lib/drafts.ts';

type Position = { id: string; offset: number };
const MAX_PAGES = 10;

export function readPosition(raw: string | null): Position | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    if (
      typeof value?.id === 'string' &&
      value.id &&
      Number.isFinite(value.offset)
    )
      return value;
  } catch {}
  return null;
}

export function visiblePosition(viewport: HTMLDivElement): Position | null {
  if (viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 8)
    return null;
  const top = viewport.getBoundingClientRect().top;
  const items = viewport.querySelectorAll<HTMLElement>('[data-message-id]');
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (items[mid]!.getBoundingClientRect().bottom <= top) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < items.length; i++) {
    const item = items[i]!;
    const id = item.dataset.messageId;
    if (
      id &&
      !['load-earlier', 'notice', 'crew-service-notice', 'live-turn'].includes(
        id,
      )
    )
      return { id, offset: item.getBoundingClientRect().top - top };
  }
  return null;
}

export function ReadingPosition({
  drafts,
  sendCount,
  thread,
  oldest,
  count,
  hasEarlier,
  loadEarlier,
  children,
}: {
  drafts: Drafts;
  sendCount: number;
  thread: string;
  oldest?: string;
  count: number;
  hasEarlier: boolean;
  loadEarlier: () => Promise<void>;
  children: ReactNode;
}) {
  const key = `reading:${thread}`;
  const { scrollToMessage, scrollToEnd } = useMessageScroller();
  const viewport = useRef<HTMLDivElement>(null);
  const [initial] = useState(() => readPosition(drafts.read(key)));
  const pending = useRef(initial);
  const previousSend = useRef(sendCount);
  useLayoutEffect(() => {
    if (previousSend.current === sendCount) return;
    previousSend.current = sendCount;
    pending.current = null;
    drafts.write(key, null);
    scrollToEnd({ behavior: 'instant' });
  }, [sendCount, drafts, key, scrollToEnd]);
  const pages = useRef(0);
  const lastPage = useRef<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  useLayoutEffect(() => {
    if (loading || !pending.current || !oldest) return;
    const frame = requestAnimationFrame(() => {
      const saved = pending.current;
      const node = viewport.current;
      if (!saved || !node?.clientHeight) return;
      const found = Array.from(
        node.querySelectorAll<HTMLElement>('[data-message-id]'),
      ).some((item) => item.dataset.messageId === saved.id);
      if (found) {
        scrollToMessage(saved.id, {
          align: 'start',
          behavior: 'instant',
          scrollMargin: saved.offset,
        });
        pending.current = null;
        return;
      }
      if (
        hasEarlier &&
        pages.current < MAX_PAGES &&
        lastPage.current !== oldest
      ) {
        lastPage.current = oldest;
        pages.current++;
        setLoading(true);
        void loadEarlier().finally(() => setLoading(false));
        return;
      }
      pending.current = null;
      drafts.write(key, null);
    });
    return () => cancelAnimationFrame(frame);
  }, [
    oldest,
    count,
    hasEarlier,
    loadEarlier,
    scrollToMessage,
    drafts,
    key,
    loading,
  ]);
  function cancel() {
    pending.current = null;
  }
  return (
    <>
      <ConversationContent
        ref={viewport}
        onPointerDown={cancel}
        onWheel={cancel}
        onKeyDown={cancel}
        onScroll={(event) => {
          const node = event.currentTarget;
          if (pending.current || !node.clientHeight || !count) return;
          const position = visiblePosition(node);
          drafts.write(key, position ? JSON.stringify(position) : null);
        }}
      >
        {children}
      </ConversationContent>
      <ConversationScrollButton
        size="sm"
        className="gap-1.5 px-3"
        onClick={() => {
          cancel();
          drafts.write(key, null);
        }}
      >
        <ArrowDown aria-hidden="true" />
        Jump to latest
      </ConversationScrollButton>
    </>
  );
}
