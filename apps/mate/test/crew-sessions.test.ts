import { expect, test } from 'bun:test';
import { CrewSessionRequest, CrewSessions } from '../src/crew-sessions.ts';
import { People } from '../src/people.ts';
import { withDatabase } from './db.ts';

const database = withDatabase();
const member = {
  id: 'member',
  name: 'Member',
  logins: ['member@example.test'] as const,
  profile: 'operator',
  voiceId: null,
  dailyTurns: 1,
};
const owner = {
  ...member,
  id: 'owner',
  name: 'Owner',
  logins: ['owner@example.test'],
  ownerLogin: 'owner@example.test',
};
const people = new People([member, owner]);
const scope = {
  issuer: 'https://idp.example.test',
  client: 'crew',
  host: 'crew.example.test',
};
const create = {
  ...scope,
  action: 'create' as const,
  personId: member.id,
  subject: 'userid:123',
  login: member.logins[0],
  digest: 'a'.repeat(64),
};
const resolve = { ...scope, action: 'resolve' as const, digest: create.digest };

test('keeps the binding across replicas, session expiry, role changes and logout', async () => {
  const { sql } = database();
  const first = new CrewSessions(sql);
  const second = new CrewSessions(sql);
  expect(CrewSessionRequest.safeParse(create).success).toBe(true);
  expect(CrewSessionRequest.safeParse({ ...create, subject: '' }).success).toBe(
    false,
  );
  expect(
    await first.handle({ ...create, login: 'unknown@example.test' }, people),
  ).toBeNull();
  expect(await first.handle(create, people)).toEqual({ created: true });
  const [session] =
    await sql`SELECT expires_at BETWEEN now() + interval '23 hours 59 minutes'
    AND now() + interval '24 hours' AS valid_lifetime
    FROM mate_crew_sessions WHERE digest=${create.digest}`;
  expect(session.valid_lifetime).toBe(true);
  expect(await second.handle(resolve, people)).toMatchObject({
    id: member.id,
    role: 'member',
  });
  expect(
    await second.handle(resolve, new People([{ ...member, admin: true }])),
  ).toMatchObject({ role: 'admin' });
  expect(await second.handle(resolve, new People([owner]))).toBeNull();
  expect(
    await second.handle(
      resolve,
      new People([{ ...member, id: 'replacement' }]),
    ),
  ).toBeNull();
  for (const change of [
    { client: 'different' },
    { host: 'other.example.test' },
    { issuer: 'https://different.example.test' },
  ]) {
    expect(await second.handle({ ...resolve, ...change }, people)).toBeNull();
  }
  expect(await second.handle({ ...resolve, action: 'revoke' }, people)).toEqual(
    { revoked: true },
  );
  expect(await first.handle(resolve, people)).toBeNull();
  expect(
    await first.handle({ ...create, subject: 'userid:124' }, people),
  ).toBeNull();
  expect(
    await first.handle(
      { ...create, personId: owner.id, login: owner.ownerLogin },
      people,
    ),
  ).toBeNull();
  expect(
    await first.handle(
      {
        ...create,
        subject: 'userid:124',
        personId: owner.id,
        login: owner.ownerLogin,
      },
      people,
    ),
  ).toEqual({ created: true });
  expect(await second.handle(resolve, people)).toMatchObject({
    id: 'owner',
    role: 'admin',
  });
  await sql`UPDATE mate_crew_sessions SET expires_at=now() WHERE digest=${resolve.digest}`;
  expect(await second.handle(resolve, people)).toBeNull();
});

test('only one subject can claim a person concurrently', async () => {
  const store = new CrewSessions(database().sql);
  const registry = new People([
    { ...member, id: 'another', logins: ['another@example.test'] },
  ]);
  const results = await Promise.all(
    ['b', 'c'].map((value, index) =>
      store.handle(
        {
          ...create,
          login: 'another@example.test',
          personId: 'another',
          digest: value.repeat(64),
          subject: `userid:${200 + index}`,
        },
        registry,
      ),
    ),
  );
  expect(results.filter(Boolean)).toHaveLength(1);
});
