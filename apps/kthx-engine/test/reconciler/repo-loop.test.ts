import { describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import {
  apps,
  builds,
  components,
  deploys,
  githubPullStates,
  repositories,
  targets,
} from '../../src/db/schema.ts';
import type { DetectionProposal } from '../../src/domain/detection/ladder.ts';
import { GitHubApp } from '../../src/integrations/github/app.ts';
import {
  configurationTransaction,
  openConfigurationPullRequest,
} from '../../src/integrations/github/config-pr.ts';
import {
  applyWebhookDelivery,
  PUSH_LAG_RETRY_MS,
  type RepoLoopContext,
  reconcileAllRepositories,
  reconcileRepository,
} from '../../src/reconciler/repo-loop.ts';
import { withIsolatedDatabase } from '../harness/db.ts';
import { FakeGitHub } from '../harness/fakes/github-api.ts';
import { insertVessel, targetValues } from '../harness/installation.ts';
import { aDesiredDocument } from '../harness/release.ts';

const database = withIsolatedDatabase();

const BUILD_WORKFLOW =
  'example/platform/.github/workflows/kthx-engine-build.yml@4bf1f21a7c1e2d3b5a6f708192a3b4c5d6e7f809';

const NOW = new Date('2026-07-28T12:00:00.000Z');
const clock = { now: () => NOW };

const proposal: DetectionProposal = {
  source: 'detection',
  kind: 'service',
  reason: 'a fixture',
  kinds: [{ kind: 'service', available: true }],
  build: {
    frontend: 'railpack',
    buildCommand: 'bun run build',
    outputDirectory: null,
  },
  watchPaths: ['services/api'],
};

const DECLARATION_YAML = [
  'version: 1',
  'component:',
  '  kind: service',
  'build:',
  '  frontend: railpack',
  '  command: bun run build',
  '  outputDirectory: null',
  'watchPaths:',
  '  - services/api',
  '',
].join('\n');

function host(fake: FakeGitHub): GitHubApp {
  return new GitHubApp({
    baseUrl: fake.baseUrl,
    authorization: () => 'Bearer test-installation-token',
    appAuthorization: () => 'Bearer test-app-jwt',
    fetch: fake.fetch,
  });
}

async function context(fake: FakeGitHub): Promise<RepoLoopContext> {
  return { db: database().db, clock, host: host(fake) };
}

async function connect(
  fake: FakeGitHub,
  subpath: string | null = 'services/api',
) {
  const db = database().db;
  const [repository] = await db
    .insert(repositories)
    .values({
      fullName: fake.fullName,
      installationId: fake.installationId,
      defaultBranch: fake.defaultBranch,
    })
    .returning();
  const [app] = await db
    .insert(apps)
    .values({
      name: 'invoices',
      sourceKind: 'repo',
      sourceRepoUrl: `https://git.invalid/${fake.fullName}`,
      sourceRepoSubpath: subpath,
      repositoryId: repository!.id,
    })
    .returning();
  return { repository: repository!, app: app! };
}

async function liveDeploy(appId: string) {
  const db = database().db;
  const [component] = await db
    .insert(components)
    .values({ appId, name: 'api', kind: 'service', expose: true })
    .returning();
  const vessel = await insertVessel(db, 'kubernetes', { name: 'cluster' });
  const [target] = await db
    .insert(targets)
    .values(targetValues({ vesselId: vessel.id, rank: 1 }))
    .returning();
  const [build] = await db
    .insert(builds)
    .values({
      componentId: component!.id,
      commit: '1111111111111111111111111111111111111111',
      targetShape: 'image',
      artifactType: 'image',
      artifactDigest: `sha256:${'a'.repeat(64)}`,
      status: 'SUCCEEDED',
    })
    .returning();
  const [deploy] = await db
    .insert(deploys)
    .values({
      componentId: component!.id,
      desired: aDesiredDocument(),
      targetId: target!.id,
      buildId: build!.id,
      phase: 'LIVE',
      url: 'https://invoices.apps.example.test',
    })
    .returning();
  return { component: component!, deploy: deploy! };
}

async function reload(repositoryId: string) {
  const [row] = await database()
    .db.select()
    .from(repositories)
    .where(eq(repositories.id, repositoryId));
  return row!;
}

describe('adopting the default branch', () => {
  test('adopts a scope’s legacy spindrift.yaml and records the commit', async () => {
    const fake = new FakeGitHub();
    const commit = fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
    });
    const { repository, app } = await connect(fake);

    const pass = await reconcileRepository(await context(fake), repository);

    expect(pass).toMatchObject({ outcome: 'adopted', commit });
    expect(pass.outcome === 'adopted' && pass.scopes).toEqual([
      {
        scope: 'services/api',
        appId: app.id,
        outcome: 'adopted',
        proposal: {
          ...proposal,
          source: 'kthx-file',
          reason: 'services/api/spindrift.yaml asserts this scope is a service',
          kinds: [
            {
              kind: 'service',
              available: true,
              reason: 'asserted by spindrift.yaml',
            },
          ],
        },
        changed: true,
      },
    ]);
    expect((await reload(repository.id)).authoritativeCommit).toBe(commit);
  });

  test('a scope with no kthx file is absent, not an error', async () => {
    const fake = new FakeGitHub();
    const commit = fake.commitFiles('main', { 'README.md': 'nothing here' });
    const { repository } = await connect(fake);

    const pass = await reconcileRepository(await context(fake), repository);

    expect(pass.outcome).toBe('adopted');
    expect(pass.outcome === 'adopted' && pass.scopes[0]?.outcome).toBe(
      'absent',
    );
    expect((await reload(repository.id)).authoritativeCommit).toBe(commit);
  });

  test('a second pass over an unchanged branch adopts nothing again', async () => {
    const fake = new FakeGitHub();
    fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
    });
    const { repository } = await connect(fake);
    const loop = await context(fake);

    await reconcileRepository(loop, repository);
    const second = await reconcileRepository(loop, await reload(repository.id));

    expect(second.outcome).toBe('unchanged');
  });

  test('reports whether a scope actually changed between adopted commits', async () => {
    const fake = new FakeGitHub();
    fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
      'README.md': 'first',
    });
    const { repository } = await connect(fake);
    const loop = await context(fake);
    await reconcileRepository(loop, repository);

    fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
      'README.md': 'second',
    });
    const pass = await reconcileRepository(loop, await reload(repository.id));

    expect(pass.outcome).toBe('adopted');
    expect(pass.outcome === 'adopted' && pass.scopes[0]).toMatchObject({
      outcome: 'adopted',
      changed: false,
    });
  });

  test('adopts a scope’s kthx.yaml', async () => {
    const fake = new FakeGitHub();
    fake.commitFiles('main', { 'services/api/kthx.yaml': DECLARATION_YAML });
    const { repository } = await connect(fake);

    const pass = await reconcileRepository(await context(fake), repository);

    expect(pass.outcome === 'adopted' && pass.scopes[0]).toMatchObject({
      outcome: 'adopted',
      proposal: {
        source: 'kthx-file',
        reason: 'services/api/kthx.yaml asserts this scope is a service',
      },
    });
  });

  test('renaming spindrift.yaml to kthx.yaml alone changes nothing', async () => {
    const fake = new FakeGitHub();
    fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
    });
    const { repository } = await connect(fake);
    const loop = await context(fake);
    await reconcileRepository(loop, repository);

    fake.commitFiles('main', { 'services/api/kthx.yaml': DECLARATION_YAML });
    const pass = await reconcileRepository(loop, await reload(repository.id));

    expect(pass.outcome).toBe('adopted');
    expect(pass.outcome === 'adopted' && pass.scopes[0]).toMatchObject({
      outcome: 'adopted',
      changed: false,
    });
  });

  test('a kthx.yaml added beside spindrift.yaml is what the scope now says', async () => {
    const fake = new FakeGitHub();
    fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
    });
    const { repository } = await connect(fake);
    const loop = await context(fake);
    await reconcileRepository(loop, repository);

    fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
      'services/api/kthx.yaml': DECLARATION_YAML.replace(
        'bun run build',
        'bun run release',
      ),
    });
    const pass = await reconcileRepository(loop, await reload(repository.id));

    expect(pass.outcome === 'adopted' && pass.scopes[0]).toMatchObject({
      outcome: 'adopted',
      changed: true,
      proposal: {
        build: { frontend: 'railpack', buildCommand: 'bun run release' },
      },
    });
  });

  test('a commit carrying an unparseable file is rejected whole', async () => {
    const fake = new FakeGitHub();
    fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
    });
    const { repository } = await connect(fake);
    const loop = await context(fake);
    await reconcileRepository(loop, repository);
    const adopted = (await reload(repository.id)).authoritativeCommit;

    fake.commitFiles('main', {
      'services/api/spindrift.yaml': 'version: 1\ncomponent:\n  kind: banana\n',
    });
    const pass = await reconcileRepository(loop, await reload(repository.id));

    expect(pass.outcome).toBe('rejected');
    expect(pass.outcome === 'rejected' && pass.scopes[0]).toMatchObject({
      outcome: 'invalid',
    });
    expect((await reload(repository.id)).authoritativeCommit).toBe(adopted);
  });
});

