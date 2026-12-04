import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ['micro', 'caption', 'body', 'ui', 'title', 'display', 'verdict'],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function normaliseUrl(raw: string): string {
  if (!raw) return '';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return raw;
  const fixed = raw.replace(/^(https?):?\/\//i, '$1://');
  if (fixed !== raw) return fixed;
  return `https://${raw}`;
}
