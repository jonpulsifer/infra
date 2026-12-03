export interface RepositoryRef {
  readonly installationId: string;
}

export interface AvailableRepository {
  readonly repositoryId: string;
  readonly fullName: string;
  readonly defaultBranch: string;
  readonly installationId: string;
}

export type RepositoryAuthorizationStatus =
  | { readonly state: 'unauthorized' }
  | {
      readonly state: 'authorized';
      readonly slug: string;
      readonly appId: string;
    };

export class RepositoryAuthorizationRequiredError extends Error {
  override readonly name = 'RepositoryAuthorizationRequiredError';
}

export interface RepositoryAuthorizationSetup {
  readonly action: string;
  readonly manifest: string;
}

export interface RepositoryAuthorization {
  status(): Promise<RepositoryAuthorizationStatus>;
  setup(userId: string): Promise<RepositoryAuthorizationSetup>;
  repositories(): Promise<readonly AvailableRepository[]>;
  installationFor(fullName: string): Promise<RepositoryRef>;
}

export interface RepositoryReader {
  repository(
    ref: RepositoryRef,
    fullName: string,
  ): Promise<{ readonly defaultBranch: string; readonly fullName: string }>;
  branchHead(
    ref: RepositoryRef,
    fullName: string,
    branch: string,
  ): Promise<string>;
  readFile(
    ref: RepositoryRef,
    fullName: string,
    commit: string,
    path: string,
  ): Promise<string | null>;
  treePaths(
    ref: RepositoryRef,
    fullName: string,
    commit: string,
  ): Promise<readonly string[]>;
  pullRequestState(
    ref: RepositoryRef,
    fullName: string,
    number: number,
  ): Promise<'open' | 'closed'>;
}

export interface RepositoryWriter {
  commitTree(
    ref: RepositoryRef,
    fullName: string,
    commit: string,
  ): Promise<string>;
  createBlob(
    ref: RepositoryRef,
    fullName: string,
    contents: string,
  ): Promise<string>;
  createTree(
    ref: RepositoryRef,
    fullName: string,
    baseTree: string,
    entries: readonly { readonly path: string; readonly blob: string }[],
  ): Promise<string>;
  createCommit(
    ref: RepositoryRef,
    fullName: string,
    input: {
      readonly message: string;
      readonly tree: string;
      readonly parent: string;
    },
  ): Promise<string>;
  setBranch(
    ref: RepositoryRef,
    fullName: string,
    branch: string,
    commit: string,
  ): Promise<void>;
  openPullRequest(
    ref: RepositoryRef,
    fullName: string,
    input: {
      readonly title: string;
      readonly body: string;
      readonly head: string;
      readonly base: string;
    },
  ): Promise<number>;
  findOpenPullRequest?(
    ref: RepositoryRef,
    fullName: string,
    branch: string,
  ): Promise<number | null>;
}

export async function pullRequestBranch(
  host: RepositoryWriter,
  ref: RepositoryRef,
  fullName: string,
  branches: { readonly branch: string; readonly legacyBranch: string },
): Promise<string> {
  const standing = await host.findOpenPullRequest?.(
    ref,
    fullName,
    branches.legacyBranch,
  );
  return standing === undefined || standing === null
    ? branches.branch
    : branches.legacyBranch;
}

export interface RepositoryHost extends RepositoryReader, RepositoryWriter {
  installationFor?(fullName: string): Promise<RepositoryRef>;
}

export function repositoryRefOf(row: {
  readonly installationId: string;
}): RepositoryRef {
  return { installationId: row.installationId };
}

export function cloneUrlFor(webBaseUrl: string, fullName: string): string {
  return `${webBaseUrl}/${fullName}.git`;
}