function scopeFileReads(fake: FakeGitHub) {
  return fake.requests.filter((request) => request.path.includes('/contents/'));
}

async function alreadyAdopted(fake: FakeGitHub, commit: string) {
  const { repository } = await connect(fake);
  await database()
    .db.update(repositories)
    .set({
      authoritativeCommit: commit,
      defaultBranch: 'master',
      reconciledAt: null,
    })
    .where(eq(repositories.id, repository.id));
  return repository;
}

describe('a pass that is not going to dispatch', () => {
  test('refreshes the row and leaves the transition for a pass that will', async () => {
    const fake = new FakeGitHub();
    const adopted = fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
    });
    const repository = await alreadyAdopted(fake, adopted);
    const loop = await context(fake);

    const pushed = fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
      'README.md': 'pushed',
    });
    const read = await reconcileRepository(loop, await reload(repository.id), {
      adopt: false,
    });

    expect(read).toMatchObject({ outcome: 'behind', commit: pushed, adopted });
    const row = await reload(repository.id);
    expect(row.authoritativeCommit).toBe(adopted);
    expect(row.defaultBranch).toBe('main');
    expect(row.reconciledAt).toEqual(NOW);

    const claim = await reconcileRepository(loop, await reload(repository.id));
    expect(claim).toMatchObject({ outcome: 'adopted', commit: pushed });
    expect((await reload(repository.id)).authoritativeCommit).toBe(pushed);
  });

  test('does not read one scope’s kthx file', async () => {
    const fake = new FakeGitHub();
    const adopted = fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
    });
    const repository = await alreadyAdopted(fake, adopted);
    const loop = await context(fake);
    fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
      'README.md': 'pushed',
    });

    await reconcileRepository(loop, await reload(repository.id), {
      adopt: false,
    });

    expect(scopeFileReads(fake)).toEqual([]);

    await reconcileRepository(loop, await reload(repository.id));
    expect(
      scopeFileReads(fake).map((request) => request.path.split('?')[0]),
    ).toContain('/repos/example/app/contents/services/api/spindrift.yaml');
  });
});

