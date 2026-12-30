import type { RegistryFlavour } from '../../domain/artifact-name.ts';
import type {
  Artifact,
  ArtifactType,
  ComponentKind,
  Platform,
} from '../../domain/desired-state.ts';
export interface RegistryAuth {
  readonly host: string;
  readonly username: string;
  readonly secret: string;
}

import type { FailureReason } from '../deploy/contract.ts';

export type BuildOrigin =
  | {
      type: 'repo';
      repository: string;
      commit: string;
      subpath: string;
      location: string;
    }
  | {
      type: 'archive';
      location: string;
      subpath: string;
    };

export interface BuildSource {
  bundleDigest: string;
  origin: BuildOrigin;
}

export interface BuildSpec {
  artifactType: ArtifactType;
  kind: ComponentKind;
  platform: Platform;
  destinations: readonly string[];
  tags: readonly string[];
  buildArgs: Readonly<Record<string, string>>;
  outputDirectory: string | null;
  vercelFramework: string | null;
  registryAuth: readonly RegistryAuth[];
  buildSecrets: readonly BuildSecretValue[];
}

export interface BuildSecretValue {
  readonly name: string;
  readonly value: string;
}

export const LOG_FIDELITIES = [
  'LIVE_TEXT',
  'LIVE_STATUS',
  'ON_COMPLETION',
] as const;

export type LogFidelity = (typeof LOG_FIDELITIES)[number];

export const BUILD_STATES = ['RUNNING', 'SUCCEEDED', 'FAILED'] as const;

export type BuildState = (typeof BUILD_STATES)[number];

export type BuildEvent =
  | { type: 'log'; at: Date; line: string; step?: string }
  | { type: 'step'; at: Date; step: string; state: BuildState }
  | { type: 'runner'; at: Date; url: string };

export type BuildLevel = 1 | 2 | 3;

export interface BuildProvenance {
  bundleDigest: string;
  claimedLevel: BuildLevel;
  statement: unknown;
}

export interface BuildLogs {
  backend: string;
  fidelity: LogFidelity;
}

export type BuildResult =
  | {
      status: 'SUCCEEDED';
      artifact: Artifact;
      logs: BuildLogs;
      provenance: BuildProvenance;
      baseDigest: string | null;
      buildkitProvenanceRef: string | null;
      sbomRef: string | null;
    }
  | {
      status: 'FAILED';
      artifact: null;
      logs: BuildLogs;
      provenance: null;
      baseDigest: null;
      buildkitProvenanceRef: null;
      sbomRef: null;
      reason: FailureReason;
      detail?: string;
      debug?: unknown;
    };

export interface BuildHandle {
  readonly dispatchId: string;
  readonly runUrl: string | null;
}

export interface BuildAdapter {
  readonly name: string;
  readonly logFidelity: LogFidelity;
  readonly buildLevel: BuildLevel;
  readonly provenanceBuilderId: string;
  readonly carriesHeldSecret: boolean;
  readonly selfAuthorizedRegistries: readonly RegistryFlavour[];

  build(
    source: BuildSource,
    spec: BuildSpec,
    dispatchId?: string,
  ): AsyncGenerator<BuildEvent, BuildResult, void>;

  cancel(handle: BuildHandle): Promise<void>;
}
