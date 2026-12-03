import type { ConfigScope, SecretVersion } from '../adapters/store/contract.ts';
import type { StoreAdapter, TargetAdapter } from '../config/manifest.schema.ts';
import { targetLabel } from './target.ts';

export const CONFIG_RETENTION = 10;

export const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function configScopeOf(names: {
  app: string;
  component: string;
  vessel: string;
  adapter: TargetAdapter;
}): ConfigScope {
  return {
    app: names.app,
    component: names.component,
    target: targetLabel(names),
  };
}

export function storeOfRecordFor(
  reachable: readonly StoreAdapter[],
  writable: (adapter: StoreAdapter) => boolean,
  preferred: StoreAdapter,
): StoreAdapter | null {
  if (reachable.includes(preferred) && writable(preferred)) return preferred;
  return reachable.find((adapter) => writable(adapter)) ?? null;
}

export function sharesStoreOfRecord(
  from: StoreAdapter | null,
  to: StoreAdapter | null,
): boolean {
  return from !== null && from === to;
}

export function keysThatWillNotFollow(input: {
  readonly configured: readonly string[];
  readonly alreadyAtDestination: readonly string[];
  readonly sharesStore: boolean;
}): string[] {
  if (input.sharesStore) return [];
  const present = new Set(input.alreadyAtDestination);
  return [...new Set(input.configured)]
    .filter((key) => !present.has(key))
    .sort();
}

export function reapable(
  versions: readonly SecretVersion[],
  retention: number = CONFIG_RETENTION,
): SecretVersion[] {
  return versions.slice(retention);
}
