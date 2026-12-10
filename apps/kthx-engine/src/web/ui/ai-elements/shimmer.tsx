import type { ComponentProps, CSSProperties } from 'react';
import { cn } from '../utils.ts';

export function Shimmer({
  children,
  className,
  duration = 2,
  spread = 2,
  ...props
}: ComponentProps<'span'> & {
  duration?: number;
  spread?: number;
}) {
  const dynamicSpread =
    typeof children === 'string' ? Math.max(children.length, 8) * spread : 24;
  return (
    <span
      data-slot="shimmer"
      style={
        {
          '--spread': `${dynamicSpread}px`,
          animationDuration: `${duration}s`,
        } as CSSProperties
      }
      className={cn(
        'relative inline-block bg-[length:250%_100%,auto] bg-clip-text text-transparent',
        'bg-[linear-gradient(90deg,transparent_calc(50%-var(--spread)),var(--color-foreground),transparent_calc(50%+var(--spread))),linear-gradient(var(--color-muted-foreground),var(--color-muted-foreground))]',
        '[background-repeat:no-repeat,padding-box]',
        'motion-safe:animate-shimmer-sweep',
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}
