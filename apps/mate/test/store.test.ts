import { describe, expect, test } from 'bun:test';
import { CommitOutcomeUnknownError, migrate } from '@repo/pi-store-postgres';
import { SQL } from 'bun';
import type { ThreadRef } from '../src/channel.ts';
import { identityRevision, PostgresInstructions } from '../src/instructions.ts';
import { silentLog } from '../src/log.ts';
import {
  composeUrl,
  isStoreUnavailable,
  MemoryThreadStore,
  MIGRATIONS,
  migrateThreads,
  openDatabase,
  POOL_OPTIONS,
  PostgresMemberStore,
  PostgresThreadStore,
  PostgresTurnTraceStore,
  storeError,
} from '../src/store.ts';
import type { ThreadStore } from '../src/thread-store.ts';
import { withDatabase } from './db.ts';
import { stallingProxy } from './stall-proxy.ts';
import { FakeClock, RecordingInstruments, RecordingLog } from './support.ts';

const database = withDatabase();

let serial = 0;
function ref(): ThreadRef {
  serial += 1;
  return { channel: 'discord', chat: 'c1', thread: `t${serial}` };
}

function storeAt(clock: FakeClock) {
  return new PostgresThreadStore(database().sql, clock);
}

describe('the migrations', () => {
  test('run twice without harm, and race safely', async () => {
    const { sql } = database();
    await Promise.all([migrateThreads(sql), migrateThreads(sql)]);
    await migrate(sql);
    const [row] = await sql`SELECT count(*)::int AS n FROM mate_migrations`;
    expect(row.n).toBe(MIGRATIONS.length);
  });
  test('removes household notes without deleting ordinary messages', async () => {
    const { sql } = database();
    const thread = await storeAt(new FakeClock()).open(ref(), 'operator');
    await sql`INSERT INTO mate_web_messages (thread, role, author, text, created_at, kind)
      VALUES (${thread.key}, 'user', 'jo', 'private', 1, 'note'),
             (${thread.key}, 'user', 'jo', 'question', 2, 'prompt'),
             (${thread.key}, 'assistant', 'bot', 'answer', 3, NULL)`;
    const purge = MIGRATIONS.find(([version]) => version === 34)?.[1];
    if (!purge) throw new Error('missing household note migration');
    await sql.unsafe(purge);
    const rows =
      await sql`SELECT text FROM mate_web_messages WHERE thread = ${thread.key} ORDER BY id`;
    expect(rows.map((row: { text: string }) => row.text)).toEqual([
      'question',
      'answer',
    ]);
  });
  test('persists favourites independently of membership and removes them with the session', async () => {
    const { sql } = database();
    const thread = await storeAt(new FakeClock()).open(ref(), 'operator');
    const members = new PostgresMemberStore(sql);
    await members.setFavourite(thread.key, 'jo', true);
    await members.setFavourite(thread.key, 'jo', true);
    await members.setFavourite(thread.key, 'kid', true);
    await members.setFavourite(thread.key, 'kid', false);
    expect(
      await new PostgresMemberStore(sql).favouritesForPerson('jo'),
    ).toEqual(new Set([thread.key]));
    expect(await members.listForThread(thread.key)).toEqual([]);
    expect(await members.favouritesForPerson('kid')).toEqual(new Set());
    await sql`DELETE FROM mate_threads WHERE key = ${thread.key}`;
    expect(await members.favouritesForPerson('jo')).toEqual(new Set());
  });

  test('retires pre-claim workspace bindings while preserving sessions and reset reasons', async () => {
    const store = storeAt(new FakeClock());
    const legacy = await store.open(ref(), 'operator');
    const spare = await store.open(ref(), 'operator');
    const current = await store.open(ref(), 'operator');
    const idle = await store.open(ref(), 'operator');
    await store.patch(legacy.key, {
      sandbox: 'mate-123456789012345678',
      turns: 4,
      sessionId: `${legacy.key}~2`,
    });
    await store.patch(spare.key, {
      sandbox: 'mate-spare-abc',
      workspaceReset: 'preempted',
    });
    await store.patch(current.key, { sandbox: 'crew-123456789012345678' });
    const migration = MIGRATIONS.find(([version]) => version === 25)?.[1];
    if (!migration) throw new Error('missing worker claim migration');
    await database().sql.unsafe(migration);
    await database().sql.unsafe(migration);
    expect(await store.get(legacy.key)).toEqual({
      ...legacy,
      turns: 4,
      sessionId: `${legacy.key}~2`,
      sandbox: null,
      workspaceReset: 'lost',
    });
    expect(await store.get(spare.key)).toEqual({
      ...spare,
      sandbox: null,
      workspaceReset: 'preempted',
    });
    expect(await store.get(current.key)).toEqual({
      ...current,
      sandbox: 'crew-123456789012345678',
    });
    expect(await store.get(idle.key)).toEqual(idle);
  });
});