describe('claiming a transition exactly once', () => {
  test('two passes observing the same new commit adopt it once', async () => {
    const fake = new FakeGitHub();
    fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
    });
    const { repository } = await connect(fake);
    const loop = await context(fake);
    await reconcileRepository(loop, repository);

    const pushed = fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
      'README.md': 'pushed',
    });
    const observed = await reload(repository.id);

    const winner = await reconcileRepository(loop, observed);
    const loser = await reconcileRepository(loop, observed);

    expect(winner).toMatchObject({ outcome: 'adopted', commit: pushed });
    expect(loser).toMatchObject({ outcome: 'unchanged', commit: pushed });
    expect((await reload(repository.id)).authoritativeCommit).toBe(pushed);
  });

  test('a repository adopting its very first commit still adopts', async () => {
    const fake = new FakeGitHub();
    const first = fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
    });
    const { repository } = await connect(fake);
    const loop = await context(fake);
    expect(repository.authoritativeCommit).toBeNull();

    const pass = await reconcileRepository(loop, repository);

    expect(pass).toMatchObject({ outcome: 'adopted', commit: first });
    expect((await reload(repository.id)).authoritativeCommit).toBe(first);

    const loser = await reconcileRepository(loop, repository);
    expect(loser).toMatchObject({ outcome: 'unchanged', commit: first });
  });
});

