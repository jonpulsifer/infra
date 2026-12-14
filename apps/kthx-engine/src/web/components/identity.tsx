import {
  Activity,
  Atom,
  Boxes,
  Cloud,
  Compass,
  Flame,
  Globe,
  Layers,
  Orbit,
  Radio,
  Sparkles,
  Waves,
  Zap,
} from 'lucide-react';
import { cn } from '../ui/utils.ts';

export function Octopus({ className }: { readonly className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={cn('size-7 shrink-0 text-brand', className)}
      shapeRendering="crispEdges"
    >
      <path
        fill="currentColor"
        d="M6 2h12v2h2v3h2v8h2v5h-2v2h-4v-2h-2v3h-3v-4h-2v4H8v-3H6v2H2v-2H0v-5h2V7h2V4h2Z"
      />
      <path fill="var(--background)" d="M6 9h3v5H6zm9 0h3v5h-3zm-4 5h2v2h-2z" />
      <path fill="#fff" d="M6 5h4v2H6zm0 4h1v1H6zm9 0h1v1h-1z" />
    </svg>
  );
}
const icons = [
  Orbit,
  Layers,
  Activity,
  Waves,
  Flame,
  Radio,
  Sparkles,
  Atom,
  Zap,
  Boxes,
  Compass,
  Cloud,
];
const tones = [
  'bg-violet-500/15 text-violet-700 dark:text-violet-300',
  'bg-teal-500/15 text-teal-700 dark:text-teal-300',
  'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  'bg-pink-500/15 text-pink-700 dark:text-pink-300',
  'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300',
];
export function AppIcon({
  name,
  site = false,
  className,
}: {
  readonly name: string;
  readonly site?: boolean;
  readonly className?: string;
}) {
  let hash = 0;
  for (const ch of name) hash = (Math.imul(hash, 31) + ch.charCodeAt(0)) >>> 0;
  const Icon = site ? Globe : (icons[hash % icons.length] ?? Boxes);
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-current/20',
        tones[(hash >>> 3) % tones.length],
        className,
      )}
    >
      <Icon className="size-[60%]" />
    </span>
  );
}

export function RexMark({ className }: { readonly className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn('rex-mark inline-block size-9 shrink-0', className)}
    />
  );
}
