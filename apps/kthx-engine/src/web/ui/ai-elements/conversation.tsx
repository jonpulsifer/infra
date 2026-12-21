import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useContext,
} from 'react';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '../empty.tsx';
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '../message-scroller.tsx';
import { cn } from '../utils.ts';

const InConversationContext = createContext(false);

export function Conversation({
  className,
  children,
  autoScroll = true,
  defaultScrollPosition = 'end',
  ...props
}: ComponentProps<'div'> & {
  autoScroll?: boolean;
  defaultScrollPosition?: 'start' | 'end' | 'last-anchor';
}) {
  return (
    <InConversationContext.Provider value={true}>
      <MessageScrollerProvider
        autoScroll={autoScroll}
        defaultScrollPosition={defaultScrollPosition}
      >
        <MessageScroller
          data-slot="conversation"
          className={cn('min-h-0 flex-1', className)}
          {...props}
        >
          {children}
        </MessageScroller>
      </MessageScrollerProvider>
    </InConversationContext.Provider>
  );
}

export function ConversationContent({
  className,
  children,
  ref,
  preserveScrollOnPrepend = true,
  ...props
}: ComponentProps<'div'> & { preserveScrollOnPrepend?: boolean }) {
  return (
    <MessageScrollerViewport
      data-slot="conversation-content"
      ref={ref}
      preserveScrollOnPrepend={preserveScrollOnPrepend}
      className={cn('px-4 sm:px-6', className)}
      {...props}
    >
      <MessageScrollerContent className="mx-auto w-full max-w-3xl justify-end gap-3 py-3 sm:gap-6 sm:py-5">
        {children}
      </MessageScrollerContent>
    </MessageScrollerViewport>
  );
}

export function ConversationItem({
  className,
  messageId,
  scrollAnchor = false,
  ...props
}: ComponentProps<typeof MessageScrollerItem>) {
  const inConversation = useContext(InConversationContext);
  if (inConversation) {
    return (
      <MessageScrollerItem
        messageId={messageId}
        scrollAnchor={scrollAnchor}
        className={className}
        {...props}
      />
    );
  }
  return (
    <div
      data-slot="message-scroller-item"
      data-message-id={messageId}
      data-scroll-anchor={scrollAnchor ? 'true' : 'false'}
      className={cn('min-w-0 shrink-0', className)}
      {...props}
    />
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
    <Empty
      data-slot="conversation-empty-state"
      className={cn('p-8', className)}
      {...props}
    >
      <EmptyHeader>
        {icon ? <EmptyMedia variant="icon">{icon}</EmptyMedia> : null}
        <EmptyTitle>{title}</EmptyTitle>
        {description ? (
          <EmptyDescription>{description}</EmptyDescription>
        ) : null}
      </EmptyHeader>
      {children ? <EmptyContent>{children}</EmptyContent> : null}
    </Empty>
  );
}

export function ConversationScrollButton({
  className,
  ...props
}: ComponentProps<typeof MessageScrollerButton>) {
  return (
    <MessageScrollerButton
      variant="outline"
      size="icon-sm"
      className={cn('rounded-full shadow-sm', className)}
      {...props}
    />
  );
}
