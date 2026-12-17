import { expect, test } from 'bun:test';
import { PostgresAutomationConsole } from '../src/automation-console.ts';
import { GithubAppError } from '../src/github-app.ts';
import { silentLog } from '../src/log.ts';
import { dependencyTrial } from '../src/workflow-trial.ts';
import { withDatabase } from './db.ts';

const db = withDatabase();
const repository = 'example/infra';
const raw = JSON.stringify({
  id: 'trial',
  repository,
  candidates: [{ package: 'private-example', to: '1.0.1' }],
});
const owner = 'owner';
const trial = dependencyTrial(raw, owner, repository)!;

test('trial scopes its repository and cannot start generic workflows', () => {
  expect(dependencyTrial(raw, undefined, repository)).toBeUndefined();
  expect(() => dependencyTrial(raw, owner, 'other/repo')).toThrow();
  expect(() =>
    dependencyTrial(raw.replace('"package"', '"handler"'), owner, repository),
  ).toThrow();
});

test('one daily slot survives restarts; deletion and expiry stop the trial', async () => {
  const { sql } = db();
  const sha = 'b'.repeat(40);
  let reads = 0;
  const github = {
    async read<T>(path: string): Promise<T> {
      reads++;
      if (!path) return { default_branch: 'main' } as T;
      if (path === '/commits/main') return { sha } as T;
      if (path === `/contents/package.json?ref=${sha}`) {
        const body = Buffer.from(
          JSON.stringify({ dependencies: { 'private-example': '1.0.0' } }),
        );
        return {
          type: 'file',
          encoding: 'base64',
          content: body.toString('base64'),
          size: body.length,
        } as T;
      }
      throw new GithubAppError(404, 'missing');
    },
  };
  const events: string[] = [];
  const open = (allowed = true) =>
    new PostgresAutomationConsole(
      sql,
      () => true,
      { repository, github },
      (id) => allowed && id === owner,
      {
        ...silentLog,
        info: (msg, fields) => {
          events.push(JSON.stringify({ msg, fields }));
        },
      },
      undefined,
      trial,
    );
  const denied = open(false);
  await denied.catalogue(owner);
  await denied.stop();
  expect(await sql`SELECT id FROM mate_workflow_trials`).toHaveLength(0);
  const service = open();
  const second = open();
  try {
    await Promise.all([service.catalogue(owner), second.catalogue(owner)]);
    const [slot] =
      await sql`SELECT id, (expires_at-next_at=interval '7 days') AS bounded FROM mate_workflow_schedules`;
    expect(slot.bounded).toBe(true);
    expect(await service.schedules.list(owner)).toHaveLength(1);
    service.start();
    const until = Date.now() + 6000;
    while (
      Date.now() < until &&
      !(await service.catalogue(owner)).runs.some((r) => r.status === 'human')
    )
      await Bun.sleep(30);
    await service.stop();
    const runs = (await second.catalogue(owner)).runs;
    expect((await second.catalogue('other')).runs).toHaveLength(0);
    expect(runs).toHaveLength(1);
    expect(events.join()).toContain('Dependency shadow observation');
    expect(events.join()).not.toContain('private-example');
    expect(runs[0]).toMatchObject({
      package: 'private-example',
      target: '1.0.1',
    });
    const detail = await second.detail(owner, runs[0]!.id);
    expect(
      detail?.evidence.find((item) => item.key === 'source-observation')?.data,
    ).toMatchObject({ sourceCommit: sha });
    await service.stop();
    const prior = reads;
    await sql`UPDATE mate_workflow_schedules SET next_at=clock_timestamp()-interval '2 days',expires_at=clock_timestamp()-interval '1 day'`;
    second.start();
    await Bun.sleep(300);
    await second.stop();
    expect(reads).toBe(prior);
    const restart = open();
    expect((await restart.schedules.list(owner))[0]).toMatchObject({
      state: 'expired',
      nextAt: null,
    });
    expect(await restart.schedules.delete(owner, slot.id)).toBe(true);
    await restart.stop();
    const final = open();
    expect(await final.schedules.list(owner)).toHaveLength(0);
    await final.stop();
  } finally {
    await service.stop();
    await second.stop();
  }
}, 12000);
