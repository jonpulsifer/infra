import { expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { LEGACY_PROFILES } from '../src/agent-seeds.ts';
import type { Profile } from '../src/profiles.ts';
import { SCOPED_MEMORY_MAX } from '../src/scoped-memory.ts';
import { scopedMemoryRoute } from '../src/scoped-memory-rest.ts';
import { SUBAGENT_ROLE_IDS } from '../src/subagent-roles.ts';
import { type TeamDefinition, TeamRegistry, teamRoute } from '../src/teams.ts';

const definition: TeamDefinition = {
  id: 'ops',
  name: 'Operations',
  description: 'Read-only investigations',
  coordinator: 'lead',
  members: ['reader'],
  delegationFlow: 'Ask the reader to verify observations.',
};
const lead: Profile = { ...LEGACY_PROFILES.get('investigator')!, id: 'lead' };
const reader: Profile = { ...lead, id: 'reader' };
const empty = { text: '', revision: 0 };

async function setup(sql: SQL | null = null) {
  const roster = new Map(LEGACY_PROFILES);
  roster.set(lead.id, lead);
  roster.set(reader.id, reader);
  roster.set('personal', { ...lead, id: 'personal', personalChat: true });
  const publications: (readonly TeamDefinition[])[] = [];
  const registry = new TeamRegistry(sql, roster, () =>
    publications.push(registry.published()),
  );
  await registry.load();
  const call = async (
    path: string,
    method = 'GET',
    body?: unknown,
    superAdmin = false,
  ) => {
    const request = new Request(
      `https://example.invalid/api/admin/teams${path}`,
      {
        method,
        body: JSON.stringify(body),
      },
    );
    const response = await teamRoute(request, {
      registry,
      actor: superAdmin ? 'owner' : 'editor',
      superAdmin,
    });
    expect(response.headers.get('cache-control')).toBe('no-store');
    return response;
  };
  const save = (team = definition, expectedRevision = 0, kind = 'published') =>
    call(`/${team.id}`, 'PUT', { definition: team, expectedRevision, kind });
  const inspect = async () => {
    const response = await call('/ops/memory', 'GET', undefined, true);
    expect(response.status).toBe(200);
    return response.json();
  };
  const review = (id: string, expectedRevision = 0, decision = 'approve') =>
    call('/ops/memory', 'POST', { id, expectedRevision, decision }, true);
  return { registry, publications, roster, call, save, inspect, review };
}

test('preview has no side effects; drafts and publications share a revision but only publications change runtime', async () => {
  const { registry, publications, roster, call, save } = await setup();
  expect(
    await (await call('/ops/preview', 'POST', { definition })).json(),
  ).toEqual({ warnings: [] });
  expect(await (await call('')).json()).toEqual({
    teams: [],
    canReviewMemory: false,
  });
  const draft = await save(definition, 0, 'draft');
  expect(await draft.json()).toEqual({
    team: {
      id: 'ops',
      revision: 1,
      live: null,
      history: [
        {
          revision: 1,
          definition,
          kind: 'draft',
          actor: 'editor',
          at: expect.any(Number),
        },
      ],
    },
  });
  expect(registry.published()).toEqual([]);
  expect((await call('/ops/memory', 'GET', undefined, true)).status).toBe(404);
  await expect(
    registry.proposeMemory('ops', 'unpublished', 0, 'lead'),
  ).rejects.toThrow(/not found/);
  expect((await save()).status).toBe(409);
  expect((await save(definition, 1)).status).toBe(200);
  const replacement = {
    ...definition,
    coordinator: 'reader',
    members: ['lead'],
  };
  const edited = await save(replacement, 2, 'draft');
  const { team } = await edited.json();
  expect(team.live).toEqual(definition);
  expect(team.revision).toBe(3);
  expect(
    team.history.map(({ revision }: { revision: number }) => revision),
  ).toEqual([3, 2, 1]);
  roster.set('new-agent', { ...lead, id: 'new-agent' });
  await registry.load();
  expect(publications).toEqual([[definition]]);
  expect(registry.published()).toEqual([definition]);
  expect((await save(replacement, 3)).status).toBe(200);
  expect(publications).toEqual([[definition], [replacement]]);
  expect(registry.published()).toEqual([replacement]);
});

test('a fresh registry restores published state, drafts, and separate approved and pending memory from stored rows', async () => {
  const rows = new Map<string, string>();
  const query = (parts: TemplateStringsArray, ...args: string[]) => {
    const statement = parts.join('?').trim();
    if (statement.startsWith('INSERT INTO mate_team_state')) {
      const [scope, id, value] = args;
      rows.set(`${scope}:${id}`, value!);
    }
    if (statement.startsWith('SELECT id, value')) {
      const value = rows.get('configuration:ops');
      return value ? [{ id: 'ops', value }] : [];
    }
    if (statement.startsWith('SELECT value')) {
      const key = args.length === 1 ? `memory:${args[0]}` : args.join(':');
      const value = rows.get(key);
      return value ? [{ value }] : [];
    }
    return [];
  };
  const sql = Object.assign(query, {
    begin: (run: (tx: typeof query) => Promise<unknown>) => run(query),
  }) as unknown as SQL;
  const first = await setup(sql);
  await first.save();
  await first.save({ ...definition, name: 'Draft' }, 1, 'draft');
  await first.registry.proposeMemory('ops', 'approved note', 0, 'lead');
  const { proposals } = await first.inspect();
  await first.review(proposals[0].id);
  await first.registry.proposeMemory('ops', 'pending note', 1, 'lead');
  const second = await setup(sql);
  expect(second.registry.published()).toEqual([definition]);
  expect(await second.registry.list()).toEqual(await first.registry.list());
  expect(await second.inspect()).toEqual(await first.inspect());
  expect(await second.registry.readMemory('ops')).toEqual({
    text: 'approved note',
    revision: 1,
  });
  expect(rows.get('configuration:ops')).not.toContain('note');
  expect(rows.get('memory:ops')).not.toContain(definition.delegationFlow);
  expect((await second.save(definition, 2)).status).toBe(200);
  expect((await first.save(definition, 2)).status).toBe(409);
  rows.set('configuration:ops', rows.get('memory:ops')!);
  const listing = await first.call('');
  expect(listing.status).toBe(503);
  expect(await listing.text()).not.toContain('note');
});

test('an explicit empty list stays empty and drafts cannot displace the live Team when history rolls over', async () => {
  const { registry, roster, call, save } = await setup();
  const solo = { ...definition, members: [] };
  const preview = await call('/ops/preview', 'POST', { definition: solo });
  expect((await preview.json()).warnings).toHaveLength(1);
  expect((await save(solo)).status).toBe(200);
  roster.set('new-agent', { ...lead, id: 'new-agent' });
  for (let revision = 1; revision <= 20; revision++) {
    expect((await save(definition, revision, 'draft')).status).toBe(200);
  }
  const [team] = await registry.list();
  expect(team?.revision).toBe(21);
  expect(team?.history).toHaveLength(20);
  expect(team?.live).toEqual(solo);
  expect(registry.published()).toEqual([solo]);
});

test('only one editor writes the next revision, including creation', async () => {
  const { registry, save } = await setup();
  for (const revision of [0, 1]) {
    const results = await Promise.all([
      save(definition, revision),
      save({ ...definition, name: 'Alternative' }, revision),
    ]);
    expect(results.map((response) => response.status).sort()).toEqual([
      200, 409,
    ]);
    const [team] = await registry.list();
    expect(team?.revision).toBe(revision + 1);
  }
});

test('Team Builder requires matching IDs, bounded instructions and distinct, explicit named interactive agents', async () => {
  const { call } = await setup();
  for (const invalid of [
    { id: 'other' },
    { id: '1' },
    { name: ' ' },
    { description: 'a\0b' },
    { coordinator: 'responder' },
    { coordinator: 'personal' },
    { coordinator: 'unknown' },
    { members: undefined },
    { members: ['personal'] },
    { members: ['reader', 'reader'] },
    { members: ['lead'] },
    { members: ['dreamer'] },
    { members: ['unknown'] },
    { delegationFlow: 'x'.repeat(4001) },
    { grants: {} },
    { memory: 'no writes here' },
  ]) {
    const response = await call('/ops/preview', 'POST', {
      definition: { ...definition, ...invalid },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: expect.any(String) });
  }
  const input = { definition, expectedRevision: 0, kind: 'published' };
  for (const invalid of [
    { expectedRevision: -1 },
    { expectedRevision: '0' },
    { expectedRevision: 1.25 },
    { kind: 'restore' },
    { actor: 'other' },
  ]) {
    expect((await call('/ops', 'PUT', { ...input, ...invalid })).status).toBe(
      400,
    );
  }
  expect((await call('/Bad', 'PUT', input)).status).toBe(400);
  expect((await call('/ops', 'DELETE')).status).toBe(405);
  expect((await call('/ops', 'PUT')).status).toBe(400);
  expect((await call('?memory=1')).status).toBe(400);
});

test('publishing rechecks the live peer list, role availability and grants without changing agent settings', async () => {
  const { registry, roster, save } = await setup();
  expect((await save(definition, 0, 'draft')).status).toBe(200);
  roster.set('lead', { ...lead, teammates: [] });
  expect((await save(definition, 1)).status).toBe(400);
  expect(roster.get('lead')?.teammates).toEqual([]);
  roster.set('lead', {
    ...lead,
    disabledSubagentRoles: [...SUBAGENT_ROLE_IDS],
  });
  expect((await save(definition, 1)).status).toBe(400);
  roster.set('lead', { ...lead, tools: { ...lead.tools, subagents: false } });
  expect((await save(definition, 1)).status).toBe(400);
  roster.set('lead', { ...lead, teammates: ['reader'] });
  roster.set('reader', { ...reader, grants: { ...reader.grants, ssh: true } });
  expect((await save(definition, 1)).status).toBe(400);
  roster.set('reader', { ...reader, enginePolicy: { role: 'admin' } });
  expect((await save(definition, 1)).status).toBe(400);
  roster.delete('reader');
  expect((await save(definition, 1)).status).toBe(400);
  expect(registry.published()).toEqual([]);
  roster.set('reader', reader);
  expect((await save(definition, 1)).status).toBe(200);
});

test('only superadmins can inspect or review memory and proposals never reach published notes or configuration', async () => {
  const { registry, call, save, inspect } = await setup();
  await save();
  await registry.proposeMemory('ops', 'internal note', 0, 'lead');
  expect(await registry.readMemory('ops')).toEqual(empty);
  const pending = await inspect();
  expect(pending).toEqual({
    ...empty,
    proposals: [
      {
        id: expect.any(String),
        text: 'internal note',
        revision: 0,
        actor: 'lead',
        at: expect.any(Number),
      },
    ],
    history: [],
  });
  const decision = {
    id: pending.proposals[0].id,
    decision: 'approve',
    expectedRevision: 0,
  };
  const direct = await scopedMemoryRoute(
    new Request('https://example.invalid/api/memory?scope=team&id=ops', {
      method: 'PUT',
      body: JSON.stringify({ text: 'bypass' }),
    }),
    { personId: 'owner', superAdmin: true, memberView: false, stopped: false },
  );
  expect(direct.status).toBe(400);
  expect((await call('/ops/memory')).status).toBe(403);
  expect((await call('/ops/memory', 'POST', decision)).status).toBe(403);
  for (const invalid of [
    { text: 'replacement' },
    { decision: 'write' },
    { id: 'unknown' },
    { expectedRevision: null },
  ]) {
    expect(
      (await call('/ops/memory', 'POST', { ...decision, ...invalid }, true))
        .status,
    ).toBe(400);
  }
  expect(await inspect()).toEqual(pending);
  for (const superAdmin of [false, true]) {
    const listing = await (await call('', 'GET', undefined, superAdmin)).json();
    expect(listing.canReviewMemory).toBe(superAdmin);
    expect(JSON.stringify(listing)).not.toContain('internal note');
    expect(JSON.stringify(listing)).not.toContain(decision.id);
  }
  await expect(
    registry.proposeMemory('ops', 'x'.repeat(SCOPED_MEMORY_MAX + 1), 0, 'lead'),
  ).rejects.toThrow();
  await expect(
    registry.proposeMemory('ops', 'a\0b', 0, 'lead'),
  ).rejects.toThrow();
});

test('review compares proposal, Team and revision; only one concurrent approval can replace memory', async () => {
  const { registry, call, save, inspect, review } = await setup();
  await save();
  await save({ ...definition, id: 'other' });
  await Promise.all(
    ['one', 'two', 'three'].map((text) =>
      registry.proposeMemory('ops', text, 0, 'lead'),
    ),
  );
  const [first, second, third] = (await inspect()).proposals;
  expect(
    (
      await call(
        '/other/memory',
        'POST',
        { id: first.id, decision: 'approve', expectedRevision: 0 },
        true,
      )
    ).status,
  ).toBe(409);
  expect((await review(first.id, 1)).status).toBe(409);
  const rejected = await (await review(first.id, 0, 'reject')).json();
  expect(rejected).toEqual({
    ...empty,
    proposals: [second, third],
    history: [],
  });
  expect((await review(first.id)).status).toBe(409);
  const results = await Promise.all([review(second.id), review(third.id)]);
  expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
  const approved = await results.find((result) => result.ok)!.json();
  expect(approved).toEqual(await inspect());
  expect((await review(second.id, 1)).status).toBe(409);
  expect(approved.history).toEqual([
    {
      text: approved.text,
      revision: 1,
      actor: 'owner',
      at: expect.any(Number),
    },
  ]);
  expect(await registry.readMemory('ops')).toEqual({
    text: approved.text,
    revision: 1,
  });
  await expect(
    registry.proposeMemory('ops', 'stale', 0, 'lead'),
  ).rejects.toThrow(/stale/);
  expect(await registry.readMemory('other')).toEqual(empty);
  expect(await (await call('')).text()).not.toContain(approved.text);
});

test('memory replacement and blank removal have a history independent from coordinator changes and configuration restores', async () => {
  const { registry, save, inspect, review } = await setup();
  await save();
  for (const [revision, text] of [
    'first note',
    'replacement',
    '   ',
  ].entries()) {
    const previous = await registry.readMemory('ops');
    await registry.proposeMemory('ops', text, revision, 'lead');
    expect(await registry.readMemory('ops')).toEqual(previous);
    const proposal = (await inspect()).proposals[0];
    expect((await review(proposal.id, revision)).status).toBe(200);
    expect(await registry.readMemory('ops')).toEqual({
      text: text.trim(),
      revision: revision + 1,
    });
  }
  const state = await inspect();
  expect(state.history.map((item: { text: string }) => item.text)).toEqual([
    '',
    'replacement',
    'first note',
  ]);
  expect(
    (await save({ ...definition, coordinator: 'reader', members: ['lead'] }, 1))
      .status,
  ).toBe(200);
  expect((await save(definition, 2)).status).toBe(200);
  await registry.load();
  expect(await inspect()).toEqual(state);
});
