import { beforeEach, describe, expect, test } from 'bun:test';
import { agentBlockKinds, agentBlockValues } from '@repo/agent-blocks';
import {
  type AgentDefinition,
  AgentDefinitionSchema,
  type AgentRoster,
  agentEntry,
  checkBlockPins,
} from '../src/agents.ts';
import { DEFAULT_SHAPE } from '../src/sandbox-shape.ts';
import {
  DEFAULT_LIMIT_SETTINGS,
  MemorySettingsStore,
  PostgresSettingsStore,
  RuntimeSettings,
  type SettingsStore,
} from '../src/settings.ts';
import { withDatabase } from './db.ts';
import { FakeClock, NOON_UTC, RecordingLog } from './support.ts';

const id = 'version-test';
const edit = { actor: 'operator', label: 'Edit' };
const definition = {
  prompt: '',
  tools: [],
  skills: [],
  repositories: [],
  setup: '',
};
const original = { ...definition, displayName: 'Original' };
const draft = { ...definition, displayName: 'Draft' };
const published = { ...definition, displayName: 'Published' };
const clock = new FakeClock(NOON_UTC);

async function load(store: SettingsStore, retired = false) {
  const settings = new RuntimeSettings(
    store,
    {
      ...DEFAULT_LIMIT_SETTINGS,
      principalModels: {},
      voiceTranscripts: false,
      discordVoiceName: '',
      voicePrompt: '',
      dreamMemory: '',
      chatgptPausedUntil: null,
      sandboxShape: DEFAULT_SHAPE,
      turnCap: null,
      sandboxCap: null,
    },
    new RecordingLog(),
    retired,
  );
  await settings.load(true);
  return settings;
}

function replace(roster: AgentRoster, name: string) {
  return {
    ...roster,
    entries: {
      ...roster.entries,
      [id]: agentEntry({ ...definition, displayName: name }),
    },
  };
}

