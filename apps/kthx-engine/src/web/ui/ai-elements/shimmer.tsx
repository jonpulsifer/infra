import type { ComponentProps, CSSProperties } from 'react';
import { cn } from '../utils.ts';

export function Shimmer({
  children,
  className,
  duration,
  style,
  ...props
}: ComponentProps<'span'> & {
  duration?: number;
  spread?: number;
}) {
  return (
    <span
      data-slot="shimmer"
      style={
        duration !== undefined
          ? ({
              '--shimmer-duration': `${duration}s`,
              ...style,
            } as CSSProperties)
          : style
      }
      className={cn(
        'shimmer text-muted-foreground motion-reduce:shimmer-none',
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}