describe('an unmerged configuration pull request', () => {
  test('changes nothing', async () => {
    const fake = new FakeGitHub();
    const base = fake.commitFiles('main', { 'README.md': 'unconnected' });
    const { repository } = await connect(fake);
    const github = await host(fake);

    const opened = await openConfigurationPullRequest(
      github,
      { installationId: fake.installationId },
      {
        fullName: fake.fullName,
        defaultBranch: 'main',
        transaction: configurationTransaction({
          scopes: [{ scope: 'services/api', proposal }],
          buildWorkflow: BUILD_WORKFLOW,
        }),
      },
    );
    expect(fake.pulls).toHaveLength(1);

    const pass = await reconcileRepository(
      { db: database().db, clock, host: github },
      repository,
    );

    expect(pass.outcome).toBe('adopted');
    expect(pass.outcome === 'adopted' && pass.scopes[0]?.outcome).toBe(
      'absent',
    );
    const row = await reload(repository.id);
    expect(row.authoritativeCommit).toBe(base);
    expect(row.authoritativeCommit).not.toBe(opened.commit);
  });

  test('becomes authoritative only once it is on the default branch', async () => {
    const fake = new FakeGitHub();
    fake.commitFiles('main', { 'README.md': 'unconnected' });
    const { repository } = await connect(fake);
    const loop = await context(fake);
    await reconcileRepository(loop, repository);

    const merged = fake.commitFiles('main', {
      'README.md': 'unconnected',
      'services/api/spindrift.yaml': DECLARATION_YAML,
    });
    const pass = await reconcileRepository(loop, await reload(repository.id));

    expect(pass.outcome === 'adopted' && pass.scopes[0]?.outcome).toBe(
      'adopted',
    );
    expect((await reload(repository.id)).authoritativeCommit).toBe(merged);
  });
});

describe('a closed configuration pull request', () => {
  async function withOpenPullRequest(fake: FakeGitHub) {
    fake.commitFiles('main', { 'README.md': 'unconnected' });
    const { repository } = await connect(fake);
    const loop = await context(fake);
    await reconcileRepository(loop, repository);

    const github = await host(fake);
    const opened = await openConfigurationPullRequest(
      github,
      { installationId: fake.installationId },
      {
        fullName: fake.fullName,
        defaultBranch: 'main',
        transaction: configurationTransaction({
          scopes: [{ scope: 'services/api', proposal }],
          buildWorkflow: BUILD_WORKFLOW,
        }),
      },
    );
    await database()
      .db.update(repositories)
      .set({ configPullRequest: opened.number })
      .where(eq(repositories.id, repository.id));

    return { loop, repository, number: opened.number };
  }

  test('clears the column once it closes unmerged', async () => {
    const fake = new FakeGitHub();
    const { loop, repository, number } = await withOpenPullRequest(fake);
    fake.closePullRequest(number);

    const pass = await reconcileRepository(loop, await reload(repository.id));

    expect(pass.outcome).toBe('unchanged');
    expect((await reload(repository.id)).configPullRequest).toBeNull();
  });

  test('keeps naming a pull request that is still open', async () => {
    const fake = new FakeGitHub();
    const { loop, repository, number } = await withOpenPullRequest(fake);

    const pass = await reconcileRepository(loop, await reload(repository.id));

    expect(pass.outcome).toBe('unchanged');
    expect((await reload(repository.id)).configPullRequest).toBe(number);
  });

  test('tolerates a deleted pull request as closed', async () => {
    const fake = new FakeGitHub();
    const { loop, repository } = await withOpenPullRequest(fake);
    fake.pulls.length = 0;

    const pass = await reconcileRepository(loop, await reload(repository.id));

    expect(pass.outcome).toBe('unchanged');
    expect((await reload(repository.id)).configPullRequest).toBeNull();
  });
});