function behavior(store: () => SettingsStore) {
  test('a checkout-only restart preserves imported grants and partial revocations', async () => {
    const first = await load(store());
    const checkout = { repo: 'org/app', preset: 'contribute' as const };
    const extra = { repo: 'org/extra', preset: 'contribute' as const };
    const added = { repo: 'org/new', preset: 'triage' as const };
    const initial = {
      owner: 'owner',
      agent: 'primary',
      checkout: checkout.repo,
      revision: 1,
      repos: [checkout, extra],
      checkoutActionsWrite: true,
    };
    expect(await first.savePersonalGithub(initial)).toBe(true);
    const saved = { ...initial, revision: 2, repos: [checkout, extra, added] };
    expect(await first.savePersonalGithub(saved)).toBe(true);
    const restart = await load(store());
    expect(
      await restart.savePersonalGithub({ ...initial, repos: [checkout] }),
    ).toBe(false);
    expect(restart.get().personalGithub).toEqual(saved);
    const revoked = { ...saved, revision: 3, repos: [checkout, added] };
    expect(await restart.savePersonalGithub(revoked)).toBe(true);
    expect((await load(store())).get().personalGithub).toEqual(revoked);
  });

  test('personal grants seed once, reject stale or rebound writes and retain empty revocations', async () => {
    const first = await load(store());
    const second = await load(store());
    const checkout = 'org/app';
    const initial = {
      owner: 'owner',
      agent: 'primary',
      checkout,
      revision: 1,
      repos: [{ repo: checkout, preset: 'contribute' as const }],
      checkoutActionsWrite: true,
    };
    const races = await Promise.all([
      first.savePersonalGithub(initial),
      second.savePersonalGithub(initial),
    ]);
    expect(races.sort()).toEqual([false, true]);
    for (const change of [
      { owner: 'other' },
      { agent: 'other' },
      { checkout: 'org/other' },
    ]) {
      expect(
        await first.savePersonalGithub({
          ...initial,
          revision: 2,
          checkoutActionsWrite: false,
          ...change,
        }),
      ).toBe(false);
    }
    const revoked = {
      ...initial,
      revision: 2,
      repos: [],
      checkoutActionsWrite: false,
    };
    expect(await first.savePersonalGithub(revoked)).toBe(true);
    expect(await second.savePersonalGithub({ ...initial, revision: 2 })).toBe(
      false,
    );
    expect(second.get().personalGithub).toEqual(revoked);
    const restart = await load(store());
    expect(await restart.savePersonalGithub(initial)).toBe(false);
    expect(restart.get().personalGithub).toEqual(revoked);
  });
  test('drafts preserve live state; publication uses the next roster; deletion purges history', async () => {
    const settings = await load(store());
    const roster = replace(settings.get().agentRoster!, original.displayName);
    await settings.set('agentRoster', roster);
    expect(await settings.readAgentVersions(id)).toEqual({
      revision: 0,
      history: [],
    });
    const events: unknown[] = [];
    settings.onChange((value) => events.push(value.agentRoster));
    expect(await settings.commitAgentVersion(id, 0, { ...edit, draft })).toBe(
      true,
    );
    expect(events).toEqual([]);
    expect((await load(store())).get().agentRoster).toEqual(roster);
    expect(await settings.readAgentVersions(id)).toEqual({
      revision: 2,
      history: [
        {
          ...edit,
          kind: 'draft',
          revision: 2,
          at: NOON_UTC,
          definition: draft,
        },
        {
          ...edit,
          label: 'Baseline at first edit',
          actor: 'system',
          kind: 'published',
          revision: 1,
          at: NOON_UTC,
          definition: original,
        },
      ],
    });
    const next = replace(roster, published.displayName);
    expect(await settings.commitAgentVersion(id, 1, edit, next)).toBe(false);
    expect(await settings.commitAgentVersion(id, 2, edit, next)).toBe(true);
    const restarted = await load(store());
    expect(restarted.get().agentRoster).toEqual(next);
    expect((await restarted.readAgentVersions(id)).history[0]).toEqual({
      ...edit,
      kind: 'published',
      revision: 3,
      at: NOON_UTC,
      definition: published,
    });
    const entries: AgentRoster['entries'] = { ...next.entries };
    delete entries[id];
    const deleted = { ...next, entries, retired: [...next.retired, id] };
    expect(await settings.commitAgentVersion(id, 3, edit, deleted)).toBe(true);
    expect(events).toEqual([next, deleted]);
    await expect(restarted.readAgentVersions(id)).resolves.toEqual({
      revision: 0,
      history: [],
    });
    expect((await load(store())).get().agentRoster).toEqual(deleted);
  });

  test('optional undefined keys in cached rosters do not cause conflicts', async () => {
    const settings = await load(store());
    const roster = replace(settings.get().agentRoster!, original.displayName);
    Object.assign(roster.entries[id].definition, { defaultModel: undefined });
    await settings.set('agentRoster', roster);

    const next = replace(roster, published.displayName);
    Object.assign(next.entries[id].definition, { defaultModel: undefined });
    expect(await settings.commitAgentVersion(id, 0, edit, next)).toBe(true);
    expect(settings.get().agentRoster?.entries[id]?.definition).toEqual(
      published,
    );
    expect(await settings.commitAgentVersion(id, 2, { ...edit, draft })).toBe(
      true,
    );
  });

  test('pins survive publication and reload when optional values disappear on the wire', async () => {
    const settings = await load(store());
    const roster = settings.get().agentRoster!;
    const source: AgentDefinition = {
      ...definition,
      defaultModel: null,
      subagentDefaults: { reviewer: { maxTurns: 3, model: undefined } },
      webNarration: false,
      persona: undefined,
    };
    const linked = AgentDefinitionSchema.parse({
      ...definition,
      persona: 'Local',
      links: Object.fromEntries(
        agentBlockKinds.map((kind) => [
          kind,
          { source: 'source', base: agentBlockValues(kind, source) },
        ]),
      ),
    });
    const entries = { ...roster.entries, source: agentEntry(source) };
    expect(checkBlockPins(id, linked, { ...roster, entries })).toBe(true);
    const next = {
      ...roster,
      entries: { ...entries, [id]: agentEntry(linked) },
    };
    expect(await settings.commitAgentVersion(id, 0, edit, next)).toBe(true);
    const restarted = await load(store());
    const expected = {
      ...definition,
      persona: 'Local',
      links: {
        instructions: { source: 'source', base: { prompt: '' } },
        communication: { source: 'source', base: { webNarration: false } },
        'model-delegation': {
          source: 'source',
          base: {
            defaultModel: null,
            subagentDefaults: { reviewer: { maxTurns: 3 } },
          },
        },
      },
    };
    const saved = restarted.get().agentRoster!.entries[id]!.definition;
    expect(saved).toStrictEqual(expected);
    expect(
      (await restarted.readAgentVersions(id)).history[0]?.definition,
    ).toStrictEqual(expected);
    expect(checkBlockPins(id, linked, restarted.get().agentRoster!)).toBe(true);
  });

  test('replicas compare both the full roster and history revision', async () => {
    const first = await load(store());
    const second = await load(store());
    const results = await Promise.all([
      first.commitAgentVersion(id, 0, { ...edit, draft }),
      second.commitAgentVersion(id, 0, { ...edit, draft }),
    ]);
    expect(results.sort()).toEqual([false, true]);
    const next = replace(first.get().agentRoster!, original.displayName);
    expect(await first.commitAgentVersion(id, undefined, edit, next)).toBe(
      true,
    );
    const revision = (await first.readAgentVersions(id)).revision;
    expect(
      await second.commitAgentVersion('different-agent', 0, { ...edit, draft }),
    ).toBe(false);
    expect(
      await second.commitAgentVersion(id, revision, { ...edit, draft }),
    ).toBe(false);
    expect((await first.readAgentVersions(id)).revision).toBe(revision);
    expect(await second.readAgentVersions('different-agent')).toEqual({
      revision: 0,
      history: [],
    });
  });

  test('keeps only the newest twenty entries without resetting revisions', async () => {
    const settings = await load(store());
    const next = replace(settings.get().agentRoster!, original.displayName);
    expect(await settings.commitAgentVersion(id, 0, edit, next)).toBe(true);
    for (let revision = 1; revision < 25; revision++) {
      expect(
        await settings.commitAgentVersion(id, revision, { ...edit, draft }),
      ).toBe(true);
    }
    const versions = await settings.readAgentVersions(id);
    expect(versions.revision).toBe(25);
    expect(versions.history.map(({ revision }) => revision)).toEqual(
      Array.from({ length: 20 }, (_, index) => 25 - index),
    );
  });
}

