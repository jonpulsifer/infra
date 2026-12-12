import type { ComponentProps, ReactNode } from 'react';
import { Input } from './input.tsx';
import { Label } from './label.tsx';
import { Textarea } from './textarea.tsx';
import { cn } from './utils.ts';

export { Input, Label, Textarea };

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