describe('losing access', () => {
  async function snapshot() {
    const db = database().db;
    return {
      apps: await db.select().from(apps),
      components: await db.select().from(components),
      builds: await db.select().from(builds),
      deploys: await db.select().from(deploys),
    };
  }

  test('freezes the repository and leaves every Deploy intact', async () => {
    const fake = new FakeGitHub();
    fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
    });
    const { repository, app } = await connect(fake);
    await liveDeploy(app.id);
    const loop = await context(fake);
    await reconcileRepository(loop, repository);

    const before = await snapshot();
    fake.accessLost = true;
    const pass = await reconcileRepository(loop, await reload(repository.id));

    expect(pass).toMatchObject({ outcome: 'frozen' });
    const row = await reload(repository.id);
    expect(row.access).toBe('frozen');
    expect(row.frozenReason).toBe('kthx can no longer read this repository');
    expect(row.frozenAt).toEqual(NOW);
    expect(await snapshot()).toEqual(before);
    expect(row.authoritativeCommit).not.toBeNull();
  });

  test('a rate limit is a delay, not a freeze', async () => {
    const fake = new FakeGitHub();
    fake.commitFiles('main', { 'README.md': 'hello' });
    const { repository } = await connect(fake);
    const loop = await context(fake);
    fake.rateLimited = true;

    const pass = await reconcileRepository(loop, repository);

    expect(pass.outcome).toBe('unavailable');
    expect((await reload(repository.id)).access).toBe('active');
  });

  test('a later pass that can read again clears the freeze', async () => {
    const fake = new FakeGitHub();
    const commit = fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
    });
    const { repository } = await connect(fake);
    const loop = await context(fake);
    fake.accessLost = true;
    await reconcileRepository(loop, repository);
    expect((await reload(repository.id)).access).toBe('frozen');

    fake.accessLost = false;
    const pass = await reconcileRepository(loop, await reload(repository.id));

    expect(pass).toMatchObject({ outcome: 'adopted', thawed: true, commit });
    const row = await reload(repository.id);
    expect(row.access).toBe('active');
    expect(row.frozenReason).toBeNull();
  });

  test('a frozen repository is still visited by the loop', async () => {
    const fake = new FakeGitHub();
    fake.commitFiles('main', { 'README.md': 'hello' });
    const { repository } = await connect(fake);
    const loop = await context(fake);
    fake.accessLost = true;
    await reconcileRepository(loop, repository);

    fake.accessLost = false;
    const passes = await reconcileAllRepositories(loop);

    expect(passes).toHaveLength(1);
    expect((await reload(repository.id)).access).toBe('active');
  });
});

describe('a verified webhook delivery', () => {
  test('a default-branch push reconciles that repository now', async () => {
    const fake = new FakeGitHub();
    const commit = fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
    });
    const { repository } = await connect(fake);

    const passes = await applyWebhookDelivery(await context(fake), {
      kind: 'push',
      repository: fake.fullName,
      ref: 'refs/heads/main',
      defaultBranch: 'main',
      head: commit,
    });

    expect(passes).toHaveLength(1);
    expect((await reload(repository.id)).authoritativeCommit).toBe(commit);
  });

  test('a push to any other ref does nothing at all', async () => {
    const fake = new FakeGitHub();
    fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
    });
    const { repository } = await connect(fake);
    const loop = await context(fake);

    const passes = await applyWebhookDelivery(loop, {
      kind: 'push',
      repository: fake.fullName,
      ref: 'refs/heads/kthx/configure',
      defaultBranch: 'main',
      head: '2222222222222222222222222222222222222222',
    });

    expect(passes).toEqual([]);
    expect((await reload(repository.id)).authoritativeCommit).toBeNull();
    expect(fake.requests).toEqual([]);
  });

  test('a push naming a repository nobody connected does nothing', async () => {
    const fake = new FakeGitHub();
    const loop = await context(fake);

    expect(
      await applyWebhookDelivery(loop, {
        kind: 'push',
        repository: 'example/unconnected',
        ref: 'refs/heads/main',
        defaultBranch: 'main',
        head: '3333333333333333333333333333333333333333',
      }),
    ).toEqual([]);
  });

  test('a deleted installation freezes every repository it reached', async () => {
    const fake = new FakeGitHub();
    fake.commitFiles('main', { 'README.md': 'hello' });
    const { repository, app } = await connect(fake);
    await liveDeploy(app.id);
    const loop = await context(fake);

    const passes = await applyWebhookDelivery(loop, {
      kind: 'accessLost',
      installationId: fake.installationId,
      repositories: [],
      detail: 'the GitHub App installation was deleted',
    });

    expect(passes).toHaveLength(1);
    const row = await reload(repository.id);
    expect(row.access).toBe('frozen');
    expect(row.frozenReason).toBe('the GitHub App installation was deleted');
    expect(await database().db.select().from(deploys)).toHaveLength(1);
  });

  test('restored access is confirmed by a read, not taken at its word', async () => {
    const fake = new FakeGitHub();
    fake.commitFiles('main', { 'README.md': 'hello' });
    const { repository } = await connect(fake);
    const loop = await context(fake);
    fake.accessLost = true;
    await reconcileRepository(loop, repository);

    const passes = await applyWebhookDelivery(loop, {
      kind: 'accessRestored',
      installationId: fake.installationId,
      repositories: [fake.fullName],
    });

    expect(passes[0]?.outcome).toBe('frozen');
    expect((await reload(repository.id)).access).toBe('frozen');
  });

  test('an ignored delivery is not a database round trip', async () => {
    const fake = new FakeGitHub();
    expect(
      await applyWebhookDelivery(await context(fake), {
        kind: 'ignored',
        reason: 'ping is not subscribed to',
      }),
    ).toEqual([]);
  });
});

