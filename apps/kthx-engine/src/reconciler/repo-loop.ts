import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Clock } from '../commands/types.ts';
import type { Database } from '../db/client.ts';
import { apps, type Repository, repositories } from '../db/schema.ts';
import {
  type Declaration,
  parseKthxFile,
  readDeclaration,
} from '../domain/detection/kthx-file.ts';
import type { DetectionProposal } from '../domain/detection/ladder.ts';
import {
  type RepositoryReader,
  type RepositoryRef,
  repositoryRefOf,
} from '../domain/repository.ts';
import { GitHubAccessError } from '../integrations/github/http.ts';
import type { WebhookDelivery } from '../integrations/github/webhook.ts';
import {
  logInfo,
  logWarn,
  reconcilerLoopDuration,
} from '../telemetry/index.ts';

export interface RepoLoopContext {
  readonly db: Database;
  readonly clock: Clock;
  readonly host: RepositoryReader;
  readonly sleep?: (ms: number) => Promise<void>;
}

export const PUSH_LAG_RETRY_MS = 1500;

export type ScopeOutcome =
  | {
      readonly scope: string;
      readonly appId: string;
      readonly outcome: 'adopted';
      readonly proposal: DetectionProposal;
      readonly changed: boolean;
    }
  | {
      readonly scope: string;
      readonly appId: string;
      readonly outcome: 'absent';
    }
  | {
      readonly scope: string;
      readonly appId: string;
      readonly outcome: 'invalid';
      readonly detail: string;
    };

export type RepositoryReconciliation =
  | {
      readonly repositoryId: string;
      readonly fullName: string;
      readonly outcome: 'unchanged';
      readonly commit: string;
    }
  | {
      readonly repositoryId: string;
      readonly fullName: string;
      readonly outcome: 'behind';
      readonly commit: string;
      readonly adopted: string | null;
    }
  | {
      readonly repositoryId: string;
      readonly fullName: string;
      readonly outcome: 'adopted';
      readonly commit: string;
      readonly scopes: readonly ScopeOutcome[];
      readonly thawed?: true;
    }
  | {
      readonly repositoryId: string;
      readonly fullName: string;
      readonly outcome: 'rejected';
      readonly commit: string;
      readonly scopes: readonly ScopeOutcome[];
    }
  | {
      readonly repositoryId: string;
      readonly fullName: string;
      readonly outcome: 'frozen';
      readonly detail: string;
    }
  | {
      readonly repositoryId: string;
      readonly fullName: string;
      readonly outcome: 'unavailable';
      readonly detail: string;
    };

async function freeze(
  context: RepoLoopContext,
  repository: Pick<Repository, 'id' | 'fullName'>,
  detail: string,
): Promise<RepositoryReconciliation> {
  const now = context.clock.now();
  await context.db
    .update(repositories)
    .set({
      access: 'frozen',
      frozenReason: detail,
      frozenAt: now,
      updatedAt: now,
    })
    .where(eq(repositories.id, repository.id));

  return {
    repositoryId: repository.id,
    fullName: repository.fullName,
    outcome: 'frozen',
    detail,
  };
}

async function thaw(
  context: RepoLoopContext,
  repositoryId: string,
): Promise<void> {
  const now = context.clock.now();
  await context.db
    .update(repositories)
    .set({
      access: 'active',
      frozenReason: null,
      frozenAt: null,
      updatedAt: now,
    })
    .where(eq(repositories.id, repositoryId));
}

export interface ReconcileOptions {
  readonly adopt?: boolean;
}

