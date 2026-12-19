import { CheckIcon, ChevronDownIcon, SearchIcon } from 'lucide-react';
import { type ComponentProps, type ReactNode, useMemo, useState } from 'react';
import { Button } from '../button.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../dropdown-menu.tsx';
import { Input } from '../input.tsx';
import { cn } from '../utils.ts';

export function ModelSelector(props: ComponentProps<typeof DropdownMenu>) {
  return <DropdownMenu data-slot="model-selector" {...props} />;
}

export function ModelSelectorTrigger({
  className,
  children,
  ...props
}: ComponentProps<typeof Button>) {
  return (
    <DropdownMenuTrigger asChild>
      <Button
        data-slot="model-selector-trigger"
        type="button"
        variant="outline"
        size="sm"
        className={cn('gap-1.5 font-normal', className)}
        {...props}
      >
        {children}
        <ChevronDownIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      </Button>
    </DropdownMenuTrigger>
  );
}

export function ModelSelectorContent({
  className,
  align = 'start',
  ...props
}: ComponentProps<typeof DropdownMenuContent>) {
  return (
    <DropdownMenuContent
      data-slot="model-selector-content"
      align={align}
      className={cn('w-60 p-1', className)}
      {...props}
    />
  );
}

export function ModelSelectorInput({
  value,
  onValueChange,
  placeholder = 'Filter…',
  className,
}: {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly placeholder?: string;
  readonly className?: string;
}) {
  return (
    <div
      data-slot="model-selector-input"
      className={cn(
        'flex items-center gap-1.5 border-b border-border px-2 pb-1.5 pt-1',
        className,
      )}
    >
      <SearchIcon
        aria-hidden="true"
        className="size-3.5 shrink-0 text-muted-foreground"
      />
      <Input
        type="search"
        value={value}
        onChange={(event) => onValueChange(event.currentTarget.value)}
        onKeyDown={(event) => event.stopPropagation()}
        placeholder={placeholder}
        className="h-7 border-0 px-0 text-xs shadow-none focus-visible:ring-0 dark:bg-transparent"
      />
    </div>
  );
}

export function ModelSelectorList({
  className,
  ...props
}: ComponentProps<'div'>) {
  return (
    <div
      data-slot="model-selector-list"
      className={cn('max-h-64 overflow-y-auto py-0.5', className)}
      {...props}
    />
  );
}

export function ModelSelectorEmpty({
  className,
  children = 'No matching options.',
  ...props
}: ComponentProps<'p'>) {
  return (
    <p
      data-slot="model-selector-empty"
      className={cn(
        'px-2 py-4 text-center text-xs text-muted-foreground',
        className,
      )}
      {...props}
    >
      {children}
    </p>
  );
}

export function ModelSelectorGroup({
  label,
  className,
  children,
}: {
  readonly label?: string;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <DropdownMenuGroup className={className}>
      {label ? <DropdownMenuLabel>{label}</DropdownMenuLabel> : null}
      {children}
    </DropdownMenuGroup>
  );
}

export function ModelSelectorSeparator(
  props: ComponentProps<typeof DropdownMenuSeparator>,
) {
  return <DropdownMenuSeparator {...props} />;
}

export function ModelSelectorItem({
  selected = false,
  className,
  children,
  ...props
}: ComponentProps<typeof DropdownMenuItem> & {
  readonly selected?: boolean;
}) {
  return (
    <DropdownMenuItem
      data-slot="model-selector-item"
      className={cn('justify-between gap-2 text-xs', className)}
      {...props}
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
      {selected ? (
        <CheckIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 text-foreground"
        />
      ) : null}
    </DropdownMenuItem>
  );
}

export function ModelSelectorName({
  className,
  ...props
}: ComponentProps<'span'>) {
  return (
    <span
      data-slot="model-selector-name"
      className={cn('truncate font-medium text-foreground', className)}
      {...props}
    />
  );
}

