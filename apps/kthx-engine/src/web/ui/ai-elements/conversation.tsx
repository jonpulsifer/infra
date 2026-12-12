import { ArrowDown } from 'lucide-react';
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '../button.tsx';
import { cn } from '../utils.ts';

interface ConversationContextValue {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  isAtBottom: boolean;
  scrollToBottom: () => void;
  updatePosition: () => void;
}

const ConversationContext = createContext<ConversationContextValue>({
  scrollRef: { current: null },
  isAtBottom: true,
  scrollToBottom: () => {},
  updatePosition: () => {},
});

export function Conversation({
  className,
  children,
  ...props
}: ComponentProps<'div'>) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [isAtBottom, setIsAtBottom] = useState(true);

  const updatePosition = useCallback(() => {
    const node = scrollRef.current;
    if (!node) return;
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
    setIsAtBottom(distance <= 48);
  }, []);

  const scrollToBottom = useCallback(() => {
    const node = scrollRef.current;
    if (!node) return;
    if (typeof node.scrollTo === 'function') {
      node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' });
    } else {
      node.scrollTop = node.scrollHeight;
    }
    setIsAtBottom(true);
  }, []);

  return (
    <ConversationContext.Provider
      value={{ scrollRef, isAtBottom, scrollToBottom, updatePosition }}
    >
      <div
        data-slot="conversation"
        role="log"
        className={cn(
          'relative flex min-h-0 flex-1 flex-col overflow-hidden',
          className,
        )}
        {...props}
      >
        {children}
      </div>
    </ConversationContext.Provider>
  );
}

export function ConversationContent({
  className,
  children,
  ref,
  ...props
}: ComponentProps<'div'>) {
  const { scrollRef, isAtBottom, updatePosition } =
    useContext(ConversationContext);

  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!node || !isAtBottom) return;
    const follow = () => {
      node.scrollTop = node.scrollHeight;
    };
    follow();
    if (typeof ResizeObserver === 'undefined' || !bodyRef.current) return;
    const observer = new ResizeObserver(follow);
    observer.observe(node);
    observer.observe(bodyRef.current);
    return () => observer.disconnect();
  }, [isAtBottom, scrollRef]);

  const assignRef = useCallback(
    (node: HTMLDivElement | null) => {
      scrollRef.current = node;
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref && 'current' in ref) {
        ref.current = node;
      }
    },
    [ref, scrollRef],
  );

  return (
    <div
      data-slot="conversation-content"
      ref={assignRef}
      onScroll={updatePosition}
      className={cn(
        'min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6',
        className,
      )}
      {...props}
    >
      <div
        ref={bodyRef}
        className="mx-auto flex w-full max-w-3xl flex-col gap-5"
      >
        {children}
      </div>
    </div>
  );
}

export function ConversationEmptyState({
  title = 'Start a conversation',
  description,
  icon,
  children,
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'title'> & {
  title?: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div
      data-slot="conversation-empty-state"
      className={cn(
        'flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center',
        className,
      )}
      {...props}
    >
      {icon ? <div className="text-muted-foreground">{icon}</div> : null}
      <div className="flex flex-col gap-1">
        <h3 className="text-base font-semibold text-foreground">{title}</h3>
        {description ? (
          <p className="max-w-md text-body text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {children}
    </div>
  );
}

export function ConversationScrollButton({
  className,
  ...props
}: ComponentProps<typeof Button>) {
  const { isAtBottom, scrollToBottom } = useContext(ConversationContext);
  if (isAtBottom) return null;

  return (
    <Button
      type="button"
      variant="outline"
      size="icon-sm"
      aria-label="Scroll to bottom"
      onClick={scrollToBottom}
      className={cn(
        'absolute bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-full bg-card/95 shadow-md backdrop-blur-xs',
        className,
      )}
      {...props}
    >
      <ArrowDown className="size-4" />
    </Button>
  );
}
