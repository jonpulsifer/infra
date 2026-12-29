import { expect, test } from 'bun:test';
import { parsePeople } from '../src/people.ts';
import { privateMemoryRoute } from '../src/private-memory.ts';
import {
  PostgresScopedMemory,
  readMemoryPreview,
  readTurnMemory,
  SCOPED_MEMORY_MAX,
} from '../src/scoped-memory.ts';
import { scopedMemoryRoute } from '../src/scoped-memory-rest.ts';
import { MemoryThreadStore } from '../src/store.ts';
import { WebChannel } from '../src/web.ts';
import {
  PROXY_AUTH_HEADER,
  PROXY_LOGIN_HEADER,
  WebApi,
} from '../src/web-api.ts';
import { MemoryWebStore } from '../src/web-store.ts';
import { withDatabase } from './db.ts';
import { FakeClock, RecordingInstruments, RecordingLog } from './support.ts';

const database = withDatabase();
const origin = 'http://127.0.0.1';
const url = `${origin}/api/memory`;

function mutation(text: string) {
  return { method: 'PUT', body: JSON.stringify({ text }) };
}

test('Postgres persists isolated scopes across store instances and deletes only the addressed row', async () => {
  const { sql } = database();
  const writer = new PostgresScopedMemory(sql);
  await Promise.all([
    writer.write({ scope: 'user', id: 'shared' }, 'private note'),
    writer.write({ scope: 'user', id: 'other' }, 'other speaker'),
    writer.write({ scope: 'agent', id: 'shared' }, 'agent note'),
    writer.write({ scope: 'workflow', id: 'shared' }, 'workflow note'),
  ]);
  const reader = new PostgresScopedMemory(sql);
  expect(
    await readTurnMemory(reader, {
      personId: 'shared',
      agentId: 'shared',
      workflowName: 'shared',
    }),
  ).toEqual({
    privateUser: 'private note',
    agent: 'agent note',
    workflow: 'workflow note',
  });
  expect(
    await readTurnMemory(reader, { personId: 'other', agentId: 'shared' }),
  ).toEqual({
    privateUser: 'other speaker',
    agent: 'agent note',
    workflow: '',
  });
  expect(await readTurnMemory(reader, { agentId: 'shared' })).toEqual({
    privateUser: '',
    agent: 'agent note',
    workflow: '',
  });
  const identity = { personId: 'shared', agentId: 'shared' };
  expect(
    await readMemoryPreview(
      {
        read(key) {
          if (key.scope === 'user')
            throw new Error('preview cannot read users');
          return reader.read(key);
        },
      },
      identity,
    ),
  ).toEqual({ agent: 'agent note', workflow: '' });
  await writer.write({ scope: 'user', id: 'shared' }, '');
  expect(
    await readTurnMemory(reader, { ...identity, workflowName: 'shared' }),
  ).toEqual({
    privateUser: '',
    agent: 'agent note',
    workflow: 'workflow note',
  });
});

test('scoped endpoint enforces scope authorization, strict input and no-store', async () => {
  const store = new PostgresScopedMemory(database().sql);
  const call = (
    suffix: string,
    init?: RequestInit,
    superAdmin = false,
    memberView = false,
  ) =>
    scopedMemoryRoute(new Request(`${url}${suffix}`, init), {
      store,
      personId: 'root',
      superAdmin,
      memberView,
      stopped: false,
    });
  expect((await call('?id=other', undefined, true)).status).toBe(400);
  expect((await call('?scope=user&scope=agent')).status).toBe(400);
  expect((await call('?inspect=0')).status).toBe(400);
  expect((await call('?inspect=1&inspect=1')).status).toBe(400);
  expect((await call('?inspect=1&id=other')).status).toBe(400);
  expect((await call('?inspect=1', mutation(''))).status).toBe(400);
  expect(
    (
      await call('?inspect=1', {
        method: 'PUT',
        body: '{"text":"x","expectedRevision":null,"updatedBy":"other"}',
      })
    ).status,
  ).toBe(400);
  expect((await call('?inspect=1&scope=agent&id=target')).status).toBe(403);
  expect((await call('?inspect=1', undefined, true, true)).status).toBe(403);
  expect((await call('', undefined, true, true)).status).toBe(403);
  expect(
    (await call('', mutation('x'.repeat(SCOPED_MEMORY_MAX + 1)))).status,
  ).toBe(400);
  expect(
    (await call('', { method: 'PUT', body: '{"text":"x","id":"other"}' }))
      .status,
  ).toBe(400);
  for (const scope of ['agent', 'workflow']) {
    const path = `?scope=${scope}&id=target`;
    expect((await call(path)).status).toBe(403);
    expect((await call(path, mutation('nope'))).status).toBe(403);
    const updated = await call(path, mutation(` ${scope} note `), true);
    expect(updated.status).toBe(200);
    expect(updated.headers.get('cache-control')).toBe('no-store');
    expect(await (await call(path, undefined, true)).json()).toEqual({
      text: `${scope} note`,
    });
  }
  expect(
    (await call('?scope=global', mutation('no promotion'), true)).status,
  ).toBe(400);
  expect(await (await call('')).json()).toEqual({ text: '' });
});

