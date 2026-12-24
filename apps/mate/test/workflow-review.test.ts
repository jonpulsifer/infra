import { expect, test } from 'bun:test';
import { PostgresAutomationConsole } from '../src/automation-console.ts';
import {
  WORKFLOW_CONSOLE_PATH,
  workflowConsoleRoute,
} from '../src/automation-console-rest.ts';
import { evidenceHash } from '../src/automation-console-source-public.ts';
import { GithubAppError } from '../src/github-app.ts';
import { PostgresJanitorLedger } from '../src/janitor-ledger.ts';
import { silentLog } from '../src/log.ts';
import { workflowDigest } from '../src/workflow.ts';
import {
  dependencyApprovalWorkflow,
  dependencyShadowAdapters,
  dependencyShadowContracts,
} from '../src/workflow-dependency.ts';
import { PostgresWorkflowEngine } from '../src/workflow-ledger.ts';
import { WorkflowReview } from '../src/workflow-review.ts';
import { expectRows, withDatabase } from './db.ts';

const database = withDatabase();
const owner = 'review-owner';
const repository = 'crew/repo';
const sha = 'a'.repeat(40);
const hash = 'b'.repeat(64);
const base = {
  repository,
  package: 'library',
  from: '1.0.0',
  to: '1.0.1',
  hooks: 'unchanged',
  license: 'allowed',
  registry: 'unchanged',
  sensitivity: 'ordinary',
  update: 'patch',
  advisory: 'present',
  alternative: 'stdlib',
  review: null,
  evidence: {
    sourceCommit: sha,
    manifest: hash,
    lockfile: hash,
    provenance: hash,
    advisoryScan: hash,
    necessity: hash,
  },
};

async function fixture(input = base) {
  const { sql } = database();
  const setup = () =>
    new PostgresAutomationConsole(
      sql,
      () => true,
      null,
      (actor) => actor !== 'member',
      silentLog,
    );
  const service = setup();
  await service.catalogue(owner);
  const ledger = new PostgresJanitorLedger(sql);
  const engine = new PostgresWorkflowEngine(
    sql,
    dependencyShadowContracts(),
    dependencyShadowAdapters({ ledger }),
  );
  const { id } = await engine.start({
    owner,
    requestKey: crypto.randomUUID(),
    name: dependencyApprovalWorkflow.name,
    version: dependencyApprovalWorkflow.version,
    input,
  });
  const candidateDigest = workflowDigest(input);
  await ledger.pinSource(owner, id, candidateDigest, sha);
  await engine.tick(owner, id);
  const post = (
    value: unknown,
    { actor = owner, superAdmin = true, member = false } = {},
  ) => {
    const path = `${WORKFLOW_CONSOLE_PATH}/runs/${id}/dependency-decisions`;
    return workflowConsoleRoute(
      new Request(`https://example.test${path}`, {
        method: 'POST',
        headers: member ? { 'x-mate-member-view': 'view' } : undefined,
        body: JSON.stringify(value),
      }),
      path,
      actor,
      superAdmin,
      false,
      service,
    );
  };
  return { candidateDigest, engine, id, ledger, post, service, setup, sql };
}

