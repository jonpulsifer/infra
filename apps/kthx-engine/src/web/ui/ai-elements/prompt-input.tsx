import { ArrowUpIcon, PaperclipIcon, SquareIcon, XIcon } from 'lucide-react';
import type {
  ComponentProps,
  FormEventHandler,
  KeyboardEventHandler,
} from 'react';
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
} from '../attachment.tsx';
import { Button } from '../button.tsx';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from '../input-group.tsx';
import { Spinner } from '../spinner.tsx';
import { cn } from '../utils.ts';

export type PromptStatus = 'ready' | 'submitted' | 'streaming' | 'error';

export function PromptInput({
  className,
  onSubmit,
  children,
  ...props
}: ComponentProps<'form'> & {
  onSubmit?: FormEventHandler<HTMLFormElement>;
}) {
  return (
    <form data-slot="prompt-input" onSubmit={onSubmit} {...props}>
      <InputGroup className={cn('bg-card', className)}>{children}</InputGroup>
    </form>
  );
}

export function PromptInputHeader({
  className,
  ...props
}: ComponentProps<'div'>) {
  return (
    <InputGroupAddon
      data-slot="prompt-input-header"
      align="block-start"
      className={cn('flex-wrap gap-2 border-b border-border pb-2', className)}
      {...props}
    />
  );
}

export function PromptInputBody({
  className,
  ...props
}: ComponentProps<'div'>) {
  return (
    <div
      data-slot="prompt-input-body"
      className={cn('flex w-full flex-col px-1 pt-1', className)}
      {...props}
    />
  );
}

export function PromptInputTextarea({
  className,
  onKeyDown,
  ...props
}: ComponentProps<'textarea'>) {
  const handleKeyDown: KeyboardEventHandler<HTMLTextAreaElement> = (event) => {
    onKeyDown?.(event);
  };

  return (
    <InputGroupTextarea
      data-slot="prompt-input-textarea"
      onKeyDown={handleKeyDown}
      className={cn('px-2.5 py-2', className)}
      {...props}
    />
  );
}

export function PromptInputFooter({
  className,
  ...props
}: ComponentProps<'div'>) {
  return (
    <InputGroupAddon
      data-slot="prompt-input-footer"
      align="block-end"
      className={cn('justify-between gap-2 pt-1', className)}
      {...props}
    />
  );
}

export function PromptInputTools({
  className,
  ...props
}: ComponentProps<'div'>) {
  return (
    <div
      data-slot="prompt-input-tools"
      className={cn('flex flex-wrap items-center gap-1', className)}
      {...props}
    />
  );
}

export function PromptInputButton({
  variant = 'ghost',
  size = 'xs',
  className,
  ...props
}: ComponentProps<typeof InputGroupButton>) {
  return (
    <InputGroupButton
      data-slot="prompt-input-button"
      type="button"
      variant={variant}
      size={size}
      className={className}
      {...props}
    />
  );
}

export function PromptInputSubmit({
  status = 'ready',
  onStop,
  variant = 'default',
  size = 'icon-sm',
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, 'type'> & {
  status?: PromptStatus;
  onStop?: () => void;
}) {
  if ((status === 'streaming' || status === 'submitted') && onStop) {
    return (
      <Button
        data-slot="prompt-input-submit"
        type="button"
        variant="destructive"
        size={size}
        aria-label="Stop"
        onClick={onStop}
        className={cn('rounded-full', className)}
        {...props}
      >
        <SquareIcon className="size-3.5 fill-current" />
      </Button>
    );
  }

  return (
    <Button
      data-slot="prompt-input-submit"
      type="submit"
      variant={variant}
      size={size}
      className={cn('rounded-full', className)}
      {...props}
    >
      {children ??
        (status === 'submitted' ? (
          <Spinner />
        ) : (
          <ArrowUpIcon className="size-4" />
        ))}
    </Button>
  );
}

export function PromptInputAttachments({
  className,
  ...props
}: ComponentProps<typeof AttachmentGroup>) {
  return (
    <AttachmentGroup
      data-slot="prompt-input-attachments"
      className={cn('flex-wrap gap-2 py-0', className)}
      {...props}
    />
  );
}

export function PromptInputAttachment({
  name,
  previewUrl,
  onRemove,
  className,
}: {
  name: string;
  previewUrl?: string;
  onRemove?: () => void;
  className?: string;
}) {
  return (
    <Attachment
      data-slot="prompt-input-attachment"
      size="xs"
      className={className}
    >
      <AttachmentMedia variant={previewUrl ? 'image' : 'icon'}>
        {previewUrl ? (
          <img src={previewUrl} alt={name} />
        ) : (
          <PaperclipIcon aria-hidden="true" />
        )}
      </AttachmentMedia>
      <AttachmentContent>
        <AttachmentTitle className="max-w-44 font-mono">{name}</AttachmentTitle>
      </AttachmentContent>
      {onRemove ? (
        <AttachmentActions>
          <AttachmentAction onClick={onRemove} aria-label={`Remove ${name}`}>
            <XIcon />
          </AttachmentAction>
        </AttachmentActions>
      ) : null}
    </Attachment>
  );
}
