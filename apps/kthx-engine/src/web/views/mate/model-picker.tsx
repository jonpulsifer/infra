import { Portal } from '@radix-ui/react-dropdown-menu';
import { Check, Cpu } from 'lucide-react';
import { type RefObject, useRef } from 'react';
import {
  ModelSelector,
  ModelSelectorContent,
  ModelSelectorItem,
  ModelSelectorSeparator,
  ModelSelectorTrigger,
} from '../../ui/ai-elements/model-selector.tsx';
import {
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '../../ui/dropdown-menu.tsx';
import { modelDisplayName, modelName } from './lib/models.ts';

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
  readonly onSaveDefault: (model: string | null) => void;
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const picked = useRef(false);
  const listed = models.includes(value);
  const name = modelDisplayName(value);
  const inComposer = threadModel !== undefined;
  const activeLabel = activeModel
    ? `Running on ${modelName(activeModel)}`
    : null;
  const level = effort || (value === threadModel ? threadEffort : null);
  const choose = (model: string, nextEffort = '') => {
    picked.current = true;
    onPick(model, nextEffort);
  };

  return (
    <ModelSelector modal={false}>
      <ModelSelectorTrigger
        aria-label={inComposer ? 'Model for the next reply' : 'Model'}
        title={activeLabel ?? (value || undefined)}
        aria-description={`${value} · ${level || 'Default'}`}
        className="max-w-40"
      >
        <Cpu aria-hidden="true" className="size-3.5 text-muted-foreground" />
        <span className="truncate">{name || 'Model'}</span>
        {level && (
          <span className="shrink-0 text-xs text-muted-foreground">
            {level}
          </span>
        )}
      </ModelSelectorTrigger>
      <ModelSelectorContent
        className="max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          if (!picked.current) return;
          picked.current = false;
          if (!inputRef.current) return;
          event.preventDefault();
          inputRef.current.focus();
        }}
      >
        <DropdownMenuLabel>
          {threadModel === undefined
            ? 'Model for this chat'
            : 'Model for the next reply'}
        </DropdownMenuLabel>
        {activeLabel ? (
          <DropdownMenuLabel>{activeLabel}</DropdownMenuLabel>
        ) : null}
        {threadModel ? (
          <ModelSelectorItem
            selected={value === threadModel && !effort}
            onSelect={() => choose('')}
          >
            Thread default: {modelName(threadModel)}
          </ModelSelectorItem>
        ) : null}
        {models.map((model) => (
          <DropdownMenuSub key={model}>
            <DropdownMenuSubTrigger className="gap-2 text-xs">
              <span className="grid min-w-0">
                <span>
                  {modelDisplayName(model)}{' '}
                  {textOnlyModels?.includes(model) && (
                    <span className="text-[10px] text-muted-foreground">
                      Text only
                    </span>
                  )}
                </span>
                <code className="text-[10px] text-muted-foreground [overflow-wrap:anywhere]">
                  {model}
                </code>
              </span>
              {value === model && (
                <Check aria-label="Selected" className="size-3.5 shrink-0" />
              )}
            </DropdownMenuSubTrigger>
            <Portal>
              <DropdownMenuSubContent className="min-w-28 max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto">
                {['', ...(modelEfforts?.[model] ?? [])].map((option) => (
                  <ModelSelectorItem
                    key={option}
                    className="capitalize"
                    selected={value === model && effort === option}
                    onSelect={() => choose(model, option)}
                  >
                    {option ||
                      (model === threadModel && threadEffort
                        ? `Default (${threadEffort})`
                        : 'Default')}
                  </ModelSelectorItem>
                ))}
              </DropdownMenuSubContent>
            </Portal>
          </DropdownMenuSub>
        ))}
        <ModelSelectorSeparator />
        <DropdownMenuLabel>
          New chats: {defaultModel ? modelName(defaultModel) : 'agent default'}
        </DropdownMenuLabel>
        <ModelSelectorItem
          disabled={!listed || value === defaultModel || savingDefault}
          onSelect={() => onSaveDefault(value)}
        >
          Make this my default
        </ModelSelectorItem>
        {defaultModel ? (
          <ModelSelectorItem
            disabled={savingDefault}
            onSelect={() => onSaveDefault(null)}
          >
            Reset to agent default
          </ModelSelectorItem>
        ) : null}
      </ModelSelectorContent>
    </ModelSelector>
  );
}