describe('memory agent versions', () => {
  let store: MemorySettingsStore;
  beforeEach(() => {
    store = new MemorySettingsStore(clock);
  });
  behavior(() => store);
});

describe('Postgres agent versions', () => {
  const database = withDatabase();
  const store = () => new PostgresSettingsStore(database().sql, clock);
  beforeEach(async () => {
    await database().sql`DELETE FROM mate_settings`;
  });
  behavior(store);

  test('invalid grants cannot trigger a second import', async () => {
    await database()
      .sql`INSERT INTO mate_settings (key,value,updated_at) VALUES ('personalGithub','null',0)`;
    await expect(store().readAll()).rejects.toThrow(
      'Invalid saved Personal chat GitHub access',
    );
  });

  test('rolls the roster back if history fails', async () => {
    const settings = await load(store());
    const sql = database().sql;
    const roster = settings.get().agentRoster!;
    const serialized = JSON.stringify(roster);
    await sql`UPDATE mate_settings SET value = ${serialized} WHERE key = 'agentRosterV4'`;
    const next = replace(roster, original.displayName);
    await sql`ALTER TABLE mate_settings ADD CONSTRAINT reject_history CHECK (key NOT LIKE 'agentVersions:%')`;
    try {
      await expect(
        settings.commitAgentVersion(id, 0, edit, next),
      ).rejects.toThrow('reject_history');
      const [saved] =
        await sql`SELECT value FROM mate_settings WHERE key = 'agentRosterV4'`;
      expect(saved.value).toBe(serialized);
      expect(settings.get().agentRoster).toEqual(roster);
      expect(await settings.readAgentVersions(id)).toEqual({
        revision: 0,
        history: [],
      });
    } finally {
      await sql`ALTER TABLE mate_settings DROP CONSTRAINT reject_history`;
    }
    expect(await settings.commitAgentVersion(id, 0, edit, next)).toBe(true);
    expect((await store().readAll()).agentRoster).toEqual(next);
  });
});

test('retired selections inherit without changing saved versions or losing roster concurrency checks', async () => {
  const store = new MemorySettingsStore(clock);
  const active = await load(store);
  const model = 'opencode-go/gpt-6-luna';
  const roster = replace(active.get().agentRoster!, 'Pinned');
  const entry = roster.entries[id]!;
  entry.capabilities.model = { spec: model, thinking: 'low' };
  entry.definition.defaultModel = model;
  entry.definition.subagentDefaults = {
    planner: { model, maxTurns: 5 },
    reviewer: { model: 'other/keep' },
  };
  entry.definition.specialists = {
    notes: { baseRole: 'planner', description: 'Notes', model },
  };
  entry.definition.links = {
    'model-delegation': { source: 'notes', base: { defaultModel: model } },
  };
  await active.set('agentRoster', roster);
  await active.set('titleModel', 'off');
  await active.set('voiceAssistantModel', model);
  await active.set('fallbackModel', model);
  expect(
    await active.commitAgentVersion(id, 0, {
      ...edit,
      draft: entry.definition,
    }),
  ).toBe(true);
  const settings = await load(store, true);
  expect(settings.get()).toMatchObject({
    titleModel: 'off',
    voiceAssistantModel: null,
    fallbackModel: null,
  });
  const live = settings.get().agentRoster!.entries[id]!;
  expect(live.capabilities.model).toBeNull();
  expect(live.definition.defaultModel).toBeUndefined();
  expect(live.definition.subagentDefaults).toEqual({
    planner: { maxTurns: 5 },
    reviewer: { model: 'other/keep' },
  });
  expect(live.definition.specialists?.notes?.model).toBeUndefined();
  expect(
    live.definition.links?.['model-delegation']?.base.defaultModel,
  ).toBeUndefined();
  const restored = (await settings.readAgentVersions(id)).history[0]!
    .definition;
  expect(restored).toEqual(live.definition);
  expect(
    await settings.commitAgentVersion(id, 2, { ...edit, draft: restored }),
  ).toBe(true);
  expect(
    (await active.readAgentVersions(id)).history[1]!.definition.defaultModel,
  ).toBe(model);
  expect(
    (await load(store)).get().agentRoster!.entries[id]!.definition.defaultModel,
  ).toBe(model);
  await active.set('agentRoster', replace(roster, 'Concurrent'));
  expect(
    await settings.commitAgentVersion(id, 3, { ...edit, draft: restored }),
  ).toBe(false);
  await active.set('titleModel', model);
  expect((await load(store, true)).get().titleModel).toBeNull();
});