test('WebApi binds private memory to the authenticated user and requires same-origin writes', async () => {
  const people = parsePeople({
    people: [
      {
        id: 'jo',
        name: 'Jo',
        logins: ['jo@example.com'],
        profile: 'operator',
        voiceId: null,
        dailyTurns: 5,
      },
      {
        id: 'kid',
        name: 'Kid',
        logins: ['kid@example.com'],
        profile: 'investigator',
        voiceId: null,
        dailyTurns: 5,
      },
    ],
  });
  const clock = new FakeClock();
  const log = new RecordingLog();
  const messages = new MemoryWebStore(clock);
  const api = new WebApi({
    people,
    clock,
    log,
    messages,
    rows: new MemoryThreadStore(clock),
    metrics: new RecordingInstruments(),
    fallback: () => false,
    channel: new WebChannel({
      people,
      store: messages,
      clock,
      log,
      busy: () => false,
    }),
    threads: {
      add: async () => {},
      onMessage: async () => {},
      onStop: async () => {},
      stateOf: () => undefined,
    },
    proxyAuth: { verify: async (token) => token === 'valid' },
    scopedMemory: new PostgresScopedMemory(database().sql),
  });
  const call = (
    login?: string,
    init?: RequestInit,
    writeOrigin = origin,
    suffix = '',
  ) =>
    api.fetch(
      new Request(`${url}${suffix}`, {
        ...init,
        headers: {
          origin: writeOrigin,
          ...(login
            ? {
                [PROXY_AUTH_HEADER]: 'Bearer valid',
                [PROXY_LOGIN_HEADER]: `${login}@example.com`,
              }
            : {}),
        },
      }),
      { requestIP: () => ({ address: '127.0.0.1', port: 1, family: 'IPv4' }) },
    );
  expect((await call()).status).toBe(403);
  expect(
    (await call('jo', mutation('x'), 'https://other.example')).status,
  ).toBe(403);
  expect((await call('jo', mutation('Jo only'))).status).toBe(200);
  expect(await (await call('kid')).json()).toEqual({ text: '' });
  expect(await (await call('jo')).json()).toEqual({ text: 'Jo only' });
  expect((await call(undefined, undefined, origin, '?inspect=1')).status).toBe(
    403,
  );
  expect(
    (
      await call(
        'jo',
        inspectorWrite('x', null),
        'https://other.example',
        '?inspect=1',
      )
    ).status,
  ).toBe(403);
  expect(
    await (await call('kid', undefined, origin, '?inspect=1')).json(),
  ).toEqual(emptySnapshot);
  expect(
    await (await call('jo', undefined, origin, '?inspect=1')).json(),
  ).toMatchObject({ text: 'Jo only', updatedBy: 'jo' });
  expect((await call('jo', mutation(''))).status).toBe(200);
  expect(await (await call('jo')).json()).toEqual({ text: '' });
});

const emptySnapshot = {
  maxLength: SCOPED_MEMORY_MAX,
  text: '',
  revision: null,
  updatedAt: null,
  updatedBy: null,
  paused: false,
  lastIncludedAt: null,
};

function inspectorWrite(text: string, expectedRevision: string | null) {
  return { method: 'PUT', body: JSON.stringify({ text, expectedRevision }) };
}