test('security decisions fence evidence, recover after restart, and keep audit history without changing a completed run', async () => {
  const { candidateDigest, engine, id, ledger, post, service, setup, sql } =
    await fixture();
  const review = {
    kind: 'SECURITY_REVIEW',
    finding: 'cleared',
    report: hash,
    reason: 'Reviewed the pinned advisory evidence.',
    candidateDigest,
  } as const;
  expect((await service.detail(owner, id))?.dependencyReview?.security).toBe(
    true,
  );
  expect((await post(review, { superAdmin: false })).status).toBe(403);
  expect((await post(review, { member: true })).status).toBe(403);
  expect((await post(review, { actor: 'other' })).status).toBe(404);
  expect((await post({ ...review, actor: 'spoofed' })).status).toBe(400);
  expect((await post({ ...review, candidateDigest: hash })).status).toBe(409);
  expect((await post(review)).status).toBe(202);
  expect((await post(review)).status).toBe(202);
  expect((await post({ ...review, finding: 'escalate' })).status).toBe(409);
  expect(await engine.get(owner, id)).toMatchObject({
    status: 'human',
    node: 'security-approval',
  });
  await service.stop();
  const resumed = setup();
  resumed.start();
  try {
    for (let turn = 0; turn < 100; turn++) {
      if ((await engine.get(owner, id))?.status === 'timer') break;
      await Bun.sleep(20);
    }
    expect(await engine.get(owner, id)).toMatchObject({
      status: 'timer',
      node: 'quarantine',
    });
  } finally {
    await resumed.stop();
  }
  await sql`UPDATE mate_workflow_runs SET due_at = clock_timestamp() WHERE id = ${id}`;
  for (let turn = 0; turn < 4; turn++) await engine.tick(owner, id);
  const complete = await engine.get(owner, id);
  expect(complete).toMatchObject({
    status: 'completed',
    handoff: { disposition: 'veto' },
  });
  const keep = {
    kind: 'KEEP_DEPENDENCY',
    reason: 'The standard library cannot preserve compatibility.',
    candidateDigest,
  } as const;
  const reader = setup();
  await expect(
    reader.recordDependencyDecision(owner, id, keep),
  ).resolves.toEqual({ id });
  expect(await engine.get(owner, id)).toEqual(complete);
  expect(
    await ledger.observe(
      { owner, repository, package: base.package, alternative: 'stdlib' },
      'future',
    ),
  ).toBe('KEEP_DEPENDENCY');
  const history = (await reader.detail(owner, id))?.dependencyReview?.decisions;
  expect(
    history?.map(({ actor, sourceSha, decision }) => ({
      actor,
      sourceSha,
      decision,
    })),
  ).toEqual([
    { actor: owner, sourceSha: sha, decision: review },
    { actor: owner, sourceSha: sha, decision: keep },
  ]);
});