test('platform trace history reopens Team replies and legacy step arrays together', async () => {
  const { sql } = database();
  const { key } = await storeAt(new FakeClock()).open(ref(), 'team_bridge');
  const store = new PostgresTurnTraceStore(sql);
  const trace = {
    thread: key,
    steps: ['Looking'],
    tools: [],
    outcome: 'done' as const,
    sandbox: null,
  };
  const author = { authorName: 'Skipper', authorId: 'captain' };
  await store.save({ ...trace, messageId: 'old' });
  await store.save({ ...trace, messageId: 'team', author });
  const page = await new PostgresTurnTraceStore(sql).forMessages(key, [
    'old',
    'team',
  ]);
  expect(page.get('old')).toMatchObject(trace);
  expect(page.get('old')?.author).toBeUndefined();
  expect(page.get('team')).toMatchObject({ ...trace, author });
});

test('instructions persist across store instances and clear independently', async () => {
  const { sql } = database();
  const store = new PostgresInstructions(sql);
  await store.write('anna', 'Use Atlantic time.');
  await store.write('jo', 'Keep replies short.');
  await store.write('anna', 'Lead with the result.');
  const reopened = new PostgresInstructions(sql);
  expect(await reopened.read('anna')).toBe('Lead with the result.');
  await reopened.write('anna', '');
  expect(await store.read('anna')).toBe('');
  expect(await store.read('jo')).toBe('Keep replies short.');
});