describe('a renamed repository', () => {
  test('the poll follows the rename, and a delivery under the new name then matches', async () => {
    const fake = new FakeGitHub();
    fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
    });
    const { repository, app } = await connect(fake);
    const loop = await context(fake);
    await reconcileRepository(loop, repository);

    fake.rename('example/renamed');
    const pushed = fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
      'README.md': 'pushed',
    });
    const delivery = {
      kind: 'push' as const,
      repository: 'example/renamed',
      ref: 'refs/heads/main',
      defaultBranch: 'main',
      head: pushed,
    };

    expect(await applyWebhookDelivery(loop, delivery)).toEqual([]);

    const [poll] = await reconcileAllRepositories(loop);
    expect(poll).toMatchObject({
      outcome: 'adopted',
      commit: pushed,
      fullName: 'example/renamed',
    });
    expect((await reload(repository.id)).fullName).toBe('example/renamed');
    const [renamedApp] = await database()
      .db.select({ url: apps.sourceRepoUrl })
      .from(apps)
      .where(eq(apps.id, app.id));
    expect(renamedApp?.url).toBe('https://git.invalid/example/renamed');

    const again = fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
      'README.md': 'again',
    });
    const passes = await applyWebhookDelivery(loop, {
      ...delivery,
      head: again,
    });
    expect(passes).toHaveLength(1);
    expect(passes[0]).toMatchObject({ outcome: 'adopted', commit: again });
  });

  test('a rename with nothing pushed still rewrites the row', async () => {
    const fake = new FakeGitHub();
    fake.commitFiles('main', { 'README.md': 'hello' });
    const { repository } = await connect(fake);
    const loop = await context(fake);
    await reconcileRepository(loop, repository);

    fake.rename('example/renamed');
    const pass = await reconcileRepository(loop, await reload(repository.id));

    expect(pass).toMatchObject({
      outcome: 'unchanged',
      fullName: 'example/renamed',
    });
    expect((await reload(repository.id)).fullName).toBe('example/renamed');
  });

  test('a rename onto a name another row holds is not followed, and every other pass still runs', async () => {
    const fake = new FakeGitHub();
    fake.commitFiles('main', { 'README.md': 'hello' });
    const { repository } = await connect(fake);
    await database().db.insert(repositories).values({
      fullName: 'example/renamed',
      installationId: fake.installationId,
      defaultBranch: fake.defaultBranch,
    });
    const loop = await context(fake);
    await reconcileRepository(loop, repository);

    fake.rename('example/renamed');
    const passes = await reconcileAllRepositories(loop);

    expect(passes).toHaveLength(2);
    expect(
      passes.find((pass) => pass.repositoryId === repository.id),
    ).toMatchObject({ outcome: 'unchanged', fullName: 'example/app' });
    expect((await reload(repository.id)).fullName).toBe('example/app');
  });
});

function refReads(fake: FakeGitHub) {
  return fake.requests.filter((request) =>
    request.path.endsWith('/git/ref/heads/main'),
  );
}