export async function reconcileRepository(
  context: RepoLoopContext,
  stored: Repository,
  options: ReconcileOptions = {},
): Promise<RepositoryReconciliation> {
  const adopt = options.adopt ?? true;
  const ref = repositoryRefOf(stored);
  const now = context.clock.now();

  let fullName: string;
  let defaultBranch: string;
  let head: string;
  let configPullRequestClosed = false;
  try {
    const facts = await context.host.repository(ref, stored.fullName);
    ({ fullName, defaultBranch } = facts);
    head = await context.host.branchHead(ref, fullName, defaultBranch);
    if (stored.configPullRequest !== null) {
      const state = await context.host.pullRequestState(
        ref,
        fullName,
        stored.configPullRequest,
      );
      configPullRequestClosed = state === 'closed';
    }
  } catch (cause) {
    if (cause instanceof GitHubAccessError && cause.code === 'ACCESS_LOST') {
      return freeze(context, stored, 'kthx can no longer read this repository');
    }
    return {
      repositoryId: stored.id,
      fullName: stored.fullName,
      outcome: 'unavailable',
      detail: cause instanceof Error ? cause.message : String(cause),
    };
  }

  let repository = stored;
  if (fullName !== stored.fullName) {
    try {
      repository = await followRename(context, stored, fullName);
    } catch (cause) {
      logWarn('repository renamed; not followed', {
        'kthx.engine.repository': stored.fullName,
        'kthx.engine.repository.renamed': fullName,
        'kthx.engine.error':
          cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  const thawed = repository.access === 'frozen';
  if (thawed) await thaw(context, repository.id);

  if (head === repository.authoritativeCommit) {
    await context.db
      .update(repositories)
      .set({
        defaultBranch,
        reconciledAt: now,
        updatedAt: now,
        ...(configPullRequestClosed ? { configPullRequest: null } : {}),
      })
      .where(eq(repositories.id, repository.id));
    return {
      repositoryId: repository.id,
      fullName: repository.fullName,
      outcome: 'unchanged',
      commit: head,
    };
  }

  if (!adopt) {
    await context.db
      .update(repositories)
      .set({
        defaultBranch,
        reconciledAt: now,
        updatedAt: now,
        ...(configPullRequestClosed ? { configPullRequest: null } : {}),
      })
      .where(eq(repositories.id, repository.id));
    return {
      repositoryId: repository.id,
      fullName: repository.fullName,
      outcome: 'behind',
      commit: head,
      adopted: repository.authoritativeCommit,
    };
  }

  const scoped = await context.db
    .select({
      id: apps.id,
      subpath: apps.sourceRepoSubpath,
    })
    .from(apps)
    .where(eq(apps.repositoryId, repository.id));

  const previous = repository.authoritativeCommit;
  const outcomes: ScopeOutcome[] = [];
  for (const app of scoped) {
    const scope = app.subpath ?? '.';
    let declaration: Declaration | null;
    try {
      declaration = await readDeclaration(scope, (path) =>
        context.host.readFile(ref, repository.fullName, head, path),
      );
    } catch (cause) {
      if (cause instanceof GitHubAccessError && cause.code === 'ACCESS_LOST') {
        return freeze(
          context,
          repository,
          'kthx can no longer read this repository',
        );
      }
      return {
        repositoryId: repository.id,
        fullName: repository.fullName,
        outcome: 'unavailable',
        detail: cause instanceof Error ? cause.message : String(cause),
      };
    }

    if (declaration === null) {
      outcomes.push({ scope, appId: app.id, outcome: 'absent' });
      continue;
    }

    let proposal: DetectionProposal;
    try {
      proposal = parseKthxFile(declaration.document, declaration.path);
    } catch (cause) {
      outcomes.push({
        scope,
        appId: app.id,
        outcome: 'invalid',
        detail: cause instanceof Error ? cause.message : String(cause),
      });
      continue;
    }

    let changed = true;
    if (previous !== null) {
      const before = await readScopeFile(
        context,
        ref,
        repository,
        previous,
        scope,
      );
      changed = before !== declaration.document;
    }

    outcomes.push({
      scope,
      appId: app.id,
      outcome: 'adopted',
      proposal,
      changed,
    });
  }

  if (outcomes.some((outcome) => outcome.outcome === 'invalid')) {
    await context.db
      .update(repositories)
      .set({
        defaultBranch,
        reconciledAt: now,
        updatedAt: now,
        ...(configPullRequestClosed ? { configPullRequest: null } : {}),
      })
      .where(eq(repositories.id, repository.id));
    return {
      repositoryId: repository.id,
      fullName: repository.fullName,
      outcome: 'rejected',
      commit: head,
      scopes: outcomes,
    };
  }

  const adopted = outcomes.some((outcome) => outcome.outcome === 'adopted');
  const [claimed] = await context.db
    .update(repositories)
    .set({
      defaultBranch,
      authoritativeCommit: head,
      reconciledAt: now,
      updatedAt: now,
      ...(adopted || configPullRequestClosed
        ? { configPullRequest: null }
        : {}),
    })
    .where(
      and(
        eq(repositories.id, repository.id),
        previous === null
          ? isNull(repositories.authoritativeCommit)
          : eq(repositories.authoritativeCommit, previous),
      ),
    )
    .returning({ id: repositories.id });

  if (claimed === undefined) {
    return {
      repositoryId: repository.id,
      fullName: repository.fullName,
      outcome: 'unchanged',
      commit: head,
    };
  }

  return {
    repositoryId: repository.id,
    fullName: repository.fullName,
    outcome: 'adopted',
    commit: head,
    scopes: outcomes,
    ...(thawed ? { thawed: true as const } : {}),
  };
}

async function followRename(
  context: RepoLoopContext,
  stored: Repository,
  fullName: string,
): Promise<Repository> {
  const now = context.clock.now();
  await context.db
    .update(repositories)
    .set({ fullName, updatedAt: now })
    .where(eq(repositories.id, stored.id));
  await context.db
    .update(apps)
    .set({
      sourceRepoUrl: sql`replace(${apps.sourceRepoUrl}, ${`/${stored.fullName}`}, ${`/${fullName}`})`,
      updatedAt: now,
    })
    .where(eq(apps.repositoryId, stored.id));
  logInfo('repository renamed; following it', {
    'kthx.engine.repository': fullName,
    'kthx.engine.repository.previous': stored.fullName,
  });
  return { ...stored, fullName };
}

async function readScopeFile(
  context: RepoLoopContext,
  ref: RepositoryRef,
  repository: Repository,
  commit: string,
  scope: string,
): Promise<string | null> {
  try {
    const declaration = await readDeclaration(scope, (path) =>
      context.host.readFile(ref, repository.fullName, commit, path),
    );
    return declaration?.document ?? null;
  } catch {
    return null;
  }
}

export async function reconcileAllRepositories(
  context: RepoLoopContext,
): Promise<readonly RepositoryReconciliation[]> {
  const connected = await context.db.select().from(repositories);

  const passes: RepositoryReconciliation[] = [];
  for (const repository of connected) {
    passes.push(await reconcileRepository(context, repository));
  }
  return passes;
}

export async function applyWebhookDelivery(
  context: RepoLoopContext,
  delivery: WebhookDelivery,
): Promise<readonly RepositoryReconciliation[]> {
  if (delivery.kind === 'ignored') return [];
  if (delivery.kind === 'pull') {
    await context.db.execute(sql`INSERT INTO github_pull_states (repository_id, number, state, updated_at)
      SELECT id, ${delivery.number}, ${delivery.state}, ${delivery.updatedAt}::timestamptz FROM repositories
      WHERE full_name = ${delivery.repository} AND installation_id = ${delivery.installationId} AND access = 'active'
      ON CONFLICT (repository_id, number) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at
      WHERE github_pull_states.updated_at < excluded.updated_at`);
    return [];
  }

  if (delivery.kind === 'push') {
    if (delivery.ref !== `refs/heads/${delivery.defaultBranch}`) return [];
    const [repository] = await context.db
      .select()
      .from(repositories)
      .where(eq(repositories.fullName, delivery.repository));
    if (repository === undefined) return [];
    const first = await reconcileRepository(context, repository);
    if (!lagging(first, delivery.head)) return [first];

    await (context.sleep ?? sleep)(PUSH_LAG_RETRY_MS);
    const [fresh] = await context.db
      .select()
      .from(repositories)
      .where(eq(repositories.id, repository.id));
    if (fresh === undefined) return [first];
    return [first, await reconcileRepository(context, fresh)];
  }

  const affected = await repositoriesOf(
    context,
    delivery.installationId,
    delivery.repositories,
  );

  if (delivery.kind === 'accessLost') {
    const frozen: RepositoryReconciliation[] = [];
    for (const repository of affected) {
      frozen.push(await freeze(context, repository, delivery.detail));
    }
    return frozen;
  }

  const passes: RepositoryReconciliation[] = [];
  for (const repository of affected) {
    passes.push(await reconcileRepository(context, repository));
  }
  return passes;
}

function lagging(pass: RepositoryReconciliation, head: string): boolean {
  return (
    (pass.outcome === 'unchanged' ||
      pass.outcome === 'adopted' ||
      pass.outcome === 'behind') &&
    pass.commit !== head
  );
}

async function repositoriesOf(
  context: RepoLoopContext,
  installationId: string,
  names: readonly string[],
): Promise<Repository[]> {
  const all = await context.db
    .select()
    .from(repositories)
    .where(eq(repositories.installationId, installationId));
  if (names.length === 0) return all;

  const named = new Set(names);
  return all.filter((repository) => named.has(repository.fullName));
}

export interface RepoLoopOptions {
  readonly intervalMs: number;
  readonly signal?: AbortSignal;
  readonly onPass?: (
    passes: readonly RepositoryReconciliation[],
  ) => void | Promise<void>;
}

export async function runRepoLoop(
  context: RepoLoopContext,
  options: RepoLoopOptions,
): Promise<void> {
  while (!options.signal?.aborted) {
    const startedAt = Date.now();
    const passes = await reconcileAllRepositories(context);
    reconcilerLoopDuration.record((Date.now() - startedAt) / 1000, {
      loop: 'repository',
    });
    await options.onPass?.(passes);
    if (options.signal?.aborted) return;
    await sleep(options.intervalMs, options.signal);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
