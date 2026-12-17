import { expect, test } from 'bun:test';
import { parsePeople } from '../src/people.ts';
import {
  PostgresScopedMemory,
  readMemoryPreview,
  readTurnMemory,
  SCOPED_MEMORY_MAX,
} from '../src/scoped-memory.ts';
import { scopedMemoryRoute } from '../src/scoped-memory-rest.ts';
import { MemoryThreadStore } from '../src/store.ts';
import { WebChannel } from '../src/web.ts';
import { LOGIN_HEADER, WebApi } from '../src/web-api.ts';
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
    trustedProxies: ['127.0.0.1/32'],
    scopedMemory: new PostgresScopedMemory(database().sql),
  });
  const call = (login?: string, init?: RequestInit, writeOrigin = origin) =>
    api.fetch(
      new Request(url, {
        ...init,
        headers: {
          origin: writeOrigin,
          ...(login ? { [LOGIN_HEADER]: `${login}@example.com` } : {}),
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
  expect((await call('jo', mutation(''))).status).toBe(200);
  expect(await (await call('jo')).json()).toEqual({ text: '' });
});
