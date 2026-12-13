import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cva, type VariantProps } from 'class-variance-authority';
import { type ComponentProps, type ReactNode, useEffect, useRef } from 'react';
import { cn } from './utils.ts';

export interface TabItem {
  readonly id: string;
  readonly label: string;
  readonly count?: number;
  readonly icon?: ReactNode;
}

export function Tabs({
  items,
  current,
  onSelect,
  variant = 'line',
  label,
  className,
}: {
  readonly items: readonly TabItem[];
  readonly current: string;
  readonly onSelect: (id: string) => void;
  readonly variant?: 'line' | 'pill';
  readonly label?: string;
  readonly className?: string;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const moved = useRef(false);

  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    const index = items.findIndex((item) => item.id === current);
    const node = strip.current?.children[index];
    if (node instanceof HTMLElement) node.focus();
  }, [current, items]);

  const step = (delta: number, from: number) => {
    const next = items[Math.min(items.length - 1, Math.max(0, from + delta))];
    if (!next || next.id === current) return;
    moved.current = true;
    onSelect(next.id);
  };

  return (
    <div
      data-slot="tabs"
      ref={strip}
      role="tablist"
      aria-label={label}
      className={cn(
        'flex flex-wrap items-center',
        variant === 'line' ? 'gap-5 border-b border-border' : 'gap-1.5',
        className,
      )}
    >
      {items.map((item, index) => {
        const selected = item.id === current;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onSelect(item.id)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight') {
                event.preventDefault();
                step(1, index);
              } else if (event.key === 'ArrowLeft') {
                event.preventDefault();
                step(-1, index);
              } else if (event.key === 'Home') {
                event.preventDefault();
                step(-items.length, index);
              } else if (event.key === 'End') {
                event.preventDefault();
                step(items.length, index);
              }
            }}
            className={cn(
              'inline-flex items-center gap-2 text-sm font-medium transition-colors',
              variant === 'line'
                ? cn(
                    '-mb-px border-b-2 px-0.5 pb-2.5',
                    selected
                      ? 'border-primary text-foreground'
                      : 'border-transparent text-muted-foreground hover:text-foreground',
                  )
                : cn(
                    'rounded-full px-3 py-1.5',
                    selected
                      ? 'bg-accent text-accent-foreground'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                  ),
            )}
          >
            {item.icon}
            {item.label}
            {item.count === undefined ? null : (
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 font-mono text-[11px] font-medium leading-none tabular-nums',
                  selected
                    ? 'bg-accent text-accent-foreground'
                    : 'bg-muted text-muted-foreground',
                )}
              >
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function TabsRoot({
  className,
  ...props
}: ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      className={cn('flex flex-col gap-2', className)}
      {...props}
    />
  );
}

const tabsListVariants = cva(
  'inline-flex w-fit items-center justify-center rounded-lg p-[3px] text-muted-foreground',
  {
    variants: {
      variant: {
        default: 'bg-muted',
        line: 'gap-1 rounded-none border-b border-border bg-transparent p-0',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

export function TabsList({
  className,
  variant = 'default',
  ...props
}: ComponentProps<typeof TabsPrimitive.List> &
  VariantProps<typeof tabsListVariants>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(tabsListVariants({ variant }), className)}
      {...props}
    />
  );
}

export function TabsTrigger({
  className,
  ...props
}: ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1 text-sm font-medium text-muted-foreground transition-all',
        'hover:text-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
        'disabled:pointer-events-none disabled:opacity-50',
        'data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs',
        className,
      )}
      {...props}
    />
  );
}

export function TabsContent({
  className,
  ...props
}: ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn('flex-1 outline-none', className)}
      {...props}
    />
  );
}

export { tabsListVariants };
