import type { SpaceId } from './types.ts';

export function askMateHref(
  prompt: string,
  options?: {
    readonly space?: SpaceId;
    readonly profile?: string;
    readonly site?: string;
    readonly context?: string;
  },
): string {
  const params = new URLSearchParams();
  if (options?.context) params.set('context', options.context);
  if (options?.space) params.set('space', options.space);
  if (options?.profile) params.set('profile', options.profile);
  if (options?.site) params.set('site', options.site);
  if (prompt.trim()) params.set('ask', prompt.trim());
  const query = params.toString();
  return query ? `/mate?${query}` : '/mate';
}
