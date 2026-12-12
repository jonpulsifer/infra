import type { ComponentProps, ReactNode } from 'react';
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
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '../message-scroller.tsx';
import { cn } from '../utils.ts';

export function Conversation({
  className,
  children,
  ...props
}: ComponentProps<'div'>) {
  return (
    <MessageScrollerProvider>
      <MessageScroller
        data-slot="conversation"
        className={cn('flex-1', className)}
        {...props}
      >
        {children}
      </MessageScroller>
    </MessageScrollerProvider>
  );
}

export function ConversationContent({
  className,
  children,
  ref,
  ...props
}: ComponentProps<'div'>) {
  return (
    <MessageScrollerViewport
      data-slot="conversation-content"
      ref={ref}
      className={cn('px-4 py-5 sm:px-6', className)}
      {...props}
    >
      <MessageScrollerContent className="mx-auto w-full max-w-3xl gap-5">
        {children}
      </MessageScrollerContent>
    </MessageScrollerViewport>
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
