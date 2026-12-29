import { beforeEach, expect, test } from 'bun:test';
import { threadKey } from '../src/channel.ts';
import { parsePeople } from '../src/people.ts';
import { RADIO_PROFILE, RADIO_TOOL, type Radio } from '../src/radio.ts';
import { PostgresMemberStore, PostgresThreadStore } from '../src/store.ts';
import { WebChannel, webRef } from '../src/web.ts';
import type { AdminControl } from '../src/web-admin.ts';
import {
  PROXY_AUTH_HEADER,
  PROXY_LOGIN_HEADER,
  WebApi,
} from '../src/web-api.ts';
import { AudioTakes, TAKE_LIMIT } from '../src/web-audio.ts';
import { MemoryWebStore } from '../src/web-store.ts';
import { withDatabase } from './db.ts';
import { FIXTURE_PROFILES } from './fixtures-profiles.ts';
import { silent } from './mp3-fixture.ts';
import { FakeClock, RecordingInstruments, RecordingLog } from './support.ts';

const database = withDatabase();
const origin = 'https://crew.kthx.dev';
const jo = 'jo@example.com';
const alias = 'alias@example.com';
const lee = 'lee@example.com';
const path = (id: string) => `/api/threads/${id}/audio`;
const upload = {
  method: 'POST',
  body: silent,
  headers: { 'content-type': 'audio/mpeg' },
};
const save = (saved: boolean) => ({
  method: 'PUT',
  body: JSON.stringify({ saved }),
});

beforeEach(async () => {
  await database().sql`DELETE FROM mate_threads`;
});

async function setup(radio?: Radio, admin?: AdminControl) {
  const { sql } = database();
  const clock = new FakeClock(1000);
  const log = new RecordingLog();
  const rows = new PostgresThreadStore(sql, clock);
  const members = new PostgresMemberStore(sql, clock);
  const audio = new AudioTakes(sql);
  const profiles = new Map(FIXTURE_PROFILES);
  profiles.set(RADIO_PROFILE, {
    ...profiles.get('operator')!,
    id: RADIO_PROFILE,
    radio: true,
  });
  const defaults = { profile: 'operator', voiceId: null, dailyTurns: 50 };
  const people = parsePeople(
    {
      people: [
        { ...defaults, id: 'jo', name: 'Jo', logins: [jo, alias] },
        { ...defaults, id: 'lee', name: 'Lee', logins: [lee] },
      ],
    },
    profiles,
    jo,
  );
  const messages = new MemoryWebStore(clock);
  const api = new WebApi({
    audio,
    radio,
    admin,
    rows,
    members,
    messages,
    clock,
    log,
    profiles,
    people,
    proxyAuth: { verify: async (token) => token === 'valid' },
    channel: new WebChannel({
      people,
      store: messages,
      clock,
      log,
      busy: () => false,
    }),
    threads: {
      stateOf: () => undefined,
      add: async () => {},
      onStop: async () => {},
      onMessage: async () => {
        throw Error('unexpected chat message');
      },
    },
    fallback: () => false,
    metrics: new RecordingInstruments(),
  });
  function call(url: string, init: RequestInit = {}, login = jo) {
    return api.fetch(
      new Request(origin + url, {
        ...init,
        headers: {
          origin,
          [PROXY_AUTH_HEADER]: 'Bearer valid',
          [PROXY_LOGIN_HEADER]: login,
          'content-type': 'application/json',
          ...init.headers,
        },
      }),
      { requestIP: () => ({ address: '127.0.0.1', port: 1, family: 'IPv4' }) },
    );
  }
  async function chat(person = 'jo', profile = 'operator') {
    const id = crypto.randomUUID();
    await rows.create(webRef(id), profile, person);
    return { url: path(id), key: threadKey(webRef(id)) };
  }
  return {
    call,
    rows,
    members,
    audio,
    chat,
    ...(await chat('jo', radio ? RADIO_PROFILE : 'operator')),
  };
}

