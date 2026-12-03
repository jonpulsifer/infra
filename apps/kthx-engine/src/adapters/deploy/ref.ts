import type { DeployRef } from './contract.ts';

export function scopedRef(
  scope: string,
  collection: string,
  id: string,
): DeployRef {
  return `${scope}/${collection}/${id}`;
}

export function parseScopedRef(
  scope: string,
  collection: string,
  ref: DeployRef,
): string | null {
  const prefix = `${scope}/${collection}/`;
  if (!ref.startsWith(prefix)) return null;
  const id = ref.slice(prefix.length);
  return id.length === 0 || id.includes('/') ? null : id;
}
