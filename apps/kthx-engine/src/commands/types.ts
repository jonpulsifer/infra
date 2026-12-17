import type { BuildAdapter } from '../adapters/build/contract.ts';
import type { GcpDiscovery } from '../adapters/cloud-discovery.ts';
import type { CloudflareAccounts } from '../adapters/cloudflare.ts';
import type { DatastoreAdapter } from '../adapters/datastore/contract.ts';
import type { DeployAdapter } from '../adapters/deploy/contract.ts';
import type { NodeUsage } from '../adapters/deploy/kubernetes/usage.ts';
import type { DnsPublisher } from '../adapters/dns/contract.ts';
import type { KthxClient } from '../adapters/kthx.ts';
import type { SecretStore } from '../adapters/store/contract.ts';
import type {
  InstallationManifest,
  StoreAdapter,
  TargetAdapter,
} from '../config/manifest.schema.ts';
import type { Database } from '../db/client.ts';
import type {
  RepositoryAuthorization,
  RepositoryHost,
} from '../domain/repository.ts';
import type { RepositorySourceStager } from '../domain/source-bundle.ts';
import type { FunctionDeployers } from '../functions/contract.ts';
import type { FunctionEnvSealer } from '../functions/env.ts';
import type { RegistryTransport } from '../storage/registry.ts';
import type { RegistryCredentialStore } from '../storage/registry-credentials.ts';
import type { SupplyChain } from '../supply-chain/sign.ts';

export type PrincipalRole = 'admin' | 'member' | 'deployer' | 'viewer' | 'none';

export interface Principal {
  readonly id: string;
  readonly displayName: string;
  readonly kind?: PrincipalKind;
  readonly role?: PrincipalRole;
  readonly installationOwner?: boolean;
  readonly personId?: string;
  readonly personLogin?: string;
  readonly allowedApps?: readonly string[];
  readonly allowedCommands?: readonly string[];
  readonly discovery?: boolean;
}

export type PrincipalKind = 'human' | 'agent';

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

export interface AdapterRegistry {
  deploy(adapter: TargetAdapter): DeployAdapter | null;
  build(route: string): BuildAdapter | null;
  store(adapter: StoreAdapter): SecretStore | null;
  clusterUsage?(
    apiServer: string,
    now: Date,
  ): Promise<readonly NodeUsage[] | null>;
  datastore?(adapter: TargetAdapter): DatastoreAdapter | null;
  repository(): RepositoryHost | null;
  source?(): RepositorySourceStager | null;
  registryTransport?(): RegistryTransport | null;
  registryCredentials?(): RegistryCredentialStore | null;
  repositoryAuthorization?(): RepositoryAuthorization | null;
  discovery?(): GcpDiscovery | null;
  cloudflare?(): CloudflareAccounts | null;
  functions?(): FunctionDeployers | null;
  functionEnv?(): FunctionEnvSealer | null;
  dns?(): DnsPublisher | null;
  kthx?(): KthxClient | null;
  supplyChain(): SupplyChain;
}

export interface CommandContext {
  readonly principal: Principal;
  readonly clock: Clock;
  readonly db: Database;
  readonly adapters: AdapterRegistry;
  readonly manifest: InstallationManifest;
}

export type CommandFailureCode =
  | 'UNKNOWN_COMMAND'
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'NOT_DEPLOYABLE'
  | 'NOT_BUILDABLE'
  | 'NOT_RUNNABLE'
  | 'NOT_RESTARTABLE'
  | 'NOT_REMOVABLE'
  | 'STALE_EDIT'
  | 'FORBIDDEN';

export interface CommandFailure {
  readonly code: CommandFailureCode;
  readonly message: string;
  readonly issues?: readonly CommandIssue[];
}

export interface CommandIssue {
  readonly path: string;
  readonly message: string;
}

export type CommandResult<Output> =
  | { readonly ok: true; readonly value: Output }
  | { readonly ok: false; readonly failure: CommandFailure };

export function ok<Output>(value: Output): CommandResult<Output> {
  return { ok: true, value };
}

export function failed<Output>(
  code: CommandFailureCode,
  message: string,
  issues?: readonly CommandIssue[],
): CommandResult<Output> {
  return {
    ok: false,
    failure: issues ? { code, message, issues } : { code, message },
  };
}

export type Command<Input, Output> = (
  input: Input,
  context: CommandContext,
) => Promise<CommandResult<Output>>;