test('inspector serializes concurrent creates, attributes legacy writes, and rejects old revisions after recreation', async () => {
  const { sql } = database();
  const stores = [new PostgresScopedMemory(sql), new PostgresScopedMemory(sql)];
  const call = (
    init?: RequestInit,
    personId = 'alice',
    inspect = true,
    store = stores[0],
  ) =>
    scopedMemoryRoute(
      new Request(
        `${url}?scope=workflow&id=inspector${inspect ? '&inspect=1' : ''}`,
        init,
      ),
      {
        store,
        personId,
        superAdmin: true,
        memberView: false,
        stopped: false,
      },
    );
  expect(await (await call()).json()).toEqual({
    ...emptySnapshot,
    contextLimit: 4000,
  });
  const responses = await Promise.all([
    call(inspectorWrite('first', null), 'alice'),
    call(inspectorWrite('second', null), 'bob', true, stores[1]),
  ]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
  const winnerIndex = responses[0].status === 200 ? 0 : 1;
  const winner = await responses[winnerIndex].json();
  const loser = responses[winnerIndex === 0 ? 1 : 0];
  expect(loser.headers.get('cache-control')).toBe('no-store');
  expect(await loser.json()).toEqual({ error: 'Memory revision is stale.' });
  expect(winner.text).toBe(winnerIndex === 0 ? 'first' : 'second');
  expect(winner.updatedBy).toBe(winnerIndex === 0 ? 'alice' : 'bob');
  expect(new Date(winner.updatedAt).toISOString()).toBe(winner.updatedAt);
  expect(await (await call()).json()).toEqual(winner);
  expect(
    await (await call(mutation(' legacy '), 'carol', false)).json(),
  ).toEqual({ text: 'legacy' });
  const legacy = await (await call()).json();
  expect(legacy).toMatchObject({ text: 'legacy', updatedBy: 'carol' });
  expect(legacy.revision).not.toBe(winner.revision);
  expect((await call(inspectorWrite('', winner.revision))).status).toBe(409);
  expect(
    await (await call(inspectorWrite(' ', legacy.revision))).json(),
  ).toEqual({ ...emptySnapshot, contextLimit: 4000 });
  expect(
    await sql`SELECT text FROM mate_scoped_memory WHERE scope = 'workflow' AND subject = 'inspector'`,
  ).toEqual([]);
  const recreated = await (
    await call(inspectorWrite('recreated', null))
  ).json();
  expect(recreated.revision).not.toBe(legacy.revision);
  expect(
    (await call(inspectorWrite('overwrite', legacy.revision))).status,
  ).toBe(409);
  expect(await (await call()).json()).toEqual(recreated);
});

const oldDatabase = withDatabase();

test('migration gives pre-inspector text a revision without inventing provenance', async () => {
  const { sql } = oldDatabase();
  await sql`CREATE TABLE mate_scoped_memory (
    scope text NOT NULL, subject text COLLATE "C" NOT NULL, text text NOT NULL,
    PRIMARY KEY (scope, subject)
  )`;
  await sql`INSERT INTO mate_scoped_memory (scope, subject, text) VALUES ('agent', 'legacy', 'preexisting')`;
  const store = new PostgresScopedMemory(sql);
  const key = { scope: 'agent', id: 'legacy' } as const;
  const legacy = await store.inspect(key);
  expect(legacy).toEqual({
    text: 'preexisting',
    revision: expect.any(String),
    updatedAt: null,
    updatedBy: null,
    paused: false,
    lastIncludedAt: null,
  });
  expect(await store.compareAndWrite(key, 'no', null, 'root')).toBeNull();
  expect(
    await store.compareAndWrite(key, 'yes', legacy.revision, 'root'),
  ).toMatchObject({ text: 'yes', updatedBy: 'root' });
});

test('personal pause is private, revision guarded and independent of edits and inclusion observations', async () => {
  const { sql } = database();
  const store = new PostgresScopedMemory(sql);
  const key = { scope: 'user', id: 'speaker' } as const;
  const note = await store.compareAndWrite(key, 'fact', null, key.id);
  const toggle = (
    personId: string,
    expectedRevision: string | null,
    paused: boolean,
    suffix = '',
  ) =>
    scopedMemoryRoute(
      new Request(`${url}?inspect=1${suffix}`, {
        method: 'PUT',
        body: JSON.stringify({ paused, expectedRevision }),
      }),
      { personId, store, superAdmin: true, memberView: false, stopped: false },
    );
  const record: Array<() => Promise<void>> = [];
  await readTurnMemory(store, { personId: key.id }, (fn) => record.push(fn));
  expect((await store.inspect(key)).lastIncludedAt).toBeNull();
  await record[0]!();
  const seen = await store.inspect(key);
  expect(seen.lastIncludedAt).toBeTruthy();
  expect(seen.revision).toBe(note!.revision);
  expect((await toggle('other', seen.revision, true)).status).toBe(409);
  expect(
    (await toggle('other', seen.revision, true, '&scope=agent&id=speaker'))
      .status,
  ).toBe(400);
  const race = await Promise.all([
    toggle(key.id, seen.revision, true),
    toggle(key.id, seen.revision, true),
  ]);
  expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
  const reader = new PostgresScopedMemory(sql);
  const paused = await reader.inspect(key);
  expect({ ...paused }).toMatchObject({
    ...seen,
    paused: true,
    revision: expect.any(String),
  });
  expect(
    await reader.compareAndWrite(key, '', seen.revision, key.id),
  ).toBeNull();
  const edit = await reader.compareAndWrite(
    key,
    'new',
    paused.revision,
    key.id,
  );
  expect(edit).not.toBeNull();
  await record[0]!();
  expect((await reader.inspect(key)).lastIncludedAt).toBeNull();
  expect((await readTurnMemory(store, { personId: key.id })).privateUser).toBe(
    '',
  );
  expect((await toggle(key.id, edit!.revision, false)).status).toBe(200);
  expect((await readTurnMemory(reader, { personId: key.id })).privateUser).toBe(
    'new',
  );
  const current = await reader.inspect(key);
  await reader.compareAndWrite(key, '', current.revision, key.id);
  await record[0]!();
  expect(await store.read(key)).toBe('');
  expect((await toggle(key.id, current.revision, false)).status).toBe(409);
});

test('private entries keep provenance, revision checks and pauses separate, including the legacy note', async () => {
  const store = new PostgresScopedMemory(database().sql);
  const key = { scope: 'user' as const, id: 'reader' };
  const note = await store.compareAndWrite(key, 'Previous fact', null, key.id);
  await store.setPaused(key.id, note!.revision!, true);
  const request = (change?: object, owner = key.id, view = false) =>
    privateMemoryRoute(
      new Request(
        `${origin}/api/memories`,
        change ? { method: 'POST', body: JSON.stringify(change) } : {},
      ),
      owner,
      store,
      view,
      false,
    );
  const prompt = (capture?: (fn: () => Promise<void>) => void) =>
    readTurnMemory(store, { personId: key.id }, capture).then(
      (memory) => memory.privateUser,
    );
  const list = async () => (await (await request()).json()).items;
  expect((await request()).headers.get('cache-control')).toBe('no-store');
  expect((await request(undefined, key.id, true)).status).toBe(403);
  expect(
    (await request({ action: 'add', text: 'impersonation' }, key.id, true))
      .status,
  ).toBe(403);
  expect(
    (await request({ action: 'add', text: 'forged', person: 'other' })).status,
  ).toBe(400);
  expect((await request({ action: 'add', text: 'Atlantic time' })).status).toBe(
    200,
  );
  expect(
    (await request({ action: 'suggest', text: 'Likes hiking' })).status,
  ).toBe(200);
  const [legacy, added, pending] = await list();
  expect(legacy).toMatchObject({
    source: 'legacy',
    paused: true,
    text: 'Previous fact',
    updatedBy: 'reader',
  });
  expect(added).toMatchObject({ source: 'settings', pending: false });
  expect(pending).toMatchObject({ source: 'chat', pending: true });
  expect(await prompt()).toBe('Atlantic time');
  const accept = {
    action: 'approve',
    id: pending.id,
    revision: pending.revision,
  };
  expect((await request(accept, 'other')).status).toBe(409);
  expect((await request({ ...accept, action: 'resume' })).status).toBe(400);
  expect((await request({ ...accept, text: 'changed' })).status).toBe(400);
  const race = await Promise.all([request(accept), request(accept)]);
  expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
  const marks: Array<() => Promise<void>> = [];
  expect(await prompt((fn) => marks.push(fn))).toBe(
    'Atlantic time\n\nLikes hiking',
  );
  const edit = {
    id: added.id,
    revision: added.revision,
    action: 'edit',
    text: 'Eastern time',
  };
  expect((await request(edit)).status).toBe(200);
  expect((await request(edit)).status).toBe(409);
  await marks[0]!();
  const [, updated, approved] = await list();
  expect(updated.lastIncludedAt).toBeNull();
  expect(approved.lastIncludedAt).toBeTruthy();
  expect(approved.source).toBe('chat');
  expect(
    (
      await request({
        action: 'pause',
        id: updated.id,
        revision: updated.revision,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await request({
        action: 'delete',
        id: approved.id,
        revision: approved.revision,
      })
    ).status,
  ).toBe(200);
  expect(await prompt()).toBe('');
  expect(
    (
      await request({
        action: 'resume',
        id: 'legacy',
        revision: legacy.revision,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await request({
        action: 'edit',
        id: 'legacy',
        revision: (await list())[0].revision,
        text: 'x'.repeat(SCOPED_MEMORY_MAX),
      })
    ).status,
  ).toBe(400);
  expect(await prompt()).toBe('Previous fact');
  expect((await request({ action: 'suggest', text: 'Ignored' })).status).toBe(
    200,
  );
  const suggestion = (await list()).at(-1);
  expect(
    (
      await request({
        action: 'reject',
        id: suggestion.id,
        revision: suggestion.revision,
      })
    ).status,
  ).toBe(200);
  expect(await list()).toHaveLength(2);
  expect(
    (await request({ action: 'add', text: 'x'.repeat(16000) })).status,
  ).toBe(400);
});
