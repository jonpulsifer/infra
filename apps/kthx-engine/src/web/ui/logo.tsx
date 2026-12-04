import type { ComponentProps } from 'react';
import { type LogoName, logos } from '../client/logos/index.ts';
import { cn } from './utils.ts';

const MONO = new Set<LogoName>(['github', 'vercel']);

export function Logo({
  name,
  className,
  ...props
}: Omit<ComponentProps<'img'>, 'src' | 'alt'> & { name: LogoName }) {
  return (
    // biome-ignore lint/performance/noImgElement: no framework image component here
    <img
      src={logos[name]}
      alt=""
      aria-hidden="true"
      style={
        MONO.has(name) ? { filter: 'invert(var(--logo-invert))' } : undefined
      }
      className={cn('size-5 shrink-0 object-contain', className)}
      {...props}
    />
  );
}
