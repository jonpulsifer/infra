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

export const ADAPTER_LOGO: Record<string, LogoName> = {
  kubernetes: 'kubernetes',
  cloudrun: 'google-cloud',
  static: 'google-cloud',
  vercel: 'vercel',
  'cloudflare-pages': 'cloudflare',
  'cloudflare-workers': 'cloudflare-workers',
  'cloud-run-functions': 'google-cloud',
};
export function TargetIcon({ adapter }: { readonly adapter: string }) {
  const logo = ADAPTER_LOGO[adapter];
  return logo ? <Logo name={logo} className="size-4" /> : null;
}
