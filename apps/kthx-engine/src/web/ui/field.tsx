import { Root as LabelRoot } from '@radix-ui/react-label';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from './utils.ts';

export function Label({
  className,
  ...props
}: ComponentProps<typeof LabelRoot>) {
  return (
    <LabelRoot
      data-slot="label"
      className={cn(
        'text-caption font-semibold uppercase tracking-eyebrow text-muted-foreground',
        'select-none peer-disabled:cursor-not-allowed peer-disabled:opacity-50',
        className,
      )}
      {...props}
    />
  );
}

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return (
    <input
      data-slot="input"
      className={cn(
        'h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 py-1 shadow-xs',
        'font-mono text-body text-foreground transition-[color,box-shadow]',
        'placeholder:text-muted-foreground',
        'focus-visible:border-ring focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
        'aria-invalid:border-destructive aria-invalid:ring-destructive/20',
        'disabled:cursor-not-allowed disabled:opacity-60',
        className,
      )}
      {...props}
    />
  );
}

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'flex field-sizing-content min-h-16 w-full rounded-md border border-input bg-background px-3 py-2 shadow-xs',
        'text-ui text-foreground transition-[color,box-shadow]',
        'placeholder:text-muted-foreground',
        'focus-visible:border-ring focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
        'aria-invalid:border-destructive aria-invalid:ring-destructive/20',
        'disabled:cursor-not-allowed disabled:opacity-60',
        className,
      )}
      {...props}
    />
  );
}

export function Field({
  name,
  label,
  hint,
  issue,
  className,
  children,
  ...props
}: Omit<ComponentProps<'input'>, 'children'> & {
  name: string;
  label: string;
  hint?: string;
  issue?: string | null;
  children?: ReactNode;
}) {
  return (
    <div data-slot="field" className={cn('flex flex-col gap-1.5', className)}>
      <Label htmlFor={name}>{label}</Label>
      {children ?? (
        <Input
          id={name}
          name={name}
          aria-invalid={issue ? true : undefined}
          aria-describedby={issue ? `${name}-issue` : undefined}
          className={issue ? 'border-destructive' : undefined}
          {...props}
        />
      )}
      {issue ? (
        <p id={`${name}-issue`} className="text-xs text-destructive">
          {issue}
        </p>
      ) : hint ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}