describe('a thread row', () => {
  test('a web prompt moves from the stored FIFO to the turn mark in one patch', async () => {
    const store = storeAt(new FakeClock());
    const row = await store.open(
      { channel: 'web', chat: 'web', thread: 'queue-roundtrip' },
      'operator',
      'u1',
    );
    const item = {
      sessionId: row.sessionId,
      authorId: 'u1',
      text: 'next',
      raw: 'next',
      asked: null,
      message: { chat: 'web', id: 'm2' },
      model: 'custom',
      image: { type: 'image' as const, mimeType: 'image/png', data: 'cG5n' },
    };
    await store.patch(row.key, { queued: [item] });
    expect((await store.get(row.key))?.queued).toEqual([item]);
    const turn = {
      asker: item.authorId,
      message: item.message,
      startedAt: 100,
      resumes: 0,
    };
    await store.patch(row.key, { queued: [], turn });
    const active = await store.get(row.key);
    expect(active?.turn).toEqual(turn);
    expect(active?.queued?.length ?? 0).toBe(0);
  });
  test('assignment diagnostics report only the last owned web chat by chat activity', async () => {
    const clock = new FakeClock();
    const store = storeAt(clock);
    const person = 'chat-status';
    const web = (thread: string): ThreadRef => ({
      channel: 'web',
      chat: 'web',
      thread,
    });
    expect(await store.latestWebChatStatus(person)).toBeNull();
    await store.create(web('first-chat'), 'investigator', person);
    await clock.advance(10);
    await store.create(web('second-chat'), 'investigator', person);
    await clock.advance(10);
    await store.touchChat('web:first-chat');
    const at = new Date(clock.now()).toISOString();
    await clock.advance(10);
    await store.patch('web:second-chat', { turns: 2 });
    await store.open(ref(), 'investigator', person);
    await store.create(web('other-chat'), 'operator', 'other');
    await store.open(web('run'), 'operator', person, {
      id: 'run',
      title: 'private title',
    });
    expect(await store.latestWebChatStatus(person)).toEqual({
      at,
      state: 'closed',
      turns: 0,
      archived: false,
    });
  });

  test('keeps a scheduled session’s origin when it reopens', async () => {
    const store = storeAt(new FakeClock());
    const thread: ThreadRef = {
      channel: 'web',
      chat: 'web',
      thread: 'scheduled',
    };
    const automation = {
      id: 'weekly-notes',
      slug: 'weekly-notes',
      title: 'Weekly notes',
      githubPolicy: { mode: 'none' as const, repos: [] },
      enginePolicy: { role: 'viewer' as const, allowedCommands: ['listApps'] },
      siteAccess: { allowedSites: ['notes'], maxRole: 'viewer' as const },
    };
    await store.open(thread, 'investigator', 'jo', automation);
    const reopened = await store.open(thread, 'investigator', 'jo');
    expect(reopened).toMatchObject({
      automationId: 'weekly-notes',
      automationSlug: 'weekly-notes',
      automationOrigin: automation,
      profile: 'investigator',
      person: 'jo',
      topic: { title: 'Weekly notes' },
    });
  });

  test('stores topics as objects and repairs previously encoded strings without touching recency', async () => {
    const clock = new FakeClock();
    const store = storeAt(clock);
    const topic = {
      title: 'Sidebar topics',
      summary: 'Give each conversation a topic.',
    };
    const fresh = await store.open(ref(), 'operator');
    const old = await store.open(ref(), 'operator');
    await clock.advance(1_000);
    await store.setTopic(fresh.key, topic);
    const { sql } = database();
    await sql`UPDATE mate_threads SET topic = to_jsonb(${JSON.stringify(topic)}::text) WHERE key = ${old.key}`;
    const repair = MIGRATIONS.find(([version]) => version === 18)?.[1];
    if (!repair) throw new Error('missing topic repair migration');
    await sql.unsafe(repair);
    expect(await store.get(fresh.key)).toMatchObject({
      topic,
      updatedAt: fresh.updatedAt,
    });
    await store.rename(fresh.key, 'My title');
    await store.setTopic(fresh.key, topic);
    expect(await store.get(fresh.key)).toMatchObject({
      topic: { ...topic, title: 'My title' },
      updatedAt: fresh.updatedAt,
    });
    expect(await store.get(old.key)).toMatchObject({
      topic,
      updatedAt: old.updatedAt,
    });
  });

  test('opens with the key as its session, and reopens keeping what it had', async () => {
    const clock = new FakeClock();
    const store = storeAt(clock);
    const thread = ref();
    const row = await store.open(thread, 'operator');
    expect(row).toMatchObject({
      key: `discord:${thread.thread}`,
      ref: thread,
      state: 'open',
      sessionId: `discord:${thread.thread}`,
      quarantined: [],
      sandbox: null,
      workspaceReset: null,
      turns: 0,
      turn: null,
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    await store.patch(row.key, {
      state: 'closed',
      sessionId: `${row.key}~1`,
      quarantined: [row.key],
      turns: 7,
    });
    await clock.advance(1_000);
    const again = await store.open(thread, 'operator');
    expect(again).toMatchObject({
      state: 'open',
      sessionId: `${row.key}~1`,
      quarantined: [row.key],
      turns: 7,
      createdAt: row.createdAt,
      updatedAt: row.createdAt + 1_000,
    });
  });

  test('a patch writes only the columns it is given, and BIGINTs read back as numbers', async () => {
    const clock = new FakeClock();
    const store = storeAt(clock);
    const row = await store.open(ref(), 'operator');
    const turn = {
      asker: 'u1',
      message: { chat: 'c1', id: 'm1' },
      startedAt: 1_700_000_000_123,
      resumes: 1,
    };
    await store.patch(row.key, { turn, turns: 3 });
    await store.patch(row.key, { sandbox: 'mate-t', workspaceReset: 'quiet' });
    const read = await store.get(row.key);
    expect(read).toMatchObject({
      turn,
      turns: 3,
      sandbox: 'mate-t',
      workspaceReset: 'quiet',
    });
    expect(typeof read?.turn?.startedAt).toBe('number');
    expect(typeof read?.createdAt).toBe('number');
    await store.patch(row.key, { turn: null });
    expect(await store.get(row.key)).toMatchObject({
      turn: null,
      turns: 3,
      sandbox: 'mate-t',
    });
  });

  test('a Team turn keeps its Coordinator and permission fingerprint only until it settles', async () => {
    const clock = new FakeClock();
    const store = storeAt(clock);
    const row = await store.open(ref(), 'team_ops');
    const turn = {
      asker: 'u1',
      message: { chat: 'c1', id: 'm1' },
      startedAt: clock.now(),
      resumes: 0,
      team: {
        coordinator: { authorId: 'operator', authorName: 'Skipper' },
        permissionFingerprint: `v1:${'a'.repeat(64)}`,
      },
    };
    await store.patch(row.key, { turn });
    expect((await storeAt(clock).open(row.ref, row.profile)).turn).toEqual(
      turn,
    );
    await store.patch(row.key, { turn: null });
    const [cleared] = await database().sql`
      SELECT turn_coordinator_id, turn_coordinator_name, turn_permission_fingerprint
      FROM mate_threads WHERE key = ${row.key}`;
    expect(cleared).toEqual({
      turn_coordinator_id: null,
      turn_coordinator_name: null,
      turn_permission_fingerprint: null,
    });
  });

  test('lists by state and surface', async () => {
    const store = storeAt(new FakeClock());
    const open = await store.open(ref(), 'operator');
    const slack: ThreadRef = {
      channel: 'slack',
      chat: 'C1',
      thread: `1758300000.${++serial}`,
    };
    await store.open(slack, 'operator');
    const closed = await store.open(ref(), 'operator');
    await store.patch(closed.key, { state: 'closed' });
    const discordOpen = await store.list({ state: 'open', channel: 'discord' });
    expect(discordOpen.map((row) => row.key)).toContain(open.key);
    expect(discordOpen.map((row) => row.key)).not.toContain(closed.key);
    expect(
      (await store.list({ channel: 'slack' })).every(
        (row) => row.ref.channel === 'slack',
      ),
    ).toBe(true);
  });

  test('retention finds old closed rows and deletes one only while it is still closed and old', async () => {
    const clock = new FakeClock();
    const store = storeAt(clock);
    const old = await store.open(ref(), 'operator');
    await store.patch(old.key, { state: 'closed' });
    const reopened = await store.open(ref(), 'operator');
    await store.patch(reopened.key, { state: 'closed' });
    const stillOpen = await store.open(ref(), 'operator');
    await clock.advance(60_000);
    const recent = await store.open(ref(), 'operator');
    await store.patch(recent.key, { state: 'closed' });
    const before = clock.now();

    const found = await store.closedBefore(before, 100, ['operator']);
    const keys = found.map((row) => row.key);
    expect(keys).toContain(old.key);
    expect(keys).toContain(reopened.key);
    expect(keys).not.toContain(stillOpen.key);
    expect(keys).not.toContain(recent.key);

    await store.open(reopened.ref, 'operator');
    expect(await store.deleteClosed(reopened.key, before)).toBeUndefined();
    expect(await store.deleteClosed(recent.key, before)).toBeUndefined();
    expect((await store.deleteClosed(old.key, before))?.key).toBe(old.key);
    expect(await store.get(old.key)).toBeUndefined();
    expect(await store.get(reopened.key)).toBeDefined();
  });

  test('deletes', async () => {
    const store = storeAt(new FakeClock());
    const row = await store.open(ref(), 'operator');
    await store.delete(row.key);
    expect(await store.get(row.key)).toBeUndefined();
  });
});

const stores: [string, (clock: FakeClock) => ThreadStore][] = [
  ['postgres', storeAt],
  ['memory', (clock) => new MemoryThreadStore(clock)],
];

for (const [kind, storeOf] of stores) {
  describe(`profiles in the ${kind} store`, () => {
    test('a row keeps the profile it was born with', async () => {
      const store = storeOf(new FakeClock());
      const thread = ref();
      const row = await store.open(thread, 'investigator');
      expect(row.profile).toBe('investigator');
      await store.patch(row.key, { state: 'closed' });
      const again = await store.open(thread, 'operator');
      expect(again).toMatchObject({ state: 'open', profile: 'investigator' });
      expect((await store.get(row.key))?.profile).toBe('investigator');
    });

    test('an automation pins its model when its thread is opened', async () => {
      const store = storeOf(new FakeClock());
      const thread = { ...ref(), channel: 'web' as const };
      const model = 'aperture/gpt-6-luna';
      const origin = { id: 'schedule', title: 'Notes' };
      const row = await store.open(thread, 'investigator', 'jo', {
        ...origin,
        model,
      });
      expect(row).toMatchObject({ automationId: origin.id, model });
      const reopened = await store.open(thread, 'investigator', 'jo', origin);
      expect(reopened.model).toBe(model);
    });

    test('a daily cap grants its turns and then refuses, apart for each profile and day', async () => {
      const store = storeOf(new FakeClock());
      const profile = `p${++serial}`;
      expect(await store.claimTurn(profile, '2026-10-01', 2)).toBe(true);
      expect(await store.claimTurn(profile, '2026-10-01', 2)).toBe(true);
      expect(await store.claimTurn(profile, '2026-10-01', 2)).toBe(false);
      expect(await store.claimTurn(profile, '2026-10-02', 2)).toBe(true);
      expect(await store.claimTurn(`${profile}-b`, '2026-10-01', 2)).toBe(true);
    });

    test('claims racing at the cap grant exactly the cap', async () => {
      const store = storeOf(new FakeClock());
      const profile = `p${++serial}`;
      const granted = await Promise.all(
        Array.from({ length: 10 }, () =>
          store.claimTurn(profile, '2026-10-01', 3),
        ),
      );
      expect(granted.filter(Boolean)).toHaveLength(3);
    });

    test('retention finds closed rows of the profiles it is given only', async () => {
      const clock = new FakeClock();
      const store = storeOf(clock);
      const opened = await Promise.all(
        ['operator', 'custodian', 'investigator'].map((profile) =>
          store.open(ref(), profile),
        ),
      );
      for (const row of opened) {
        await store.patch(row.key, { state: 'closed' });
      }
      await clock.advance(1_000);
      const keys = (
        await store.closedBefore(clock.now(), 100, ['operator', 'custodian'])
      ).map((row) => row.key);
      expect(opened.map((row) => keys.includes(row.key))).toEqual([
        true,
        true,
        false,
      ]);
      expect(await store.closedBefore(clock.now(), 100, [])).toEqual([]);
    });
  });
}

for (const [kind, storeOf] of stores) {
  describe(`people in the ${kind} store`, () => {
    const web = (): ThreadRef => ({
      channel: 'web',
      chat: 'web',
      thread: crypto.randomUUID(),
    });

    test('idle archive ignores maintenance and gives restores a fresh window', async () => {
      const clock = new FakeClock();
      const store = storeOf(clock);
      const thread = web();
      const key = `web:${thread.thread}`;
      await store.create(thread, 'operator', 'jo');
      const start = clock.now();
      await clock.advance(10);
      await store.patch(key, { sandboxState: 'suspended' });
      await store.archiveIdleWeb(start - 1);
      expect((await store.get(key))?.archived).not.toBe(true);
      await store.archiveIdleWeb(start);
      expect(await store.touchChat(key)).toBe(false);
      expect((await store.get(key))?.archived).toBe(true);
      await store.patch(key, { archived: false });
      await store.archiveIdleWeb(start);
      expect(await store.touchChat(key)).toBe(true);
    });
    test('a web row is created closed under its person, who it keeps when it opens', async () => {
      const store = storeOf(new FakeClock());
      const thread = web();
      const person = `jo${++serial}`;
      expect(await store.create(thread, 'investigator', person)).toBe(true);
      expect(await store.create(thread, 'operator', 'kid')).toBe(false);
      const created = await store.get(`web:${thread.thread}`);
      expect(created).toMatchObject({
        state: 'closed',
        profile: 'investigator',
        person,
        turns: 0,
      });
      const opened = await store.open(thread, 'operator', 'kid');
      expect(opened).toMatchObject({
        state: 'open',
        profile: 'investigator',
        person,
      });
      expect((await store.open(ref(), 'operator')).person).toBeNull();
    });

    test("lists one person's web rows", async () => {
      const store = storeOf(new FakeClock());
      const person = `jo${++serial}`;
      const mine = [web(), web()];
      for (const thread of mine) await store.create(thread, 'operator', person);
      await store.create(web(), 'operator', `${person}-other`);
      const listed = await store.list({ channel: 'web', person });
      expect(listed.map((row) => row.ref.thread).sort()).toEqual(
        mine.map((thread) => thread.thread).sort(),
      );
    });

    test("a person's day grants its turns, counts them, and refuses past the cap", async () => {
      const store = storeOf(new FakeClock());
      const person = `jo${++serial}`;
      expect(await store.personTurns(person, '2026-10-01')).toBe(0);
      const granted = await Promise.all(
        Array.from({ length: 5 }, () =>
          store.claimPersonTurn(person, '2026-10-01', 3),
        ),
      );
      expect(granted.filter(Boolean)).toHaveLength(3);
      expect(await store.personTurns(person, '2026-10-01')).toBe(3);
      expect(await store.claimPersonTurn(person, '2026-10-02', 3)).toBe(true);
      expect(await store.claimPersonTurn(`${person}-b`, '2026-10-01', 0)).toBe(
        false,
      );
      expect(await store.claimTurn(person, '2026-10-01', 1)).toBe(true);
    });
  });
}

describe('a row from before profiles', () => {
  test('never assigns a profile or sweeps an unbound row', async () => {
    const clock = new FakeClock();
    const store = storeAt(clock);
    const thread = ref();
    const key = `discord:${thread.thread}`;
    await database().sql`
      INSERT INTO mate_threads (key, surface, channel_id, thread_id, state,
        session_id, created_at, updated_at)
      VALUES (${key}, 'discord', ${thread.chat}, ${thread.thread}, 'closed',
        ${key}, ${clock.now()}, ${clock.now()})
    `;
    expect((await store.get(key))?.profile).toBe('');
    await clock.advance(1_000);
    const swept = await store.closedBefore(clock.now(), 100, ['operator']);
    expect(swept.map((row) => row.key)).not.toContain(key);
    expect(
      (await store.closedBefore(clock.now(), 100, ['investigator'])).map(
        (row) => row.key,
      ),
    ).not.toContain(key);
    expect((await store.open(thread, 'investigator')).profile).toBe('');
  });
});

describe('the pool', () => {
  test('every connection carries the timeouts that bound an orphaned transaction', async () => {
    const sql = new SQL(database().url, POOL_OPTIONS);
    try {
      const show = async (name: string) =>
        (await sql.unsafe(`SHOW ${name}`))[0]?.[name];
      expect(await show('idle_in_transaction_session_timeout')).toBe('20s');
      expect(await show('lock_timeout')).toBe('30s');
      expect(await show('statement_timeout')).toBe('1min');
    } finally {
      await sql.close();
    }
  });

  test('always verifies the server against the CA, whatever the URL says', () => {
    const plain = composeUrl('postgresql://app:pw@mate-db-rw.mate:5432/app');
    expect(new URL(plain).searchParams.get('sslmode')).toBe('verify-full');
    const disabled = composeUrl(
      'postgresql://app:pw@mate-db-rw.mate:5432/app?sslmode=disable&application_name=mate',
    );
    const url = new URL(disabled);
    expect(url.searchParams.getAll('sslmode')).toEqual(['verify-full']);
    expect(url.searchParams.get('application_name')).toBe('mate');
    expect(url.password).toBe('pw');
  });

  test('without a URL or a CA the store stays down, and nothing throws', async () => {
    const log = new RecordingLog();
    const none = await openDatabase(
      { databaseUrl: null, databaseCaFile: '/nope' },
      log,
    );
    expect(none.up()).toBe(false);
    expect(none.sql).toBeNull();
    const noCa = await openDatabase(
      {
        databaseUrl: 'postgresql://app@127.0.0.1:1/app',
        databaseCaFile: '/does/not/exist/ca.crt',
      },
      log,
    );
    expect(noCa.up()).toBe(false);
    expect(log.entries.filter((entry) => entry.level === 'error')).toHaveLength(
      2,
    );
  });

  test('a server that stops answering mid-transaction fails it once the idle timeout passes', async () => {
    const proxy = stallingProxy(database().url);
    const sql = new SQL(proxy.url, { ...POOL_OPTIONS, idleTimeout: 1 });
    try {
      const started = performance.now();
      const error = await sql
        .begin(async (tx) => {
          await tx`SELECT 1`;
          proxy.freeze();
          await tx`SELECT 2`;
        })
        .then(
          () => null,
          (reason: unknown) => reason,
        );
      expect(performance.now() - started).toBeLessThan(3_000);
      expect(isStoreUnavailable(error)).toBe(true);
    } finally {
      proxy.stop();
      await sql.close({ timeout: 0 });
    }
  });

  test('closing gives up on queries still in flight after its bound', async () => {
    const silent = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: { open() {}, data() {} },
    });
    const ca = `${import.meta.dir}/../../../terraform/pki/certs/fml-root.pem`;
    const db = await openDatabase(
      {
        databaseUrl: `postgresql://app@127.0.0.1:${silent.port}/app`,
        databaseCaFile: ca,
      },
      silentLog,
      { clock: new FakeClock(), closeTimeoutS: 1 },
    );
    try {
      expect(db.sql).not.toBeNull();
      await Bun.sleep(100);
      const started = performance.now();
      await db.close();
      expect(performance.now() - started).toBeLessThan(2_500);
    } finally {
      silent.stop(true);
    }
  });

  test('an error with no message still says what to check', () => {
    expect(storeError(new Error('Connection refused'))).toBe(
      'Connection refused',
    );
    const tls = storeError(Object.assign(new Error(''), { errno: 0 }));
    expect(tls).toContain('TLS verification');
    expect(tls).toContain('DATABASE_URL host');
    expect(
      storeError(Object.assign(new Error(''), { code: 'ERR_X' })),
    ).toContain('(ERR_X)');
  });

  test('a store that cannot migrate retries until it can, and counts each failure', async () => {
    const clock = new FakeClock();
    const metrics = new RecordingInstruments();
    const ca = `${import.meta.dir}/../../../packages/mate-hands/README.md`;
    const db = await openDatabase(
      { databaseUrl: 'postgresql://app@127.0.0.1:1/app', databaseCaFile: ca },
      silentLog,
      { clock, metrics, retryMs: 1_000 },
    );
    for (let i = 0; i < 50 && metrics.storeFailures.length === 0; i += 1) {
      await Bun.sleep(20);
    }
    expect(db.up()).toBe(false);
    expect(metrics.storeFailures).toEqual(['migrate']);
    await db.close();
  });
});

