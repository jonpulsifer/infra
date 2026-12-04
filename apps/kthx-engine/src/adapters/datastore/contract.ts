import type { TargetAdapter } from '../../config/manifest.schema.ts';
import type {
  DeployPhase,
  DeployTarget,
  FailureReason,
} from '../deploy/contract.ts';

export type DatastoreEngine = 'postgres' | 'valkey';

export type DatastoreRef = string;

export interface DatastoreRequest {
  readonly name: string;
  readonly engine: DatastoreEngine;
  readonly storageGiB: number;
  readonly serverName?: string | null;
}

export type DatastoreConnection = string;

export interface DatastoreState {
  readonly ref: DatastoreRef;
  readonly phase: DeployPhase;
  readonly reason?: FailureReason;
  readonly detail?: string;
  readonly connection: DatastoreConnection | null;
}

export interface DatastoreAdapter {
  readonly adapter: TargetAdapter;

  readonly engines: readonly DatastoreEngine[];

  provision(
    target: DeployTarget,
    request: DatastoreRequest,
  ): Promise<DatastoreRef>;

  observe(
    target: DeployTarget,
    ref: DatastoreRef,
  ): Promise<DatastoreState | null>;

  destroy(target: DeployTarget, ref: DatastoreRef): Promise<void>;

  permit?(
    target: DeployTarget,
    ref: DatastoreRef,
    namespaces: readonly string[],
  ): Promise<boolean>;

  protect?(
    target: DeployTarget,
    ref: DatastoreRef,
    serverName?: string | null,
  ): Promise<boolean>;

  describe?(target: DeployTarget, ref: DatastoreRef): Promise<unknown>;
}
