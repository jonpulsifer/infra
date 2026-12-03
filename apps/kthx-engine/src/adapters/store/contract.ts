import type { StoreAdapter } from '../../config/manifest.schema.ts';
import type { SecretReference } from '../../domain/desired-state.ts';

export interface ConfigScope {
  app: string;
  component: string;
  target: string;
}

export type PinningStrategy =
  | 'NATIVE'
  | 'IMMUTABLE_ITEM_PER_VERSION'
  | 'CURRENT_ONLY';

export interface SecretVersion {
  reference: SecretReference;
  key: string;
  createdAt: Date;
}

export interface SecretStore {
  readonly adapter: StoreAdapter;
  readonly pinning: PinningStrategy;

  put(scope: ConfigScope, key: string, value: string): Promise<SecretReference>;

  describe(reference: SecretReference): Promise<SecretVersion | null>;

  open?(reference: SecretReference): Promise<string | null>;

  versions(scope: ConfigScope, key: string): Promise<SecretVersion[]>;

  destroy(reference: SecretReference): Promise<void>;
}

export type { SecretReference } from '../../domain/desired-state.ts';