describe('a store that cannot be reached', () => {
  const connection = (errno?: string, code?: string) =>
    Object.assign(new Error('boom'), { errno, code });
  const cases: [string, unknown, boolean][] = [
    ['connection failure (08006)', connection('08006'), true],
    ['admin shutdown (57P01)', connection('57P01'), true],
    ['cannot connect now (57P03)', connection('57P03'), true],
    ['too many connections (53300)', connection('53300'), true],
    [
      'Bun lost the connection',
      connection(undefined, 'ERR_POSTGRES_CONNECTION_CLOSED'),
      true,
    ],
    ['refused', connection(undefined, 'ECONNREFUSED'), true],
    [
      'a failure wrapping a lost connection',
      new Error('fault', { cause: connection('08006') }),
      true,
    ],
    ['a unique violation (23505)', connection('23505'), false],
    ['a query cancelled (57014)', connection('57014'), false],
    ['a plain error', new Error('nope'), false],
    [
      'a commit whose outcome is unknown',
      new CommitOutcomeUnknownError('s', 1, { seq: 2 }),
      false,
    ],
    ['nothing at all', undefined, false],
  ];
  for (const [name, error, unavailable] of cases) {
    test(`${name} → ${unavailable}`, () => {
      expect(isStoreUnavailable(error)).toBe(unavailable);
    });
  }

  test('as Bun reports a refused connection', async () => {
    const sql = new SQL('postgres://postgres@127.0.0.1:1/postgres', {
      max: 1,
      connectionTimeout: 2,
    });
    const error = await sql`SELECT 1`.then(
      () => null,
      (reason: unknown) => reason,
    );
    await sql.close();
    expect(error).not.toBeNull();
    expect(isStoreUnavailable(error)).toBe(true);
  });
});

