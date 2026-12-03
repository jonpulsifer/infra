import { declarationPath } from '../../domain/detection/kthx-file.ts';
import type { DetectionProposal } from '../../domain/detection/ladder.ts';
import {
  pullRequestBranch,
  type RepositoryRef,
  type RepositoryWriter,
} from '../../domain/repository.ts';

export const WORKFLOW_PATH = '.github/workflows/kthx.yml';

function fileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export const CALLER_WORKFLOW_FILE = fileName(WORKFLOW_PATH);

export const RUN_NAME_PREFIX = 'kthx';

export const LEGACY_RUN_NAME_PREFIX = 'spindrift';

export function correlatedRunName(correlation: string): string {
  return `${RUN_NAME_PREFIX} ${correlation}`;
}

export function isCorrelatedRunName(
  name: string | null,
  correlation: string,
): boolean {
  return [RUN_NAME_PREFIX, LEGACY_RUN_NAME_PREFIX].some(
    (prefix) => name === `${prefix} ${correlation}`,
  );
}

export const CONFIG_BRANCH = 'kthx/configure';

export const LEGACY_CONFIG_BRANCH = 'spindrift/configure';

export interface ConfigurationScope {
  readonly scope: string;
  readonly proposal: DetectionProposal;
  readonly declaration?: string;
}

export interface ConfigurationFile {
  readonly path: string;
  readonly contents: string;
}

export interface ConfigurationTransaction {
  readonly branch: string;
  readonly legacyBranch: string;
  readonly title: string;
  readonly body: string;
  readonly commitMessage: string;
  readonly files: readonly ConfigurationFile[];
}

const PLAIN = /^[A-Za-z0-9][\w./-]*$/;

const TYPED =
  /^(?:true|false|null|~|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$/i;

function scalar(value: string): string {
  return PLAIN.test(value) && !TYPED.test(value)
    ? value
    : JSON.stringify(value);
}

export function serializeKthxFile(
  proposal: Pick<DetectionProposal, 'kind' | 'build' | 'watchPaths'>,
): string {
  const lines = [
    '# Managed by kthx, and yours to edit.',
    '#',
    '# This file is what kthx knows about this directory. Once it is on the',
    '# default branch it is authoritative: what is written here wins over what',
    '# detection would otherwise guess.',
    'version: 1',
    'component:',
    `  kind: ${proposal.kind}`,
    'build:',
    `  frontend: ${proposal.build.frontend}`,
  ];

  if (proposal.build.frontend === 'dockerfile') {
    lines.push(`  file: ${scalar(proposal.build.dockerfile)}`);
  } else {
    const { buildCommand, outputDirectory } = proposal.build;
    lines.push(
      `  command: ${buildCommand === null ? 'null' : scalar(buildCommand)}`,
      `  outputDirectory: ${outputDirectory === null ? 'null' : scalar(outputDirectory)}`,
    );
  }

  lines.push('watchPaths:');
  for (const path of proposal.watchPaths) {
    lines.push(`  - ${scalar(path)}`);
  }
  return `${lines.join('\n')}\n`;
}

export function buildWorkflowCaller(buildWorkflow: string): string {
  return `# Managed by kthx.
#
# kthx dispatches this workflow when it needs a build. The run happens here,
# on this repository’s own Actions minutes; everything it does lives in the
# reusable workflow below, which the platform versions.
name: kthx
run-name: ${RUN_NAME_PREFIX} \${{ inputs.correlation }}
on:
  workflow_dispatch:
    inputs:
      spec:
        description: The build request, as JSON. kthx fills this in.
        required: true
        type: string
      correlation:
        description: How kthx finds this run again. Not a build input.
        required: true
        type: string
permissions:
  contents: read
  packages: write
  id-token: write
jobs:
  build:
    uses: ${buildWorkflow}
    with:
      spec: \${{ inputs.spec }}
`;
}

function pullRequestBody(scopes: readonly ConfigurationScope[]): string {
  const rows = scopes
    .map(
      ({ scope, proposal }) =>
        `| \`${scope}\` | ${proposal.kind} | ${proposal.build.frontend} | ${proposal.source} |`,
    )
    .join('\n');

  return `kthx wrote this. Merging it into the default branch is what connects this repository — nothing here takes effect until then, and an unmerged or closed pull request changes nothing.

| scope | kind | build | proposed by |
| --- | --- | --- | --- |
${rows}

Each scope's kthx file is yours to edit, here or later. Once it is on the default branch it wins over detection.

\`${WORKFLOW_PATH}\` runs builds for this repository on its own Actions minutes. It calls a reusable workflow the platform versions.
`;
}

export function configurationTransaction(input: {
  readonly scopes: readonly ConfigurationScope[];
  readonly buildWorkflow: string;
}): ConfigurationTransaction {
  if (input.scopes.length === 0) {
    throw new RangeError(
      'a configuration pull request needs at least one scope',
    );
  }

  const files: ConfigurationFile[] = input.scopes.map(
    ({ scope, proposal, declaration }) => ({
      path: declaration ?? declarationPath(scope),
      contents: serializeKthxFile(proposal),
    }),
  );
  files.push({
    path: WORKFLOW_PATH,
    contents: buildWorkflowCaller(input.buildWorkflow),
  });

  const scopeCount =
    input.scopes.length === 1 ? '1 scope' : `${input.scopes.length} scopes`;
  return {
    branch: CONFIG_BRANCH,
    legacyBranch: LEGACY_CONFIG_BRANCH,
    title: `Connect this repository to kthx (${scopeCount})`,
    body: pullRequestBody(input.scopes),
    commitMessage: 'Add kthx configuration',
    files,
  };
}

export type ConfigurationHost = RepositoryWriter & {
  branchHead(
    ref: RepositoryRef,
    fullName: string,
    branch: string,
  ): Promise<string>;
};

export interface OpenedConfigurationPullRequest {
  readonly number: number;
  readonly branch: string;
  readonly commit: string;
}

export async function openConfigurationPullRequest(
  host: ConfigurationHost,
  ref: RepositoryRef,
  input: {
    readonly fullName: string;
    readonly defaultBranch: string;
    readonly transaction: ConfigurationTransaction;
  },
): Promise<OpenedConfigurationPullRequest> {
  const { fullName, defaultBranch, transaction } = input;

  const base = await host.branchHead(ref, fullName, defaultBranch);
  const baseTree = await host.commitTree(ref, fullName, base);

  const entries = await Promise.all(
    transaction.files.map(async (file) => ({
      path: file.path,
      blob: await host.createBlob(ref, fullName, file.contents),
    })),
  );

  const tree = await host.createTree(ref, fullName, baseTree, entries);
  const commit = await host.createCommit(ref, fullName, {
    message: transaction.commitMessage,
    tree,
    parent: base,
  });
  const branch = await pullRequestBranch(host, ref, fullName, transaction);
  await host.setBranch(ref, fullName, branch, commit);

  const number = await host.openPullRequest(ref, fullName, {
    title: transaction.title,
    body: transaction.body,
    head: branch,
    base: defaultBranch,
  });

  return { number, branch, commit };
}
