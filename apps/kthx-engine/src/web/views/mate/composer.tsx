import { Link2, Paperclip, Send, Square, X } from 'lucide-react';
import {
  type ClipboardEvent,
  type FormEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '../../ui/button.tsx';
import { cn } from '../../ui/utils.ts';
import {
  ACCEPT,
  countRefusal,
  type DraftItem,
  MAX_ATTACHMENTS,
  readAttachmentFile,
} from './lib/attachments.ts';
import type { Drafts } from './lib/drafts.ts';
import { classifyReference } from './lib/references.ts';
import type { Attachment, UploadImage } from './lib/types.ts';

export function Composer({
  drafts,
  draftKey,
  prefill,
  prefillNonce = 0,
  variant = 'docked',
  rows,
  toolbarLeft,
  toolbarRight,
  running,
  sending,
  disabled,
  placeholder,
  sendKind,
  canDrive = true,
  onSendKindChange,
  onTyping,
  onSend,
  onStop,
  onError,
}: {
  readonly drafts: Drafts;
  readonly draftKey: string;
  readonly prefill?: string | null;
  readonly prefillNonce?: number;
  readonly variant?: 'docked' | 'hero';
  readonly rows?: number;
  readonly toolbarLeft?: ReactNode;
  readonly toolbarRight?: ReactNode;
  readonly running: boolean;
  readonly sending: boolean;
  readonly disabled: boolean;
  readonly placeholder?: string;
  readonly sendKind?: 'prompt' | 'note';
  readonly canDrive?: boolean;
  readonly onSendKindChange?: (kind: 'prompt' | 'note') => void;
  readonly onTyping?: (typing: boolean) => void;
  onSend(payload: {
    text: string;
    attachments: Attachment[];
    image?: UploadImage;
  }): Promise<boolean>;
  onStop(): void;
  onError(message: string): void;
}) {
  const [text, setText] = useState(
    () => drafts.read(draftKey) ?? prefill ?? '',
  );
  const [items, setItems] = useState<DraftItem[]>([]);
  const [refOpen, setRefOpen] = useState(false);
  const [refUrl, setRefUrl] = useState('');
  const [refError, setRefError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setText(drafts.read(draftKey) ?? prefill ?? '');
    setItems([]);
  }, [drafts, draftKey, prefill]);

  useEffect(() => {
    if (prefillNonce > 0 && prefill) {
      setText(prefill);
      drafts.write(draftKey, prefill);
      textarea.current?.focus();
    }
  }, [drafts, draftKey, prefill, prefillNonce]);

  const updateText = (next: string) => {
    setText(next);
    drafts.write(draftKey, next || null);
    onTyping?.(next.trim().length > 0);
  };

  const addFiles = async (files: Iterable<File>) => {
    const incoming = [...files];
    if (incoming.length === 0) return;
    const countProblem = countRefusal(items.length + incoming.length);
    if (countProblem) {
      onError(countProblem);
      return;
    }

    const nextItems: DraftItem[] = [...items];
    let imageCount = nextItems.filter((item) => item.kind === 'image').length;

    for (const file of incoming) {
      const result = await readAttachmentFile(file);
      if (!result.ok) {
        onError(result.message);
        return;
      }
      if (result.item.kind === 'image') {
        imageCount += 1;
        if (imageCount > 1) {
          onError('Attach one image per message.');
          return;
        }
      }
      nextItems.push(result.item);
    }
    setItems(nextItems);
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...(event.clipboardData?.files ?? [])];
    if (files.length === 0) return;
    event.preventDefault();
    void addFiles(files);
  };

  const submit = async () => {
    if (disabled || sending) return;
    const trimmed = text.trim();
    const attachments = items
      .filter((item): item is Extract<DraftItem, { kind: 'text' }> => {
        return item.kind === 'text';
      })
      .map((item) => item.attachment);
    const imageItem = items.find(
      (item): item is Extract<DraftItem, { kind: 'image' }> => {
        return item.kind === 'image';
      },
    );
    if (!trimmed && attachments.length === 0 && !imageItem) return;

    const sent = await onSend({
      text: trimmed,
      attachments,
      ...(imageItem ? { image: imageItem.image } : {}),
    });
    if (sent) {
      drafts.sent(draftKey, text);
      setText('');
      setItems([]);
      onTyping?.(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submit();
  };

  const insertReference = () => {
    const reference = classifyReference(refUrl.trim());
    if (!reference) {
      setRefError('Use an HTTPS link from kthx, ChatGPT, or Gemini.');
      return;
    }
    const next = text ? `${text}\n\n${reference.href}` : reference.href;
    updateText(next);
    setRefOpen(false);
    setRefUrl('');
    setRefError('');
    textarea.current?.focus();
  };

  const canSubmit =
    !disabled && !sending && (text.trim().length > 0 || items.length > 0);

  return (
    <form
      onSubmit={handleSubmit}
      className={cn(
        'border border-border bg-card focus-within:border-accent-line focus-within:ring-1 focus-within:ring-ring',
        variant === 'hero'
          ? 'rounded-xl p-3.5 shadow-panel'
          : 'rounded-2xl p-3 shadow-sm',
      )}
    >
      {items.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {items.map((item) => {
            const label =
              item.kind === 'image' ? item.image.name : item.attachment.name;
            return (
              <span
                key={item.id}
                className="inline-flex items-center gap-1.5 rounded-sm border border-border bg-secondary px-2 py-0.5 font-mono text-caption text-foreground"
              >
                <span>{label}</span>
                <button
                  type="button"
                  aria-label={`Remove ${label}`}
                  onClick={() =>
                    setItems((prev) => prev.filter((one) => one.id !== item.id))
                  }
                  className="text-muted-foreground hover:text-foreground"
                >
                  <X aria-hidden="true" className="size-3" />
                </button>
              </span>
            );
          })}
        </div>
      )}

      {refOpen && (
        <div className="mb-2 rounded-sm border border-border bg-secondary/50 p-2.5">
          <label
            htmlFor="mate-reference-url"
            className="block font-mono text-caption text-muted-foreground"
          >
            Link to a kthx site, ChatGPT, or Gemini
          </label>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <input
              id="mate-reference-url"
              type="url"
              placeholder="https://"
              value={refUrl}
              onChange={(event) => {
                setRefUrl(event.target.value);
                setRefError('');
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  insertReference();
                } else if (event.key === 'Escape') {
                  setRefOpen(false);
                }
              }}
              className="h-8 min-w-0 flex-1 rounded-sm border border-input bg-background px-2.5 text-xs text-foreground focus-visible:border-ring focus-visible:outline-none"
            />
            <Button type="button" size="sm" onClick={insertReference}>
              Add
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setRefOpen(false);
                setRefError('');
              }}
            >
              Cancel
            </Button>
          </div>
          {refError && (
            <p role="alert" className="mt-1 text-xs text-destructive">
              {refError}
            </p>
          )}
        </div>
      )}

      <textarea
        ref={textarea}
        value={text}
        disabled={disabled}
        rows={rows ?? (variant === 'hero' ? 3 : 2)}
        placeholder={placeholder ?? 'Ask anything…'}
        aria-label="Message"
        onPaste={handlePaste}
        onChange={(event) => updateText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (
            event.key !== 'Enter' ||
            event.shiftKey ||
            event.nativeEvent.isComposing
          ) {
            return;
          }
          event.preventDefault();
          void submit();
        }}
        className="w-full resize-none bg-transparent px-2 py-1 text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-none disabled:opacity-50"
      />

      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          <input
            ref={fileInput}
            type="file"
            accept={ACCEPT}
            multiple
            className="hidden"
            onChange={(event) => {
              const selected = event.currentTarget.files;
              if (selected) void addFiles(selected);
              event.currentTarget.value = '';
            }}
          />
          {!disabled && items.length < MAX_ATTACHMENTS && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="Attach files or screenshot"
              title="Attach text files or one image (up to 4 MiB)"
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip aria-hidden="true" className="size-4" />
            </Button>
          )}
          {!disabled && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="Add a reference"
              title="Add a reference link"
              onClick={() => setRefOpen((open) => !open)}
            >
              <Link2 aria-hidden="true" className="size-4" />
            </Button>
          )}
          {onSendKindChange && (
            <div
              role="group"
              aria-label="Message mode"
              className="ml-1 inline-flex rounded-sm border border-border bg-background p-0.5 text-[11px]"
            >
              {canDrive && (
                <button
                  type="button"
                  aria-pressed={sendKind !== 'note'}
                  onClick={() => onSendKindChange('prompt')}
                  className={
                    sendKind !== 'note'
                      ? 'rounded-sm bg-accent-soft px-2 py-0.5 font-medium text-foreground'
                      : 'rounded-sm px-2 py-0.5 text-muted-foreground hover:text-foreground'
                  }
                >
                  Ask Mate
                </button>
              )}
              <button
                type="button"
                aria-pressed={sendKind === 'note'}
                onClick={() => onSendKindChange('note')}
                className={
                  sendKind === 'note'
                    ? 'rounded-sm bg-accent-soft px-2 py-0.5 font-medium text-foreground'
                    : 'rounded-sm px-2 py-0.5 text-muted-foreground hover:text-foreground'
                }
              >
                Post human note
              </button>
            </div>
          )}
          {toolbarLeft}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {toolbarRight}
          {running && !disabled && (
            <Button
              type="button"
              size="sm"
              variant="destructive"
              aria-label="Stop"
              onClick={onStop}
            >
              <Square aria-hidden="true" className="size-3.5 fill-current" />
              Stop
            </Button>
          )}
          <Button
            type="submit"
            size="sm"
            aria-label={running ? 'Queue message' : 'Send'}
            disabled={!canSubmit}
          >
            <Send aria-hidden="true" className="size-3.5" />
            {sendKind === 'note' ? 'Post note' : running ? 'Queue' : 'Send'}
          </Button>
        </div>
      </div>
    </form>
  );
}
