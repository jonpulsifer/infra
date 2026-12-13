import { type ReactNode, useId } from 'react';
import {
  ModelSelector,
  ModelSelectorContent,
  ModelSelectorList,
  ModelSelectorTrigger,
} from '../ui/ai-elements/model-selector.tsx';
import {
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '../ui/dropdown-menu.tsx';
export interface SettingOption<T extends string> {
  readonly value: T;
  readonly title: string;
  readonly icon?: ReactNode;
  readonly note?: string;
  readonly disabled?: boolean;
}

export function SettingSelect<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  compare = false,
}: {
  readonly label: string;
  readonly value: T | null;
  readonly options: readonly SettingOption<T>[];
  readonly onChange: (value: T) => void;
  readonly disabled?: boolean;
  readonly compare?: boolean;
}) {
  const id = useId();
  const current = options.find((o) => o.value === value);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-medium">
        {label}
      </label>
      <ModelSelector>
        <ModelSelectorTrigger
          id={id}
          disabled={disabled || options.length === 0}
          className="h-8 w-full min-w-0 justify-between dark:bg-background"
        >
          {current?.icon}
          <span className="min-w-0 flex-1 truncate text-left">
            {current?.title ?? (value || 'Choose…')}
          </span>
        </ModelSelectorTrigger>
        <ModelSelectorContent className="w-[min(23rem,90vw)]">
          <ModelSelectorList className="max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))]">
            <DropdownMenuRadioGroup
              aria-label={label}
              value={value ?? ''}
              onValueChange={(next) => {
                const option = options.find((o) => o.value === next);
                if (option && !option.disabled && option.value !== value)
                  onChange(option.value);
              }}
            >
              {options.map((o) => (
                <DropdownMenuRadioItem
                  key={o.value}
                  value={o.value}
                  textValue={o.title}
                  disabled={!!o.disabled}
                  className="data-[disabled]:opacity-75"
                >
                  {o.icon}
                  <span className="min-w-0 break-words">
                    {o.title}
                    {o.note && (
                      <span
                        className={
                          o.disabled
                            ? 'block text-xs text-destructive'
                            : 'block text-xs text-muted-foreground'
                        }
                      >
                        {o.note}
                      </span>
                    )}
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </ModelSelectorList>
        </ModelSelectorContent>
      </ModelSelector>
      {current?.note && (
        <p
          className={
            current.disabled
              ? 'text-xs text-destructive'
              : 'text-xs text-muted-foreground'
          }
        >
          {current.note}
        </p>
      )}
      {compare && options.length > 0 && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer hover:text-foreground">
            Compare options ({options.length})
          </summary>
          <ul className="mt-1 divide-y">
            {options.map((o) => (
              <li key={o.value} className="py-1.5">
                <strong>{o.title}</strong>{' '}
                <span className={o.disabled ? 'text-destructive' : ''}>
                  {o.note}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
