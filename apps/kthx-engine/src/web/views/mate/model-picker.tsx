import { Cpu } from 'lucide-react';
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
import { type ModelGroup, modelDisplayName, modelName } from './lib/models.ts';

export function ModelPicker({
  value,
  groups,
  threadModel,
  activeModel,
  onPick,
  defaultModel,
  savingDefault,
  onSaveDefault,
  inputRef,
}: {
  readonly value: string;
  readonly groups: readonly ModelGroup[];
  readonly threadModel?: string;
  readonly activeModel?: string | null;
  readonly onPick: (model: string) => void;
  readonly defaultModel: string | null;
  readonly savingDefault: boolean;
  readonly onSaveDefault: (model: string | null) => void;
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const picked = useRef(false);
  const listed = groups.some(({ models }) => models.includes(value));
  const name = modelDisplayName(value);
  const inComposer = threadModel !== undefined;
  const activeLabel = activeModel
    ? `Running on ${modelName(activeModel)}`
    : null;
  const choose = (model: string) => {
    picked.current = true;
    onPick(model);
  };

  return (
    <ModelSelector modal={false}>
      <ModelSelectorTrigger
        aria-label={inComposer ? 'Model for the next reply' : 'Model'}
        title={activeLabel ?? (value || undefined)}
        className="w-28"
      >
        <Cpu aria-hidden="true" className="size-3.5 text-muted-foreground" />
        <span className="truncate">{name || 'Model'}</span>
      </ModelSelectorTrigger>
      <ModelSelectorContent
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
            selected={value === threadModel}
            onSelect={() => choose('')}
          >
            Thread default: {modelName(threadModel)}
          </ModelSelectorItem>
        ) : null}
        {groups.map(({ provider, label, models }) => (
          <DropdownMenuSub key={provider}>
            <DropdownMenuSubTrigger className="text-xs">
              {label}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-64 w-52 overflow-y-auto">
              {models.map((model) => (
                <ModelSelectorItem
                  key={model}
                  selected={value === model && value !== threadModel}
                  title={model}
                  onSelect={() => choose(model)}
                >
                  <span className="grid min-w-0">
                    {modelDisplayName(model)}
                    <code className="text-[10px] text-muted-foreground [overflow-wrap:anywhere]">
                      {model}
                    </code>
                  </span>
                </ModelSelectorItem>
              ))}
            </DropdownMenuSubContent>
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