async function setIdentity(
  store: PostgresInstructions,
  key: string | null,
  value: { name: string; soul: string },
) {
  const revision = identityRevision(await store.identity(key));
  expect(await store.saveIdentity(key, value, revision)).toBe(true);
}

test('personal agents copy the template once per stable ID, even on concurrent first use', async () => {
  const { sql } = database();
  const store = new PostgresInstructions(sql);
  const first = { name: 'Skipper', soul: '# Be brief' };
  await setIdentity(store, null, first);
  const copies = await Promise.all(
    Array.from({ length: 5 }, () => store.identity('stable-anna')),
  );
  expect(copies).toEqual(Array(5).fill(first));
  const second = { name: 'Piper', soul: 'Use examples' };
  await setIdentity(store, null, second);
  expect(await new PostgresInstructions(sql).identity('stable-anna')).toEqual(
    first,
  );
  expect(await store.identity('stable-jo')).toEqual(second);
  await setIdentity(store, 'stable-anna', { ...first, name: 'Buddy' });
  expect(await store.identity(null)).toEqual(second);
  expect(await store.identity('stable-jo')).toEqual(second);
});

test('legacy preferences join a private SOUL once and cannot return after editing', async () => {
  const { sql } = database();
  const store = new PostgresInstructions(sql);
  const custom = { name: 'North', soul: 'x'.repeat(8000) };
  await setIdentity(store, 'custom', custom);
  const note = 'y'.repeat(2000);
  await sql`INSERT INTO mate_instructions(person,text) VALUES ('custom',${note}),('new-person','Be brief')`;
  const copies = await Promise.all(
    Array.from({ length: 4 }, () => store.identity('custom')),
  );
  for (const copy of copies) {
    expect(copy.name).toBe(custom.name);
    expect(copy.soul.startsWith(custom.soul)).toBe(true);
    expect(copy.soul.split(note)).toHaveLength(2);
  }
  await setIdentity(store, 'custom', custom);
  expect(await new PostgresInstructions(sql).identity('custom')).toEqual(
    custom,
  );
  const template = await store.identity(null);
  expect((await store.identity('new-person')).soul).toContain('Be brief');
  await store.write('new-person', 'Use tables');
  expect((await store.identity('new-person')).soul).not.toContain('Be brief');
  await store.write('new-person', '');
  expect(await store.identity('new-person')).toEqual(template);
  expect(await store.identity(null)).toEqual(template);
});