test('hard-blocked candidates cannot be cleared and trust requires explicit attestation', async () => {
  const { candidateDigest, post, service, id } = await fixture({
    ...base,
    hooks: 'new-or-changed',
  });
  expect((await service.detail(owner, id))?.run).toMatchObject({
    status: 'human',
    node: 'human',
  });
  expect(
    (
      await post({
        kind: 'SECURITY_REVIEW',
        finding: 'cleared',
        report: hash,
        reason: 'Reviewed',
        candidateDigest,
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await post({
        kind: 'KEEP_DEPENDENCY',
        reason: 'Reviewed',
        candidateDigest,
      })
    ).status,
  ).toBe(409);
  const attribution = {
    kind: 'TRUSTED_PR',
    number: 1,
    headSha: 'b'.repeat(40),
    checks: [{ name: 'ci', appId: 2 }],
    reason: 'Known source',
    candidateDigest,
  };
  expect((await post(attribution)).status).toBe(400);
  expect((await post({ ...attribution, attested: true })).status).toBe(503);
  expectRows(
    (await service.detail(owner, id))?.dependencyReview?.decisions,
  ).toEqual([]);
});

test('trusted attribution is immutable, derived from scoped reads, and consumed by the report-only janitor', async () => {
  const manifest = JSON.stringify({ dependencies: { library: '^1.0.0' } });
  const lock = (version: string) =>
    JSON.stringify({ packages: { 'node_modules/library': { version } } });
  const { candidateDigest, id, ledger, sql, engine } = await fixture({
    ...base,
    hooks: 'new-or-changed',
    evidence: {
      ...base.evidence,
      manifest: evidenceHash(manifest),
      lockfile: evidenceHash(lock(base.from)),
    },
  });
  const headSha = 'c'.repeat(40);
  const repo = { id: 42, full_name: repository };
  const author = 19;
  let head = headSha;
  let proposedVersion = base.from;
  const file = (contents: string) => ({
    type: 'file',
    encoding: 'base64',
    content: Buffer.from(contents).toString('base64'),
    size: Buffer.byteLength(contents),
  });
  const service = new PostgresAutomationConsole(
    sql,
    () => true,
    {
      repository,
      github: {
        async read() {
          throw new Error('Unscoped read');
        },
        async withRepositorySession(name, permissions, use) {
          expect(name).toBe(repository);
          expect(
            Object.values(permissions).every((grant) => grant === 'read'),
          ).toBe(true);
          return use({
            gitAuthorization() {
              throw new Error('Git auth is forbidden');
            },
            async request(path, method = 'GET') {
              expect(method).toBe('GET');
              if (!path) return repo;
              for (const ref of [sha, headSha]) {
                if (path === `/contents/package.json?ref=${ref}`)
                  return file(manifest);
                if (path === `/contents/package-lock.json?ref=${ref}`)
                  return file(lock(ref === sha ? base.from : proposedVersion));
                if (path === `/contents/bun.lock?ref=${ref}`)
                  throw new GithubAppError(404, 'missing');
              }
              if (path === '/pulls/7')
                return {
                  number: 7,
                  state: 'open',
                  title: 'Update',
                  changed_files: 1,
                  draft: false,
                  merged: false,
                  mergeable: true,
                  mergeable_state: 'behind',
                  user: { id: author, login: 'human', type: 'User' },
                  head: { ref: 'proposal', sha: head, repo },
                  base: { ref: 'main', sha, repo },
                };
              if (path === '/git/ref/heads/proposal')
                return {
                  ref: 'refs/heads/proposal',
                  object: { type: 'commit', sha: head },
                };
              if (path === '/git/ref/heads/main')
                return {
                  ref: 'refs/heads/main',
                  object: { type: 'commit', sha },
                };
              if (path.startsWith(`/commits/${headSha}/check-runs?`))
                return {
                  total_count: 1,
                  check_runs: [
                    {
                      id: 5,
                      head_sha: headSha,
                      name: 'ci',
                      app: { id: 4 },
                      status: 'completed',
                      conclusion: 'success',
                    },
                  ],
                };
              throw new Error('Unexpected scoped read');
            },
          });
        },
      },
    },
    (actor) => actor === owner,
    silentLog,
  );
  const decision = {
    kind: 'TRUSTED_PR',
    number: 7,
    headSha,
    checks: [{ name: 'ci', appId: 4 }],
    reason: 'This exact source and head are the proposal.',
    candidateDigest,
    attested: true,
  } as const;
  const submit = { ...decision, checks: [...decision.checks] };
  await expect(
    service.recordDependencyDecision(owner, id, { ...submit, headSha: sha }),
  ).rejects.toMatchObject({ status: 422 });
  await expect(
    service.recordDependencyDecision(owner, id, submit),
  ).rejects.toMatchObject({ status: 422 });
  proposedVersion = base.to;
  expect(await service.recordDependencyDecision(owner, id, submit)).toEqual({
    id,
  });
  await expect(
    service.recordDependencyDecision(owner, id, {
      ...submit,
      reason: 'Rewrite history',
    }),
  ).rejects.toMatchObject({ status: 409 });
  expect((await ledger.decisions(owner, id, candidateDigest))[0]).toMatchObject(
    { actor: owner, binding: { repositoryId: 42, botUserId: author, headSha } },
  );
  await expect(
    new WorkflowReview(engine, ledger, null, () => false).resume(
      owner,
      id,
      candidateDigest,
    ),
  ).rejects.toMatchObject({ status: 403 });
  head = 'd'.repeat(40);
  await service.acknowledge(owner, id, crypto.randomUUID());
  service.start();
  try {
    for (let turn = 0; turn < 120; turn++) {
      if ((await service.detail(owner, id))?.run.status === 'completed') break;
      await Bun.sleep(25);
    }
    const detail = await service.detail(owner, id);
    expect(await ledger.janitorStarted(owner, id)).toBe(true);
    await expect(
      service.recordDependencyDecision(owner, id, submit),
    ).resolves.toEqual({ id });
    expect(detail?.run.handoff).toMatchObject({ disposition: 'human-only' });
    expect(
      detail?.evidence.find(({ key }) => key === 'janitor')?.data,
    ).toMatchObject({ mutations: 0, decision: 'pr-provenance-mismatch' });
  } finally {
    await service.stop();
  }
});

test('a Janitor claim racing the decision transaction fences new attribution', async () => {
  const { candidateDigest, id, ledger, sql } = await fixture();
  const decision = {
    kind: 'TRUSTED_PR',
    number: 7,
    headSha: 'c'.repeat(40),
    checks: [{ name: 'ci', appId: 4 }],
    reason: 'Attested dependency update',
    candidateDigest,
    attested: true,
  } as const;
  expect(await ledger.janitorStarted(owner, id)).toBe(false);
  let race: Promise<boolean> | undefined;
  await sql.begin(async (tx) => {
    await tx`SELECT id FROM mate_workflow_runs WHERE id = ${id} FOR UPDATE`;
    race = ledger.record({
      owner,
      runId: id,
      sourceSha: sha,
      decision: { ...decision, checks: [...decision.checks] },
    });
    await tx`INSERT INTO mate_workflow_attempts (run_id, node, number) VALUES (${id}, 'janitor', 1)`;
  });
  expect(await race).toBe(false);
  expect(await ledger.janitorStarted(owner, id)).toBe(true);
  expectRows(await ledger.decisions(owner, id, candidateDigest)).toEqual([]);
});