describe('a push the API has not caught up to', () => {
  async function lagged(fake: FakeGitHub) {
    const adopted = fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
    });
    const { repository } = await connect(fake);
    await reconcileRepository(await context(fake), repository);
    const pushed = fake.commitFiles('main', {
      'services/api/spindrift.yaml': DECLARATION_YAML,
      'README.md': 'pushed',
    });
    fake.setHead('main', adopted);
    fake.requests.length = 0;
    const waits: number[] = [];
    return {
      repository,
      pushed,
      waits,
      delivery: {
        kind: 'push' as const,
        repository: fake.fullName,
        ref: 'refs/heads/main',
        defaultBranch: 'main',
        head: pushed,
      },
      loop: (catchUp: () => void): RepoLoopContext => ({
        db: database().db,
        clock,
        host: host(fake),
        sleep: async (ms) => {
          waits.push(ms);
          catchUp();
        },
      }),
    };
  }

  test('waits once, re-reads, and carries the delivered commit', async () => {
    const fake = new FakeGitHub();
    const { repository, pushed, waits, delivery, loop } = await lagged(fake);

    const passes = await applyWebhookDelivery(
      loop(() => fake.setHead('main', pushed)),
      delivery,
    );

    expect(waits).toEqual([PUSH_LAG_RETRY_MS]);
    expect(refReads(fake)).toHaveLength(2);
    expect(passes.map((pass) => pass.outcome)).toEqual([
      'unchanged',
      'adopted',
    ]);
    expect(passes[1]).toMatchObject({ outcome: 'adopted', commit: pushed });
    expect((await reload(repository.id)).authoritativeCommit).toBe(pushed);
  });

  test('a far side still behind after the wait is left to the poll', async () => {
    const fake = new FakeGitHub();
    const { repository, pushed, waits, delivery, loop } = await lagged(fake);

    const passes = await applyWebhookDelivery(
      loop(() => {}),
      delivery,
    );

    expect(waits).toEqual([PUSH_LAG_RETRY_MS]);
    expect(refReads(fake)).toHaveLength(2);
    expect(passes.map((pass) => pass.outcome)).toEqual([
      'unchanged',
      'unchanged',
    ]);
    expect((await reload(repository.id)).authoritativeCommit).not.toBe(pushed);
  });

  test('a delivery matched on the first read never re-reads', async () => {
    const fake = new FakeGitHub();
    const { pushed, waits, delivery, loop } = await lagged(fake);
    fake.setHead('main', pushed);

    const passes = await applyWebhookDelivery(
      loop(() => {
        throw new Error('the far side was never behind');
      }),
      delivery,
    );

    expect(waits).toEqual([]);
    expect(refReads(fake)).toHaveLength(1);
    expect(passes).toHaveLength(1);
    expect(passes[0]).toMatchObject({ outcome: 'adopted', commit: pushed });
  });

  test('a frozen pass never re-reads', async () => {
    const fake = new FakeGitHub();
    const { waits, delivery, loop } = await lagged(fake);
    fake.accessLost = true;

    const passes = await applyWebhookDelivery(
      loop(() => {}),
      delivery,
    );

    expect(waits).toEqual([]);
    expect(passes.map((pass) => pass.outcome)).toEqual(['frozen']);
  });

  test('an unavailable pass never re-reads', async () => {
    const fake = new FakeGitHub();
    const { waits, delivery, loop } = await lagged(fake);
    fake.rateLimited = true;

    const passes = await applyWebhookDelivery(
      loop(() => {}),
      delivery,
    );

    expect(waits).toEqual([]);
    expect(passes.map((pass) => pass.outcome)).toEqual(['unavailable']);
  });
});

test('pull deliveries stay within an active installation and stale replays cannot reopen a merged PR', async () => {
  const fake = new FakeGitHub();
  await connect(fake);
  const loop = await context(fake);
  const pull = {
    kind: 'pull',
    repository: fake.fullName,
    installationId: fake.installationId,
    number: 4,
    state: 'merged',
    updatedAt: '2026-12-11T12:00:00Z',
  } as const;
  await applyWebhookDelivery(loop, { ...pull, installationId: 'other' });
  expect(await loop.db.select().from(githubPullStates)).toHaveLength(0);
  for (const event of [
    pull,
    pull,
    { ...pull, state: 'open' as const, updatedAt: '2026-12-11T11:00:00Z' },
  ])
    expect(await applyWebhookDelivery(loop, event)).toEqual([]);
  expect(
    await loop.db
      .select({ state: githubPullStates.state })
      .from(githubPullStates),
  ).toEqual([{ state: 'merged' }]);
});
