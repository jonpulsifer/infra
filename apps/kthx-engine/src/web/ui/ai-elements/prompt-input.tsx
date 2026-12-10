import { CornerDownLeft, Loader2, Paperclip, Square, X } from 'lucide-react';
import type {
  ComponentProps,
  FormEventHandler,
  KeyboardEventHandler,
} from 'react';
import { Button } from '../button.tsx';
import { cn } from '../utils.ts';

export type PromptStatus = 'ready' | 'submitted' | 'streaming' | 'error';

export function PromptInput({
  className,
  onSubmit,
  ...props
}: ComponentProps<'form'> & {
  onSubmit?: FormEventHandler<HTMLFormElement>;
}) {
  return (
    <form
      data-slot="prompt-input"
      onSubmit={onSubmit}
      className={cn(
        'flex w-full flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-panel transition-[border-color,box-shadow]',
        'focus-within:border-accent-line focus-within:ring-[3px] focus-within:ring-ring/20',
        className,
      )}
      {...props}
    />
  );
}

export function PromptInputHeader({
  className,
  ...props
}: ComponentProps<'div'>) {
  return (
    <div
      data-slot="prompt-input-header"
      className={cn(
        'flex flex-wrap items-center gap-2 border-b border-border-soft px-3.5 py-2',
        className,
      )}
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
      className={cn('flex flex-col px-3.5 pt-3 pb-1.5', className)}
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
    <textarea
      data-slot="prompt-input-textarea"
      onKeyDown={handleKeyDown}
      className={cn(
        'w-full resize-none border-0 bg-transparent p-0 text-ui text-foreground shadow-none outline-none',
        'placeholder:text-muted-foreground focus-visible:outline-none',
        className,
      )}
      {...props}
    />
  );
}

export function PromptInputFooter({
  className,
  ...props
}: ComponentProps<'div'>) {
  return (
    <div
      data-slot="prompt-input-footer"
      className={cn(
        'flex flex-wrap items-center justify-between gap-2 px-3 pb-2.5 pt-1',
        className,
      )}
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
  size = 'sm',
  className,
  ...props
}: ComponentProps<typeof Button>) {
  return (
    <Button
      data-slot="prompt-input-button"
      type="button"
      variant={variant}
      size={size}
      className={cn(
        'h-8 rounded-full px-2.5 text-caption text-muted-foreground hover:text-foreground',
        className,
      )}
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
        <Square className="size-3.5 fill-current" />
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
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <CornerDownLeft className="size-4" />
        ))}
    </Button>
  );
}

export function PromptInputAttachments({
  className,
  ...props
}: ComponentProps<'div'>) {
  return (
    <div
      data-slot="prompt-input-attachments"
      className={cn('flex flex-wrap items-center gap-2', className)}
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
    <div
      data-slot="prompt-input-attachment"
      className={cn(
        'inline-flex items-center gap-2 rounded-lg border border-border bg-secondary/70 px-2.5 py-1 text-caption text-foreground',
        className,
      )}
    >
      {previewUrl ? (
        <img
          src={previewUrl}
          alt={name}
          className="size-5 rounded-sm object-cover"
        />
      ) : (
        <Paperclip
          className="size-3.5 text-muted-foreground"
          aria-hidden="true"
        />
      )}
      <span className="max-w-44 truncate font-mono">{name}</span>
      {onRemove ? (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${name}`}
          className="rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
        >
          <X className="size-3" />
        </button>
      ) : null}
    </div>
  );
}