export function ModelSelectorMeta({
  className,
  ...props
}: ComponentProps<'span'>) {
  return (
    <span
      data-slot="model-selector-meta"
      className={cn(
        'truncate font-mono text-[11px] text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}

export interface SelectorOption {
  readonly icon?: ReactNode;
  readonly value: string;
  readonly label: string;
  readonly description?: string;
  readonly meta?: string;
  readonly disabled?: boolean;
}

export function OptionSelector({
  id,
  name,
  label,
  value,
  options,
  onValueChange,
  icon,
  iconOnly = false,
  placeholder,
  fullWidth = false,
  disabled = false,
  searchable,
  side,
  variant = 'outline',
  align = 'start',
  className,
}: {
  readonly id?: string;
  readonly name?: string;
  readonly label: string;
  readonly value: string;
  readonly options: readonly SelectorOption[];
  readonly onValueChange: (next: string) => void;
  readonly icon?: ReactNode;
  readonly iconOnly?: boolean;
  readonly placeholder?: string;
  readonly fullWidth?: boolean;
  readonly disabled?: boolean;
  readonly searchable?: boolean;
  readonly side?: 'top' | 'bottom';
  readonly variant?: ComponentProps<typeof Button>['variant'];
  readonly align?: 'start' | 'center' | 'end';
  readonly className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const showSearch = searchable ?? options.length > 6;
  const matched = options.find((option) => option.value === value);
  const current = matched ?? (value === '' ? undefined : options[0]);
  const displayLabel = current?.label ?? placeholder ?? label;
  const isPlaceholder = current === undefined;

  const visible = useMemo(() => {
    const trimmed = query.trim().toLocaleLowerCase();
    if (!trimmed) return options;
    return options.filter((option) =>
      `${option.label} ${option.description ?? ''} ${option.meta ?? ''}`
        .toLocaleLowerCase()
        .includes(trimmed),
    );
  }, [options, query]);

  return (
    <ModelSelector
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
    >
      {name ? <input type="hidden" name={name} value={value} /> : null}
      <ModelSelectorTrigger
        id={id}
        variant={variant}
        aria-label={label}
        aria-description={displayLabel}
        title={iconOnly ? `${label}: ${displayLabel}` : undefined}
        disabled={disabled || options.length === 0}
        className={cn(
          fullWidth && 'h-8 w-full justify-between px-2.5',
          iconOnly && 'size-8 p-0 [&>svg:last-child]:hidden',
          className,
        )}
      >
        {icon ?? current?.icon}
        <span
          className={cn(
            'truncate',
            fullWidth ? 'min-w-0 flex-1 text-left' : 'max-w-36',
            isPlaceholder && 'text-muted-foreground',
            iconOnly && 'sr-only',
          )}
        >
          {displayLabel}
        </span>
      </ModelSelectorTrigger>
      {open ? (
        <ModelSelectorContent
          align={align}
          side={side}
          className={
            current?.description
              ? 'w-[var(--radix-dropdown-menu-trigger-width)]'
              : undefined
          }
        >
          {showSearch ? (
            <ModelSelectorInput
              value={query}
              onValueChange={setQuery}
              placeholder={`Filter ${label.toLowerCase()}…`}
            />
          ) : null}
          <ModelSelectorList>
            {visible.length === 0 ? (
              <ModelSelectorEmpty />
            ) : (
              <ModelSelectorGroup label={label}>
                {visible.map((option) => (
                  <ModelSelectorItem
                    key={option.value}
                    disabled={option.disabled}
                    selected={option.value === value}
                    onSelect={() => onValueChange(option.value)}
                  >
                    {option.icon}
                    {option.description ? (
                      <span className="grid min-w-0 flex-1 gap-0.5 py-1">
                        <span className="truncate text-base font-semibold">
                          {option.label}
                        </span>
                        <span className="whitespace-normal text-sm text-muted-foreground">
                          {option.description}
                        </span>
                        <span className="truncate font-mono text-xs text-brand">
                          {option.meta}
                        </span>
                      </span>
                    ) : (
                      <ModelSelectorName>{option.label}</ModelSelectorName>
                    )}
                    {!option.description && option.meta ? (
                      <ModelSelectorMeta className="ml-auto">
                        {option.meta}
                      </ModelSelectorMeta>
                    ) : null}
                  </ModelSelectorItem>
                ))}
              </ModelSelectorGroup>
            )}
          </ModelSelectorList>
        </ModelSelectorContent>
      ) : null}
    </ModelSelector>
  );
}
