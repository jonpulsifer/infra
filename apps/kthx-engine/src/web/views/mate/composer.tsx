import { Link2, Paperclip, Plus, Send, Square } from 'lucide-react';
import {
  type ClipboardEvent,
  type FormEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  PromptInput,
  PromptInputAttachment,
  PromptInputAttachments,
  PromptInputBody,
  PromptInputButton,
  PromptInputFooter,
  PromptInputHeader,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from '../../ui/ai-elements/prompt-input.tsx';
import { Button } from '../../ui/button.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../ui/dropdown-menu.tsx';
import { Input } from '../../ui/field.tsx';
import {
  ACCEPT,
  countRefusal,
  type DraftItem,
  looksLikeImage,
  MAX_ATTACHMENTS,
  MAX_IMAGE_BYTES,
  readAttachmentFile,
} from './lib/attachments.ts';
import type { ChatControls, Steering } from './lib/chat-controls.ts';
import type { Drafts } from './lib/drafts.ts';
import { classifyReference } from './lib/references.ts';
import type { Attachment, UploadImage } from './lib/types.ts';
import { useSlashPicker } from './slash-picker.tsx';

export function Composer({
  drafts,
  draftKey,
  prefill,
  variant = 'docked',
  rows,
  modelPicker,
  toolbarRight,
  audience,
  inputRef,
  running,
  sending,
  disabled,
  placeholder,
  onTyping,
  onSend,
  controls,
  onError,
}: {
  readonly drafts: Drafts;
  readonly draftKey: string;
  readonly prefill?: string | null;
  readonly variant?: 'docked' | 'hero';
  readonly rows?: number;
  readonly modelPicker?: ReactNode;
  readonly toolbarRight?: ReactNode;
  readonly audience?: ReactNode;
  readonly inputRef?: RefObject<HTMLTextAreaElement | null>;
  readonly running: boolean;
  readonly sending: boolean;
  readonly disabled: boolean;
  readonly placeholder?: string;
  readonly onTyping?: (typing: boolean) => void;
  onSend(payload: {
    text: string;
    attachments: Attachment[];
    images: UploadImage[];
  }): Promise<boolean>;
  readonly controls?: ChatControls;
  onError(message: string): void;
}) {
  const [text, setText] = useState(
    () => drafts.read(draftKey) ?? prefill ?? '',
  );
  const [items, setItems] = useState<DraftItem[]>([]);
  const [reading, setReading] = useState(false);
  const pendingRead = useRef<symbol | null>(null);
  const [refOpen, setRefOpen] = useState(false);
  const [refUrl, setRefUrl] = useState('');
  const [refError, setRefError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const ownInput = useRef<HTMLTextAreaElement>(null);
  const textarea = inputRef ?? ownInput;
  const swipe = useRef<number | null>(null);

  useEffect(() => {
    setText(drafts.read(draftKey) ?? prefill ?? '');
    setItems([]);
    setReading(false);
    return () => {
      pendingRead.current = null;
    };
  }, [drafts, draftKey, prefill]);

  const updateText = (next: string) => {
    setText(next);
    drafts.write(draftKey, next || (prefill ? '' : null));
    onTyping?.(next.trim().length > 0);
  };

  const slash = useSlashPicker(controls, text, updateText, () =>
    textarea.current?.focus(),
  );
  const compact =
    variant === 'docked' &&
    !running &&
    !audience &&
    !refOpen &&
    !items.length &&
    !disabled &&
    !slash.picker;
  const steering = controls?.steering;
  const wasSteering = useRef(false);
  useEffect(() => {
    if (steering || wasSteering.current) {
      slash.close();
      textarea.current?.focus();
    }
    wasSteering.current = Boolean(steering);
  }, [steering?.target, textarea]);

  const addFiles = async (files: Iterable<File>) => {
    const incoming = [...files];
    if (disabled || sending || pendingRead.current || !incoming.length) return;
    const countProblem = countRefusal(items.length + incoming.length);
    if (countProblem) {
      onError(countProblem);
      return;
    }

    const nextItems: DraftItem[] = [];
    const existingBytes = items.reduce(
      (sum, item) => sum + (item.kind === 'image' ? item.size : 0),
      0,
    );
    const imageBytes = incoming.reduce(
      (sum, file) => sum + (looksLikeImage(file.type) ? file.size : 0),
      existingBytes,
    );
    if (imageBytes > MAX_IMAGE_BYTES) {
      onError('Images must be 4 MiB or less combined.');
      return;
    }

    const token = Symbol();
    pendingRead.current = token;
    setReading(true);
    try {
      for (const file of incoming) {
        const result = await readAttachmentFile(file);
        if (pendingRead.current !== token) return;
        if (!result.ok) {
          onError(result.message);
          return;
        }
        nextItems.push(result.item);
      }
      setItems((prev) => [...prev, ...nextItems]);
    } catch {
      if (pendingRead.current === token)
        onError('The attachment could not be read.');
    } finally {
      if (pendingRead.current === token) {
        pendingRead.current = null;
        setReading(false);
      }
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...(event.clipboardData?.files ?? [])];
    if (files.length === 0) {
      slash.paste();
      return;
    }
    event.preventDefault();
    void addFiles(files);
  };

  const submit = async () => {
    if (disabled || slash.submit() || sending || pendingRead.current) return;
    const trimmed = text.trim();
    const attachments = items
      .filter((item): item is Extract<DraftItem, { kind: 'text' }> => {
        return item.kind === 'text';
      })
      .map((item) => item.attachment);
    const images = items.flatMap((item) =>
      item.kind === 'image' ? [item.image] : [],
    );
    if (!trimmed && attachments.length === 0 && images.length === 0) return;

    const sent = await onSend({
      text: trimmed,
      attachments,
      images,
    });
    if (sent) {
      slash.close();
      drafts.sent(draftKey, text);
      setText((current) => (current === text ? '' : current));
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
    slash.close();
    updateText(next);
    setRefOpen(false);
    setRefUrl('');
    setRefError('');
    textarea.current?.focus();
  };

  if (steering && controls) {
    return (
      <SteeringInput
        steering={steering}
        textarea={textarea}
        controls={controls}
      />
    );
  }

  const canSubmit =
    !disabled &&
    !sending &&
    !reading &&
    (text.trim().length > 0 || items.length > 0);

  return (
    <PromptInput
      onSubmit={handleSubmit}
      className={
        compact
          ? 'opacity-100! max-sm:flex-row! max-sm:items-end max-sm:p-1 max-sm:[&>[data-slot=prompt-input-footer]]:contents!'
          : !disabled
            ? 'opacity-100!'
            : undefined
      }
    >
      {slash.picker}
      {items.length > 0 && (
        <PromptInputHeader>
          <PromptInputAttachments>
            {items.map((item) => {
              const label =
                item.kind === 'image' ? item.image.name : item.attachment.name;
              return (
                <PromptInputAttachment
                  key={item.id}
                  name={label}
                  previewUrl={
                    item.kind === 'image'
                      ? `data:${item.image.mimeType};base64,${item.image.data}`
                      : undefined
                  }
                  onRemove={() =>
                    setItems((prev) => prev.filter((one) => one.id !== item.id))
                  }
                />
              );
            })}
          </PromptInputAttachments>
        </PromptInputHeader>
      )}

      {refOpen && (
        <div className="border-b border-border bg-muted/40 px-3.5 py-2.5">
          <label
            htmlFor="mate-reference-url"
            className="block font-mono text-xs text-muted-foreground"
          >
            Link to a kthx site, ChatGPT, or Gemini
          </label>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <Input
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
              className="h-10 min-w-0 flex-1 text-base sm:h-8 sm:text-xs"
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

      <PromptInputBody
        className={
          compact ? 'max-sm:min-w-0 max-sm:flex-1 max-sm:p-0' : undefined
        }
      >
        <PromptInputTextarea
          ref={textarea}
          onTouchStart={(e) => {
            swipe.current =
              e.touches.length === 1 && !e.currentTarget.scrollTop
                ? e.touches[0]!.clientY
                : null;
          }}
          onTouchEnd={(e) => {
            if (
              swipe.current !== null &&
              e.changedTouches[0]!.clientY - swipe.current > 60
            )
              e.currentTarget.blur();
            swipe.current = null;
          }}
          className="max-sm:field-sizing-content max-sm:min-h-11 max-sm:max-h-[min(25dvh,9rem)] max-sm:text-base pointer-coarse:text-base"
          value={text}
          disabled={disabled}
          rows={rows ?? (variant === 'hero' ? 3 : 2)}
          placeholder={placeholder ?? 'Ask anything…'}
          aria-label="Message"
          onPaste={handlePaste}
          onChange={slash.change}
          onCompositionStart={slash.close}
          onKeyDown={(event) => {
            if (
              event.nativeEvent?.isComposing ||
              event.keyCode === 229 ||
              slash.keyDown(event)
            )
              return;
            if (
              event.key !== 'Enter' ||
              event.shiftKey ||
              window.matchMedia?.('(max-width: 639px) and (pointer: coarse)')
                .matches
            ) {
              return;
            }
            event.preventDefault();
            void submit();
          }}
        />
      </PromptInputBody>

      <PromptInputFooter className="flex-wrap max-sm:justify-start max-sm:gap-x-1 max-sm:gap-y-0 max-sm:px-2">
        <PromptInputTools className="max-sm:contents">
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
          {!disabled && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <PromptInputButton
                  size="icon-sm"
                  className="size-11 max-sm:order-first sm:hidden"
                  aria-label="Add attachment or link"
                >
                  <Plus aria-hidden="true" />
                </PromptInputButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side="top"
                align="start"
                collisionPadding={8}
                className="w-56"
              >
                <DropdownMenuItem
                  className="min-h-11"
                  disabled={
                    reading || sending || items.length >= MAX_ATTACHMENTS
                  }
                  onSelect={() => fileInput.current?.click()}
                >
                  <Paperclip />
                  Files or screenshots
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="min-h-11"
                  onSelect={() => setRefOpen((open) => !open)}
                >
                  <Link2 />
                  {refOpen ? 'Close reference' : 'Add a reference'}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {!disabled && items.length < MAX_ATTACHMENTS && (
            <PromptInputButton
              size="icon-sm"
              className="max-sm:hidden"
              aria-label="Attach files or screenshots"
              disabled={reading || sending}
              title="Attach text files or screenshots (images up to 4 MiB combined)"
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip aria-hidden="true" className="size-4" />
            </PromptInputButton>
          )}
          {!disabled && (
            <PromptInputButton
              size="icon-sm"
              className="max-sm:hidden"
              aria-label="Add a reference"
              title="Add a reference link"
              onClick={() => setRefOpen((open) => !open)}
            >
              <Link2 aria-hidden="true" className="size-4" />
            </PromptInputButton>
          )}
          {modelPicker && (
            <div
              className={
                compact
                  ? 'flex min-w-0 flex-wrap items-center gap-1 max-sm:shrink-0'
                  : 'flex min-w-0 flex-wrap items-center gap-1 max-sm:flex-1'
              }
            >
              {modelPicker}
            </div>
          )}
          {audience}
        </PromptInputTools>

        <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1.5 max-sm:ml-auto">
          {toolbarRight}
          {!disabled && controls && <TurnStop controls={controls} />}
          <PromptInputSubmit
            size="sm"
            status={sending ? 'submitted' : 'ready'}
            aria-label={running ? 'Queue message' : 'Send'}
            disabled={!canSubmit}
            className="max-sm:size-11 max-sm:p-0 enabled:shadow-md enabled:shadow-primary/30 disabled:opacity-30"
          >
            <Send aria-hidden="true" className="size-3.5" />
            <span className="max-sm:sr-only">{running ? 'Queue' : 'Send'}</span>
          </PromptInputSubmit>
        </div>
      </PromptInputFooter>
    </PromptInput>
  );
}

export function TurnStop({ controls }: { controls: ChatControls }) {
  if (!controls.canStopTurn && !controls.turnStop) return null;
  const explicit =
    controls.steering ||
    controls.assignments.some((item) => item.status === 'running');
  const label = explicit ? 'Stop entire Turn' : 'Stop';
  return (
    <>
      {controls.turnStop && (
        <span className="text-xs" role="status">
          {controls.turnStop}
        </span>
      )}
      {controls.canStopTurn && (
        <Button
          type="button"
          size="sm"
          variant="destructive"
          aria-label={label}
          title="Stop the entire turn, its background work and pending wake. This does not reverse side effects."
          className={explicit ? 'max-sm:h-11' : 'max-sm:size-11 max-sm:p-0'}
          onClick={controls.stopTurn}
        >
          <Square aria-hidden="true" className="size-3.5 fill-current" />
          <span className="max-sm:sr-only">{label}</span>
          {explicit && (
            <span aria-hidden="true" className="sm:hidden">
              Stop all
            </span>
          )}
        </Button>
      )}
    </>
  );
}

function SteeringInput({
  steering,
  textarea,
  controls,
}: {
  steering: Steering;
  textarea: RefObject<HTMLTextAreaElement | null>;
  controls: ChatControls;
}) {
  const [text, setText] = useState('');
  const { target, pending, active, allowFollowUp } = steering;
  const submit = () => {
    if (active && !pending && text.trim()) steering.send(text, 'steer');
  };
  return (
    <PromptInput
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <PromptInputHeader>
        <div className="min-w-0 flex-1 text-xs">
          <p className="truncate font-medium">
            Steering {target.title} ({target.id})
            {target.run !== undefined && ` · Run #${target.run}`}
          </p>
          {!active && (
            <p role="status">
              This run is no longer available for steering. Your text is kept
              here.
            </p>
          )}
          {steering.error && (
            <p role="alert" className="text-destructive">
              {steering.error}
            </p>
          )}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={pending}
          onClick={steering.cancel}
        >
          Cancel steering
        </Button>
      </PromptInputHeader>
      <PromptInputBody>
        <PromptInputTextarea
          ref={textarea}
          rows={2}
          value={text}
          disabled={pending}
          aria-label={`Steer ${target.title}`}
          placeholder="Redirect this run with text only…"
          onChange={(event) => setText(event.currentTarget.value)}
          onPaste={(event) => {
            if (event.clipboardData?.files?.length) event.preventDefault();
          }}
          onKeyDown={(event) => {
            if (
              event.nativeEvent?.isComposing ||
              event.keyCode === 229 ||
              pending
            )
              return;
            if (event.key === 'Escape') {
              event.preventDefault();
              steering.cancel();
            } else if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !window.matchMedia?.('(max-width: 639px) and (pointer: coarse)')
                .matches
            ) {
              event.preventDefault();
              submit();
            }
          }}
        />
      </PromptInputBody>
      <PromptInputFooter className="flex-wrap">
        <TurnStop controls={controls} />
        {active && (
          <Button type="submit" size="sm" disabled={pending || !text.trim()}>
            Send steering
          </Button>
        )}
        {allowFollowUp && (
          <Button
            type="button"
            size="sm"
            disabled={pending || !text.trim()}
            onClick={() => steering.send(text, 'follow-up')}
          >
            Send as follow-up
          </Button>
        )}
      </PromptInputFooter>
    </PromptInput>
  );
}
