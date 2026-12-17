import { expect, test } from 'bun:test';
import {
  migrateJanitorLedger,
  PostgresJanitorLedger,
} from '../src/janitor-ledger.ts';
import { withDatabase } from './db.ts';

const database = withDatabase();

test('subtraction and stdlib decisions survive restart without repeating or crossing owners', async () => {
  const { sql } = database();
  await migrateJanitorLedger(sql);
  const ledger = new PostgresJanitorLedger(sql);
  const subject = {
    owner: 'owner',
    repository: 'crew/repo',
    package: '@crew/pkg',
    alternative: 'stdlib',
  } as const;
  const concurrent = await Promise.all([
    ledger.observe(subject, 'first'),
    ledger.observe(subject, 'second'),
  ]);
  expect([...concurrent].sort()).toEqual([
    'ALREADY_REPORTED',
    'REPORT_ALTERNATIVE',
  ]);
  const winner = concurrent[0] === 'REPORT_ALTERNATIVE' ? 'first' : 'second';
  expect(await ledger.observe(subject, winner)).toBe('REPORT_ALTERNATIVE');
  expect(
    await ledger.recordKeep(
      subject,
      'operator',
      'Native fallback lacks required compatibility.',
    ),
  ).toBe(true);
  const resumed = new PostgresJanitorLedger(sql);
  expect(await resumed.observe(subject, 'new-release')).toBe('KEEP_DEPENDENCY');
  expect(
    await resumed.recordKeep(subject, 'operator', 'Not a replacement.'),
  ).toBe(false);
  expect(
    await resumed.observe(
      { ...subject, alternative: 'subtraction' },
      'new-release',
    ),
  ).toBe('REPORT_ALTERNATIVE');
  expect(
    await resumed.observe({ ...subject, owner: 'other' }, 'new-release'),
  ).toBe('REPORT_ALTERNATIVE');
});

test('trusted PR bindings are immutable and scoped to owner, run, and candidate digest', async () => {
  const { sql } = database();
  await migrateJanitorLedger(sql);
  const ledger = new PostgresJanitorLedger(sql);
  const binding = {
    repository: 'crew/repo',
    sourceSha: 'b'.repeat(40),
    repositoryId: 1,
    number: 2,
    botUserId: 3,
    head: 'bot/proposal',
    headSha: 'a'.repeat(40),
    base: 'main',
    checks: [{ name: 'ci', appId: 4 }],
  };
  const digest = 'd'.repeat(64);
  expect(await ledger.attest('owner', 'run', digest, binding)).toBe(true);
  expect(
    await ledger.attest('owner', 'run', digest, { ...binding, number: 8 }),
  ).toBe(false);
  const resumed = new PostgresJanitorLedger(sql);
  expect(await resumed.binding('owner', 'run', digest)).toBeNull();
  await ledger.pinSource('owner', 'run', digest, binding.sourceSha);
  expect(await resumed.binding('owner', 'run', digest)).toEqual(binding);
  await ledger.pinSource('owner', 'wrong-pin', digest, 'c'.repeat(40));
  await ledger.attest('owner', 'wrong-pin', digest, binding);
  expect(await resumed.binding('owner', 'wrong-pin', digest)).toBeNull();
  expect(await resumed.binding('owner', 'other', digest)).toBeNull();
  expect(await resumed.binding('other', 'run', digest)).toBeNull();
  expect(await resumed.binding('owner', 'run', 'e'.repeat(64))).toBeNull();
});
