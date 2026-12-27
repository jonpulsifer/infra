import { beforeEach, describe, expect, test } from 'bun:test';
import type { AccessCommit, AccessState } from '../src/people-access.ts';
import {
  MemorySettingsStore,
  PostgresSettingsStore,
  type SettingsStore,
} from '../src/settings.ts';
import { withDatabase } from './db.ts';
import { FakeClock, NOON_UTC } from './support.ts';

const clock = new FakeClock(NOON_UTC);
const initial: AccessState = {
  agentGrants: { alex: ['automation:legacy'], owner: ['agent'] },
  principalLimits: { owner: { superAdmin: true } },
  accessHistory: {},
};
function update(person: string, previous = initial): AccessCommit {
  return {
    previous,
    actor: 'owner',
    person,
    targets: new Set(['agent']),
    defaultSuperAdmin: person === 'alex',
    change: {
      expectedRevision: previous.accessHistory[person]?.[0]?.revision ?? 0,
      superAdmin: true,
      agentGrants: ['agent'],
    },
  };
}

function behavior(store: () => SettingsStore) {
  beforeEach(async () => {
    await store().write('agentGrants', initial.agentGrants);
    await store().write('principalLimits', initial.principalLimits);
  });

  test('concurrent writes for different people merge; one revision can only commit once', async () => {
    const [first, second, other] = await Promise.all([
      store().commitAccess(update('alex')),
      store().commitAccess(update('alex')),
      store().commitAccess(update('sam')),
    ]);
    expect([first.saved, second.saved].sort()).toEqual([false, true]);
    expect(other.saved).toBe(true);
    const saved = await store().readAll();
    expect(saved.agentGrants).toEqual({
      owner: ['agent'],
      alex: ['agent', 'automation:legacy'],
      sam: ['agent'],
    });
    expect(saved.principalLimits).toEqual({
      owner: { superAdmin: true },
      sam: { superAdmin: true },
    });
    expect(saved.accessHistory?.alex).toHaveLength(1);
    expect(saved.accessHistory?.sam).toHaveLength(1);
  });

  test('implicit superadmin survives grant edits and an explicit revocation survives reload', async () => {
    const first = await store().commitAccess(update('alex'));
    expect(first.state.principalLimits.alex).toBeUndefined();
    const next = update('alex', first.state);
    next.change.superAdmin = false;
    const demoted = await store().commitAccess(next);
    expect((await store().readAll()).principalLimits?.alex).toEqual({
      superAdmin: false,
    });
    const repeat = update('alex', demoted.state);
    repeat.change.superAdmin = false;
    expect(
      (await store().commitAccess(repeat)).state.accessHistory.alex,
    ).toHaveLength(2);
    const restored = await store().commitAccess(update('alex', demoted.state));
    expect(restored.state.principalLimits.alex).toBeUndefined();
    expect((await store().commitAccess(next)).saved).toBe(false);
  });
}

describe('memory people access', () => {
  let store: MemorySettingsStore;
  beforeEach(() => {
    store = new MemorySettingsStore(clock);
  });
  behavior(() => store);
});

describe('Postgres people access', () => {
  const database = withDatabase();
  const store = () => new PostgresSettingsStore(database().sql, clock);
  beforeEach(async () => {
    await database().sql`DELETE FROM mate_settings`;
  });
  behavior(store);

  test('a failed audit write rolls back both settings', async () => {
    const { sql } = database();
    await sql`ALTER TABLE mate_settings ADD CONSTRAINT reject_history CHECK (key <> 'accessHistory')`;
    try {
      await expect(store().commitAccess(update('sam'))).rejects.toThrow();
      const saved = await store().readAll();
      expect(saved.agentGrants).toEqual(initial.agentGrants);
      expect(saved.principalLimits).toEqual(initial.principalLimits);
      expect(saved.accessHistory).toBeUndefined();
    } finally {
      await sql`ALTER TABLE mate_settings DROP CONSTRAINT reject_history`;
    }
  });
});