test('legacy text already present stays once; a fresh save replaces migrated preferences', async () => {
  const { sql } = database();
  const store = new PostgresInstructions(sql);
  const value = { name: 'Finch', soul: '# Style\n\nUse examples.' };
  await setIdentity(store, 'overlap', value);
  await sql`INSERT INTO mate_instructions(person,text) VALUES ('overlap','Use examples.'),('direct','Old text')`;
  expect(await store.identity('overlap')).toEqual(value);
  await setIdentity(store, 'direct', value);
  expect(await store.identity('direct')).toEqual(value);
  const replacement = { ...value, soul: 'Give me the short version.' };
  await setIdentity(store, 'overlap', replacement);
  expect(await store.identity('overlap')).toEqual(replacement);
});

test('identity saves compare under lock, including Discord edits and concurrent template creation', async () => {
  const { sql } = database();
  const store = new PostgresInstructions(sql);
  for (const key of [null, 'member']) {
    const initial = await store.identity(key);
    const revision = identityRevision(initial);
    const results = await Promise.all(
      ['One', 'Two'].map((name) =>
        store.saveIdentity(key, { ...initial, name: name + key }, revision),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await store.identity(key)).name).toBe(
      (results[0] ? 'One' : 'Two') + key,
    );
  }
  const before = await store.identity('member');
  await store.write('member', 'Answer briefly');
  expect(
    await store.saveIdentity('member', before, identityRevision(before)),
  ).toBe(false);
  expect(await store.read('member')).toBe('Answer briefly');
});
