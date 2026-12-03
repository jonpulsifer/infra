import type { ComponentKind } from '../desired-state.ts';
import {
  type DockerfileBuildContext,
  dockerfileBuildContext,
} from './dockerfile-context.ts';
import { parseKthxFile, readDeclaration } from './kthx-file.ts';
import type { DetectionSource } from './scope.ts';
import { resolveDetectionScope } from './scope.ts';
import { exists, type SourceTree } from './tree.ts';
import { deriveWatchPaths } from './watch-paths.ts';

export type { DetectionSource } from './scope.ts';
export type { SourceTree } from './tree.ts';

export type InferredComponentKind = Exclude<ComponentKind, 'job'>;

export type KindOption =
  | {
      readonly kind: ComponentKind;
      readonly available: true;
      readonly reason?: string;
    }
  | {
      readonly kind: ComponentKind;
      readonly available: false;
      readonly reason: string;
    };

export type ZeroConfigPlan =
  | {
      readonly outcome: 'detected';
      readonly kind: InferredComponentKind;
      readonly kinds: readonly KindOption[];
      readonly reason: string;
      readonly buildCommand: string | null;
      readonly outputDirectory: string | null;
    }
  | {
      readonly outcome: 'unsupported';
      readonly detail: string;
    };

export interface ZeroConfigPlanner {
  plan(tree: SourceTree, scope: string): Promise<ZeroConfigPlan>;
}

export interface DetectionProposal {
  readonly source: 'detection' | 'kthx-file' | 'operator';
  readonly kind: ComponentKind;
  readonly kinds: readonly KindOption[];
  readonly reason: string;
  readonly build:
    | { readonly frontend: 'dockerfile'; readonly dockerfile: string }
    | {
        readonly frontend: 'railpack';
        readonly buildCommand: string | null;
        readonly outputDirectory: string | null;
      };
  readonly watchPaths: readonly string[];
}

export type DetectionResult =
  | {
      readonly outcome: 'detected';
      readonly scope: string;
      readonly proposal: DetectionProposal;
      readonly declaration?: string;
    }
  | {
      readonly outcome: 'unknown';
      readonly scope: string;
      readonly reason: 'unsupported';
      readonly detail: string;
      readonly watchPaths: readonly string[];
    };

export interface DetectScopeInput {
  readonly tree: SourceTree;
  readonly source: DetectionSource;
  readonly planner: ZeroConfigPlanner;
}

function joinPath(scope: string, file: string): string {
  return scope === '.' ? file : `${scope}/${file}`;
}

function dockerfileSentence(
  scope: string,
  context: DockerfileBuildContext,
): string {
  if (context.context === 'scope') {
    return `built from the Dockerfile in this directory, which copies ${context.copies} from beside itself, so this directory is the build context`;
  }
  return scope === '.'
    ? 'built from the Dockerfile in this directory'
    : 'built from the Dockerfile in this directory, with the repository root as the build context';
}

export async function detectScope(
  input: DetectScopeInput,
): Promise<DetectionResult> {
  const { tree, source, planner } = input;
  const { scope, prefix } = await resolveDetectionScope(tree, source);

  if (source.kind === 'repo') {
    const declaration = await readDeclaration(prefix, (path) =>
      tree.readText(path),
    );
    if (declaration !== null) {
      return {
        outcome: 'detected',
        scope,
        proposal: parseKthxFile(declaration.document, declaration.path),
        declaration: declaration.path,
      };
    }
  }

  const watchPaths =
    source.kind === 'repo' ? await deriveWatchPaths(tree, scope) : [];
  const plan = await planner.plan(tree, prefix);

  if (plan.outcome === 'unsupported') {
    return {
      outcome: 'unknown',
      scope,
      reason: 'unsupported',
      detail: plan.detail,
      watchPaths,
    };
  }

  const dockerfile = await exists(tree, joinPath(prefix, 'Dockerfile'));
  const context: DockerfileBuildContext =
    dockerfile && source.kind === 'repo'
      ? await dockerfileBuildContext(tree, prefix)
      : { context: 'root' };
  return {
    outcome: 'detected',
    scope,
    proposal: {
      source: 'detection',
      kind: plan.kind,
      kinds: plan.kinds,
      reason: dockerfile
        ? `${plan.reason}; ${dockerfileSentence(scope, context)}`
        : plan.reason,
      build: dockerfile
        ? { frontend: 'dockerfile', dockerfile: 'Dockerfile' }
        : {
            frontend: 'railpack',
            buildCommand: plan.buildCommand,
            outputDirectory: plan.outputDirectory,
          },
      watchPaths,
    },
  };
}
