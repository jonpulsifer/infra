import cloudflare from './cloudflare.svg';
import cloudflareWorkers from './cloudflare-workers.svg';
import github from './github.svg';
import googleCloud from './google-cloud.svg';
import kubernetes from './kubernetes.svg';
import nixos from './nixos.svg';
import vercel from './vercel.svg';

export const logos = {
  cloudflare,
  'cloudflare-workers': cloudflareWorkers,
  github,
  'google-cloud': googleCloud,
  kubernetes,
  nixos,
  vercel,
} as const;

export type LogoName = keyof typeof logos;
