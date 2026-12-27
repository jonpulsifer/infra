import * as Popover from '@radix-ui/react-popover';
import {
  Brain,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Star,
  X,
} from 'lucide-react';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { Button } from '../../ui/button.tsx';
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from '../../ui/sheet.tsx';
import { modelDisplayName } from './lib/models.ts';

const row =
  'flex w-full min-h-12 sm:min-h-10 items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-muted focus-visible:outline-ring aria-pressed:bg-brand/10 disabled:opacity-50';
function ModelLabel({
  model,
  textOnly,
}: {
  model: string;
  textOnly?: boolean;
}) {
  return (
    <span className="grid min-w-0 flex-1 gap-0.5">
      <span className="font-medium [overflow-wrap:anywhere]">
        {modelDisplayName(model)}{' '}
        {textOnly && (
          <span className="ml-1 text-xs font-normal text-muted-foreground">
            Text only
          </span>
        )}
      </span>
      <code className="text-[11px] text-muted-foreground [overflow-wrap:anywhere]">
        {model}
      </code>
    </span>
  );
}
export function ModelPicker({
  value,
  models,
  modelEfforts,
  textOnlyModels,
  effort,
  threadEffort,
  threadModel,
  activeModel,
  onPick,
  defaultModel,
  savingDefault,
  onSaveDefault,
  inputRef,
}: {
  readonly value: string;
  readonly models: readonly string[];
  readonly modelEfforts?: Readonly<Record<string, readonly string[]>>;
  readonly textOnlyModels?: readonly string[];
  readonly effort: string;
  readonly threadEffort?: string | null;
  readonly threadModel?: string;
  readonly activeModel?: string | null;
  readonly onPick: (model: string, effort: string) => void;
  readonly defaultModel: string | null;
  readonly savingDefault: boolean;
  readonly onSaveDefault?: (model: string | null) => void;
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const [compact, setCompact] = useState(false);
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState('');
  const picked = useRef(false);
  const swipe = useRef<number | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  const previous = useRef('');
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const media = window.matchMedia?.(
      '(max-width: 767px), (max-height: 640px)',
    );
    if (!media) return;
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (!open) return;
    if (detail) back.current?.focus();
    else if (previous.current)
      list.current
        ?.querySelector<HTMLButtonElement>(
          `[data-model="${CSS.escape(previous.current)}"]`,
        )
        ?.focus();
  }, [open, detail]);
  const changeOpen = (next: boolean) => {
    if (next) {
      previous.current = '';
      setDetail('');
    }
    setOpen(next);
  };
  const choose = (model: string, option = '') => {
    picked.current = true;
    onPick(model, option);
    setOpen(false);
  };
  const restoreFocus = (event: Event) => {
    if (!picked.current) return;
    picked.current = false;
    if (inputRef.current) {
      event.preventDefault();
      inputRef.current.focus();
    }
  };
  const level = effort || (value === threadModel ? threadEffort : null);
  const title =
    threadModel === undefined
      ? 'Model for this chat'
      : 'Model for the next reply';
  const running = activeModel
    ? `Running on ${modelDisplayName(activeModel)}`
    : null;
  const target = detail || value;
  const Root = compact ? Sheet : Popover.Root;
  const Trigger = compact ? SheetTrigger : Popover.Trigger;
  const heading = detail ? 'Thinking effort' : title;
  const body = (
    <>
      <div
        className="shrink-0 touch-none border-b border-border px-3 pr-14"
        onTouchStart={(event) => {
          swipe.current = event.touches[0]?.clientY ?? null;
        }}
        onTouchEnd={(event) => {
          const start = swipe.current;
          swipe.current = null;
          if (
            compact &&
            start !== null &&
            (event.changedTouches[0]?.clientY ?? start) - start > 60
          )
            setOpen(false);
        }}
      >
        {compact && (
          <div className="relative left-5 mx-auto mt-2 h-1 w-10 rounded-full bg-muted-foreground/40" />
        )}
        <div className="flex min-h-12 items-center gap-2 text-sm font-semibold">
          {detail && (
            <button
              type="button"
              ref={back}
              className="flex min-h-11 items-center gap-1 text-muted-foreground hover:text-foreground"
              onClick={() => setDetail('')}
            >
              <ChevronLeft className="size-4" />
              Models
            </button>
          )}
          {compact ? (
            <SheetTitle className="text-sm">{heading}</SheetTitle>
          ) : (
            heading
          )}
        </div>
        {running && (
          <p className="pb-2 text-xs text-muted-foreground">{running}</p>
        )}
      </div>
      <div
        ref={list}
        key={detail}
        className="min-h-0 overflow-y-auto overscroll-contain p-1.5"
      >
        {detail ? (
          <div className="motion-safe:animate-in motion-safe:slide-in-from-right-3">
            <div className="px-3 py-2 text-sm">
              <ModelLabel
                model={detail}
                textOnly={textOnlyModels?.includes(detail)}
              />
            </div>
            {['', ...(modelEfforts?.[detail] ?? [])].map((option) => {
              const selected = value === detail && effort === option;
              return (
                <button
                  type="button"
                  key={option}
                  className={row}
                  aria-pressed={selected}
                  onClick={() => choose(detail, option)}
                >
                  <span className="flex-1 capitalize">
                    {option === 'xhigh'
                      ? 'Extra high'
                      : option ||
                        (detail === threadModel && threadEffort
                          ? `Default (${threadEffort})`
                          : 'Default')}
                  </span>
                  {selected && <Check className="size-4 text-brand" />}
                </button>
              );
            })}
          </div>
        ) : (
          <>
            {threadModel && (
              <button type="button" className={row} onClick={() => choose('')}>
                Thread default: {modelDisplayName(threadModel)}
                {value === threadModel && !effort && (
                  <Check className="ml-auto size-4 shrink-0" />
                )}
              </button>
            )}
            {models.map((model) => {
              const hasLevels = Boolean(modelEfforts?.[model]?.length);
              return (
                <button
                  key={model}
                  type="button"
                  className={row}
                  aria-pressed={value === model}
                  data-model={model}
                  onClick={() => {
                    if (!hasLevels) {
                      choose(model);
                      return;
                    }
                    previous.current = model;
                    setDetail(model);
                  }}
                >
                  <ModelLabel
                    model={model}
                    textOnly={textOnlyModels?.includes(model)}
                  />
                  {value === model && (
                    <Check className="size-4 shrink-0 text-brand" />
                  )}
                  {hasLevels && (
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  )}
                </button>
              );
            })}
          </>
        )}
        {onSaveDefault && (
          <div className="mt-1 border-t border-border pt-2">
            <p className="px-3 text-xs text-muted-foreground">
              New chats:{' '}
              {defaultModel ? modelDisplayName(defaultModel) : 'agent default'}
            </p>
            <button
              type="button"
              className={row}
              disabled={
                !models.includes(target) ||
                target === defaultModel ||
                savingDefault
              }
              onClick={() => onSaveDefault(target)}
            >
              <Star className="size-4 shrink-0" />
              Set {modelDisplayName(target)} as default
            </button>
            {defaultModel && (
              <button
                type="button"
                className={row}
                disabled={savingDefault}
                onClick={() => onSaveDefault(null)}
              >
                Reset to agent default
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
  return (
    <Root open={open} onOpenChange={changeOpen}>
      <Trigger asChild>
        <Button
          data-slot="model-selector-trigger"
          type="button"
          variant="ghost"
          size="sm"
          aria-label={threadModel === undefined ? 'Model' : title}
          title={running ?? (value || undefined)}
          aria-description={`${value} · ${level || 'Default'}`}
          className="max-w-40 gap-1.5 font-normal"
        >
          <Cpu
            aria-hidden="true"
            className="hidden size-3.5 text-muted-foreground sm:block"
          />
          <Brain aria-hidden="true" className="size-4 sm:hidden" />
          <span className="hidden truncate sm:inline">
            {modelDisplayName(value) || 'Model'}
          </span>
          {level && (
            <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
              {level}
            </span>
          )}
          <ChevronDown
            aria-hidden="true"
            className="hidden size-3.5 shrink-0 text-muted-foreground sm:block"
          />
        </Button>
      </Trigger>
      {compact ? (
        <SheetContent
          side="bottom"
          aria-describedby={undefined}
          onCloseAutoFocus={restoreFocus}
          className="max-h-[85dvh] gap-0 rounded-t-2xl pb-[env(safe-area-inset-bottom)] [&>button]:top-2 [&>button]:right-2 [&>button]:size-11"
        >
          {body}
        </SheetContent>
      ) : (
        <Popover.Portal>
          <Popover.Content
            aria-label={heading}
            align="start"
            sideOffset={6}
            collisionPadding={8}
            onCloseAutoFocus={restoreFocus}
            className="relative z-50 flex max-h-[min(32rem,var(--radix-popover-content-available-height))] w-80 flex-col rounded-xl border border-border bg-popover text-popover-foreground shadow-lg"
          >
            {body}
            <Popover.Close
              aria-label="Close"
              className="absolute top-2 right-2 grid size-8 place-items-center rounded-md hover:bg-muted"
            >
              <X className="size-4" />
            </Popover.Close>
          </Popover.Content>
        </Popover.Portal>
      )}
    </Root>
  );
}