test('private MP3s support full and single-range reads only', async () => {
  const { call, url } = await setup();
  expect(await (await call(`${url}?name=Take%201.mp3`, upload)).json()).toEqual(
    { ok: true },
  );
  const listing = await (await call(url)).json();
  expect(listing).toEqual({
    takes: [
      {
        id: expect.any(String),
        name: 'Take 1.mp3',
        bytes: silent.length,
        saved: false,
        agent: false,
      },
    ],
    library: [],
    proposal: null,
  });
  const take = `${url}/${listing.takes[0].id}`;
  const full = await call(take);
  expect(full.status).toBe(200);
  expect(full.headers.get('content-type')).toBe('audio/mpeg');
  expect(full.headers.get('cache-control')).toBe('private, no-store');
  expect(full.headers.get('x-content-type-options')).toBe('nosniff');
  expect(full.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  expect(full.headers.get('accept-ranges')).toBe('bytes');
  expect(Buffer.from(await full.arrayBuffer()).equals(silent)).toBe(true);
  const n = silent.length;
  for (const [range, start, end] of [
    ['bytes=0-3', 0, 3],
    ['bytes=-7', n - 7, n - 1],
    [`bytes=${n - 1}-`, n - 1, n - 1],
    ['bytes=2-99999', 2, n - 1],
  ] as const) {
    const part = await call(take, { headers: { range } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe(
      `bytes ${start}-${end}/${n}`,
    );
    expect(part.headers.get('content-length')).toBe(String(end - start + 1));
    expect(
      Buffer.from(await part.arrayBuffer()).equals(
        silent.subarray(start, end + 1),
      ),
    ).toBe(true);
  }
  for (const range of [
    'bytes=-0',
    'bytes=-',
    `bytes=${n}-`,
    'bytes=8-2',
    'bytes=1-3,6-8',
    'bytes=0-9007199254740992',
    'items=1-3',
  ]) {
    const response = await call(take, { headers: { range } });
    expect(response.status).toBe(416);
    expect(response.headers.get('content-range')).toBe(`bytes */${n}`);
  }
});

test('the server distinguishes agent attachments from uploads with the same name', async () => {
  const { call, url, audio, key } = await setup();
  const name = 'take.mp3';
  expect((await call(`${url}?agent=true&name=${name}`, upload)).status).toBe(
    200,
  );
  const {
    takes: [uploadTake],
  } = await (await call(url)).json();
  expect(uploadTake).toMatchObject({ name, agent: false });
  expect(
    await audio.add({ owner: 'jo', thread: key }, name, silent, 'agent'),
  ).toBe('ok');
  const { takes } = await (await call(url)).json();
  expect(takes).toHaveLength(2);
  expect(takes).toContainEqual(uploadTake);
  expect(takes).toContainEqual(expect.objectContaining({ name, agent: true }));
});

test('only the owner can save, unsave across private chats and delete locally', async () => {
  const { call, url, chat, rows, key } = await setup();
  const other = await chat();
  const theirs = await chat('lee');
  await call(`${url}?name=Local.mp3`, upload);
  const {
    takes: [take],
  } = await (await call(url)).json();
  const local = `${url}/${take.id}`;
  const remote = `${other.url}/${take.id}`;
  expect((await call(remote)).status).toBe(404);
  expect((await call(remote, save(true))).status).toBe(404);
  expect((await call(local, save(true))).status).toBe(200);
  expect((await call(local, { method: 'DELETE' })).status).toBe(404);
  expect(await (await call(other.url)).json()).toEqual({
    takes: [],
    library: [{ ...take, saved: true }],
    proposal: null,
  });
  expect((await call(remote)).status).toBe(200);
  expect((await call(local, {}, lee)).status).toBe(404);
  expect((await call(local, {}, alias)).status).toBe(404);
  expect((await call(`${theirs.url}/${take.id}`, {}, lee)).status).toBe(404);
  expect(
    (await call(`${theirs.url}/${take.id}`, save(false), lee)).status,
  ).toBe(404);
  expect((await call(theirs.url, {}, lee)).status).toBe(200);
  expect((await call(remote, save(false))).status).toBe(200);
  expect((await call(remote, { method: 'DELETE' })).status).toBe(404);
  expect((await call(local, { method: 'DELETE' })).status).toBe(200);
  expect((await call(local)).status).toBe(404);
  await call(`${url}?name=Another.mp3`, upload);
  const {
    takes: [next],
  } = await (await call(url)).json();
  await call(`${url}/${next.id}`, save(true));
  await rows.delete(key);
  expect((await (await call(other.url)).json()).library).toEqual([]);
});

test('member, shared, archived and automation threads refuse web and tool uploads', async () => {
  const { url, call, rows, members, audio, key } = await setup();
  async function denied() {
    expect((await call(url)).status).toBe(404);
    expect((await call(`${url}?name=test.mp3`, upload)).status).toBe(404);
    expect(
      await audio.add(
        { owner: 'jo', thread: key },
        'test.mp3',
        silent,
        'agent',
      ),
    ).toBe('inactive');
  }
  await members.upsert({
    threadKey: key,
    personId: 'lee',
    addedBy: 'jo',
    role: 'editor',
  });
  await denied();
  expect((await call(url, {}, lee)).status).toBe(404);
  await members.remove(key, 'lee');
  await rows.patch(key, { visibility: 'household' });
  await denied();
  await rows.patch(key, { visibility: 'private', archived: true });
  await denied();
  await database()
    .sql`UPDATE mate_threads SET archived=false, automation_id='job' WHERE key=${key}`;
  await denied();
});

test('invalid uploads and unauthenticated or cross-origin changes fail closed', async () => {
  const { url, call } = await setup();
  const post = `${url}?name=take.mp3`;
  expect((await call(url, {}, '')).status).toBe(403);
  expect(
    (await call(url, { headers: { 'x-mate-member-view': 'jo' } })).status,
  ).toBe(403);
  expect(
    (
      await call(post, {
        ...upload,
        headers: { ...upload.headers, origin: 'https://other.example' },
      })
    ).status,
  ).toBe(403);
  expect((await call(post, { method: 'POST', body: silent })).status).toBe(415);
  expect(
    (await call(post, { ...upload, body: Buffer.alloc(TAKE_LIMIT + 1) }))
      .status,
  ).toBe(413);
  expect(
    (await call(post, { ...upload, body: silent.subarray(0, 35) })).status,
  ).toBe(400);
  for (const name of [
    '../take.mp3',
    'take.wav',
    'a\nb.mp3',
    'https://example.com/x.mp3',
  ])
    expect(
      (await call(`${url}?name=${encodeURIComponent(name)}`, upload)).status,
    ).toBe(400);
  expect(
    (await call(`${url}/${crypto.randomUUID()}`, { method: 'PUT', body: '{}' }))
      .status,
  ).toBe(400);
  expect((await (await call(url)).json()).takes).toEqual([]);
});

test('concurrent writes in different chats share the last owner quota slot', async () => {
  const { audio, key, chat } = await setup();
  const other = await chat();
  await database().sql`INSERT INTO mate_audio_takes (id,owner,thread,name,audio)
    SELECT gen_random_uuid(),'jo',${key},'test.mp3',${silent} FROM generate_series(1,127)`;
  const results = await Promise.all(
    [key, other.key].map((thread) =>
      audio.add({ owner: 'jo', thread }, 'test.mp3', silent, 'agent'),
    ),
  );
  expect(results.sort()).toEqual(['full', 'ok']);
});

test('studio approval rechecks active grants, session and membership', async () => {
  let allowed = true;
  let recheck: (() => Promise<boolean>) | undefined;
  let destination: string | undefined;
  const id = crypto.randomUUID();
  const radio = {
    pending: async () => ({ id }),
    approve: async (
      _row: unknown,
      proposal: string,
      authorize: () => Promise<boolean>,
      target?: string,
    ) => {
      destination = target;
      if (proposal !== id) throw Error('Invalid or stale radio programming');
      recheck = authorize;
      return { revision: '1' };
    },
  } as unknown as Radio;
  const admin = {
    isAdmin: () => true,
    isSuperAdmin: () => true,
    canManageAgents: () => true,
    isScopedAgent: (profile: string) => profile === RADIO_PROFILE,
    scopedOptions: () => ({ tools: allowed ? [RADIO_TOOL] : [] }),
  } as unknown as AdminControl;
  const { url, call, members, key, rows } = await setup(radio, admin);
  const approve = (id: string) =>
    call(`${url}/approve`, { method: 'POST', body: JSON.stringify({ id }) });
  expect((await (await call(url)).json()).proposal).toEqual({ id });
  expect((await approve(crypto.randomUUID())).status).toBe(409);
  expect((await approve(id)).status).toBe(200);
  expect(destination).toBeUndefined();
  const household = {
    method: 'POST',
    body: JSON.stringify({ id, target: 'household' }),
  };
  expect((await call(`${url}/approve`, household, alias)).status).toBe(404);
  expect((await call(`${url}/approve`, household)).status).toBe(200);
  expect(destination).toBe('household');
  expect(await recheck!()).toBe(true);
  allowed = false;
  expect(await recheck!()).toBe(false);
  expect((await (await call(url)).json()).proposal).toBeNull();
  expect((await approve(id)).status).toBe(403);
  allowed = true;
  await members.upsert({
    threadKey: key,
    personId: 'lee',
    role: 'viewer',
    addedBy: 'jo',
  });
  expect(await recheck!()).toBe(false);
  await members.remove(key, 'lee');
  expect(await recheck!()).toBe(true);
  await rows.patch(key, { sessionId: crypto.randomUUID() });
  expect(await recheck!()).toBe(false);
});
