import { expect, test } from 'bun:test';
import { PostgresAutomationConsole } from '../src/automation-console.ts';
import { GithubAppError } from '../src/github-app.ts';
import { silentLog } from '../src/log.ts';
import type { WorkflowStatus } from '../src/workflow-ledger.ts';
import { withDatabase } from './db.ts';

const database = withDatabase();
const sha = 'a'.repeat(40);
const repository = 'crew/repo';

function setup() {
  const reads: string[] = [];
  const console = new PostgresAutomationConsole(
    database().sql,
    () => true,
    {
      repository,
      github: {
        async read<T>(path: string): Promise<T> {
          reads.push(path);
          if (!path) return { default_branch: 'main' } as T;
          if (path === '/commits/main') return { sha } as T;
          if (path === `/contents/package.json?ref=${sha}`) {
            const bytes = Buffer.from(
              JSON.stringify({ dependencies: { sample: '1.0.0' } }),
            );
            return {
              type: 'file',
              size: bytes.length,
              encoding: 'base64',
              content: bytes.toString('base64'),
            } as T;
          }
          throw new GithubAppError(404, 'Not found');
        },
      },
    },
    (person) => person === 'owner' || person === 'other-owner',
    silentLog,
  );
  return { console, reads };
}

async function waitForStatus(
  console: PostgresAutomationConsole,
  id: string,
  status: WorkflowStatus,
) {
  const deadline = Date.now() + 8_000;
  do {
    const run = (await console.detail('owner', id))?.run;
    if (run?.status === status) return;
    await Bun.sleep(50);
  } while (Date.now() < deadline);
  expect((await console.detail('owner', id))?.run.status).toBe(status);
}

test('resumes a shadow report after restart, records human-only evidence, and isolates owners', async () => {
  const { console, reads } = setup();
  const key = crypto.randomUUID();
  await expect(
    console.dependencyReport('member', repository, 'sample', '1.0.1', key),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    console.dependencyReport('owner', 'crew/other', 'sample', '1.0.1', key),
  ).rejects.toMatchObject({ status: 403 });
  expect(reads).toHaveLength(0);
  const run = await console.dependencyReport(
    'owner',
    repository,
    'sample',
    '1.0.1',
    key,
  );
  expect(run.status).toBe('ready');
  expect(
    await console.dependencyReport('owner', repository, 'sample', '1.0.1', key),
  ).toEqual(run);
  expect(reads).toEqual([
    '',
    '/commits/main',
    ...['package.json', 'bun.lock', 'package-lock.json'].map(
      (path) => `/contents/${path}?ref=${sha}`,
    ),
  ]);
  await console.stop();

  const resumed = setup();
  resumed.console.start();
  try {
    await waitForStatus(resumed.console, run.id, 'human');
    expect(await resumed.console.detail('other-owner', run.id)).toBeNull();
    await expect(
      resumed.console.acknowledge('other-owner', run.id, crypto.randomUUID()),
    ).rejects.toMatchObject({ status: 404 });
    const acknowledgmentKey = crypto.randomUUID();
    await resumed.console.acknowledge('owner', run.id, acknowledgmentKey);
    await resumed.console.acknowledge('owner', run.id, acknowledgmentKey);
    await waitForStatus(resumed.console, run.id, 'completed');
    const detail = await resumed.console.detail('owner', run.id);
    expect(detail).toMatchObject({
      run: { handoff: { disposition: 'human-only', mode: 'shadow' } },
      evidence: expect.arrayContaining([
        expect.objectContaining({
          key: 'source-observation',
          data: expect.objectContaining({
            package: 'sample',
            from: '1.0.0',
            to: '1.0.1',
            sourceCommit: sha,
            advisoryCount: null,
            missing: ['lockfile', 'provenance', 'advisoryScan', 'necessity'],
          }),
        }),
        expect.objectContaining({
          key: 'janitor',
          data: {
            mode: 'shadow',
            cleanup: 'report-only',
            mutations: 0,
            decision: 'no-trusted-pr-provenance',
          },
        }),
      ]),
    });
    expect(resumed.reads).toEqual([]);
    expect(
      await resumed.console.dependencyReport(
        'owner',
        repository,
        'sample',
        '1.0.1',
        key,
      ),
    ).toMatchObject({ id: run.id, status: 'completed' });
  } finally {
    await resumed.console.stop();
  }
}, 12000);

test('analytics waits for workflow schema initialization without initializing on read', async () => {
  const { console, reads } = setup();
  await expect(console.analytics('owner', 3)).rejects.toMatchObject({
    status: 503,
  });
  await expect(
    console.analyticsTrace('owner', crypto.randomUUID()),
  ).rejects.toMatchObject({ status: 503 });
  const initializing = console.catalogue('owner');
  const report = await console.analytics(`analytics-${crypto.randomUUID()}`, 3);
  await initializing;
  expect(report.runs).toEqual([]);
  expect(report.overview.terminalCompletionRate).toBeNull();
  expect(await console.analyticsTrace('owner', crypto.randomUUID())).toBeNull();
  expect(reads).toHaveLength(0);
});
