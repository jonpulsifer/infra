import type { ComponentProps } from 'react';
import { Button } from '../button.tsx';
import { Item, ItemActions, ItemContent, ItemTitle } from '../item.tsx';
import { cn } from '../utils.ts';

export function Confirmation({
  variant = 'default',
  className,
  ...props
}: Omit<ComponentProps<typeof Item>, 'variant'> & {
  variant?: 'default' | 'destructive' | 'warning' | 'success';
}) {
  return (
    <Item
      data-slot="confirmation"
      variant="outline"
      className={cn(
        variant === 'destructive' &&
          'border-destructive/40 bg-destructive/5 text-destructive',
        className,
      )}
      {...props}
    />
  );
}

export function ConfirmationTitle({
  className,
  ...props
}: ComponentProps<typeof ItemTitle>) {
  return (
    <ItemTitle
      data-slot="confirmation-title"
      className={className}
      {...props}
    />
  );
}

export function ConfirmationDescription({
  className,
  children,
  ...props
}: ComponentProps<'div'>) {
  return (
    <ItemContent
      data-slot="confirmation-description"
      className={className}
      {...props}
    >
      <div
        data-slot="item-description"
        className="text-left text-sm leading-normal text-foreground/90"
      >
        {children}
      </div>
    </ItemContent>
  );
}

export function ConfirmationActions({
  className,
  ...props
}: ComponentProps<typeof ItemActions>) {
  return (
    <ItemActions
      data-slot="confirmation-actions"
      className={cn('ml-auto', className)}
      {...props}
    />
  );
}

export function ConfirmationAction(props: ComponentProps<typeof Button>) {
  return <Button type="button" size="sm" variant="outline" {...props} />;
}
