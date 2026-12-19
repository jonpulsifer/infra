import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LEGACY_PROFILES as PROFILES } from '../src/agent-seeds.ts';
import { ConfigError } from '../src/config.ts';
import {
  isAdmin,
  legacyGrants,
  mayRun,
  parsePeople,
  personalChatFor,
  profilesFor,
  readPeople,
} from '../src/people.ts';

const parseTestPeople = (raw: unknown) => parsePeople(raw, PROFILES);

const jo = {
  id: 'jo',
  name: 'Jo',
  logins: ['Jo@Example.com'],
  profile: 'operator',
  voiceId: null,
  dailyTurns: 200,
};
const kid = {
  id: 'kid',
  name: 'Kid',
  logins: ['kid@example.com', 'kid@github'],
  profile: 'investigator',
  voiceId: 'voice-1',
  dailyTurns: 20,
};

function refused(raw: unknown, message: string): void {
  const run = () => parseTestPeople(raw);
  expect(run).toThrow(ConfigError);
  expect(run).toThrow(message);
}

describe('the people registry', () => {
  test('finds a person by any of their logins, trimmed and in any case', () => {
    const people = parseTestPeople({ people: [jo, kid] });
    expect(people.signedIn('  jo@example.COM ')?.id).toBe('jo');
    expect(people.signedIn('kid@github')?.id).toBe('kid');
    expect(people.signedIn('stranger@example.com')).toBeUndefined();
    expect(people.get('kid')).toMatchObject({
      name: 'Kid',
      profile: 'investigator',
      voiceId: 'voice-1',
      dailyTurns: 20,
    });
    expect([...people.ids]).toEqual(['jo', 'kid']);
  });

  test('binds the owner independently of profile and never trusts an owner field from the registry', () => {
    const entries = { people: [jo, kid] };
    const people = parsePeople(entries, PROFILES, 'kid@example.com');
    expect(isAdmin(people.get('jo')!, people)).toBe(false);
    expect(isAdmin(people.get('kid')!, people)).toBe(true);
    expect(() => parsePeople(entries, PROFILES, 'unknown@example.com')).toThrow(
      'MATE_OWNER_LOGIN',
    );
    refused({ people: [{ ...jo, ownerLogin: 'jo@example.com' }] }, 'people.0');
  });

  test('runtime overrides replace the assigned profile until cleared', () => {
    const people = parseTestPeople({ people: [jo, kid] });
    people.applyProfileOverrides({ kid: 'operator', ghost: 'operator' });
    expect(people.get('kid')?.profile).toBe('operator');
    expect(people.signedIn('kid@github')?.profile).toBe('operator');
    expect(people.list().find((p) => p.id === 'kid')?.profile).toBe('operator');
    expect(people.get('jo')?.profile).toBe('operator');
    expect(people.registryProfileOf('kid')).toBe('investigator');
    expect(people.get('ghost')).toBeUndefined();
    people.applyProfileOverrides({});
    expect(people.get('kid')?.profile).toBe('investigator');
    expect(people.signedIn('kid@example.com')?.profile).toBe('investigator');
  });

  test('refuses a profile that is not interactive, naming the ones that are', () => {
    refused(
      { people: [{ ...jo, profile: 'responder' }] },
      'person jo names profile responder, which must be one of operator, investigator, default',
    );
    refused({ people: [{ ...jo, profile: 'nope' }] }, 'names profile nope');
  });

  test('refuses a repeated id, a shared login and Crew’s own id', () => {
    refused({ people: [jo, { ...kid, id: 'jo' }] }, 'person jo appears twice');
    refused(
      { people: [jo, { ...kid, logins: ['jo@example.com'] }] },
      'person kid shares a login with another person',
    );
    refused({ people: [{ ...jo, id: 'mate' }] }, "Crew's own id");
  });

  test('requires distinct, well-formed platform identities for archive ownership', () => {
    const people = parseTestPeople({
      people: [
        { ...jo, discordId: '308072071949320204', slackId: 'UAR78LSKC' },
      ],
    });
    expect(people.get('jo')).toMatchObject({
      discordId: '308072071949320204',
      slackId: 'UAR78LSKC',
    });
    refused({ people: [{ ...jo, discordId: 'not-a-snowflake' }] }, 'discordId');
    refused({ people: [{ ...jo, slackId: 'not-a-user' }] }, 'slackId');
    refused(
      {
        people: [
          { ...jo, slackId: 'UAR78LSKC' },
          { ...kid, slackId: 'UAR78LSKC' },
        ],
      },
      'shares a Slack id',
    );
    refused(
      {
        people: [
          { ...jo, discordId: '308072071949320204' },
          { ...kid, discordId: '308072071949320204' },
        ],
      },
      'shares a Discord id',
    );
  });

  test('refuses a malformed entry without echoing a login', () => {
    const run = () =>
      parseTestPeople({ people: [{ ...jo, logins: ['not a login'] }] });
    expect(run).toThrow('people.0.logins.0');
    expect(run).not.toThrow('not a login');
    refused({ people: [{ ...jo, extra: true }] }, 'people.0');
    refused({ people: [{ ...jo, id: 'Jo' }] }, 'people.0.id');
    refused({ people: [{ ...jo, dailyTurns: -1 }] }, 'people.0.dailyTurns');
    refused({ people: [{ ...jo, logins: [] }] }, 'people.0.logins');
    refused({ folks: [] }, 'MATE_PEOPLE_FILE');
  });

  test('offers a person their own profile first, then the narrower ones', () => {
    const people = parseTestPeople({ people: [jo, kid] });
    expect(profilesFor(people.get('jo') ?? jo, PROFILES)).toEqual([
      'operator',
      'investigator',
      'default',
      'builder',
    ]);
    expect(profilesFor(people.get('kid') ?? kid, PROFILES)).toEqual([
      'investigator',
      'default',
    ]);
  });

  test('resolves admin access from explicit flags, owner ids, or operator fallback', () => {
    const secondOp = {
      id: 'alex',
      name: 'Alex',
      logins: ['alex@example.com'],
      profile: 'operator',
      voiceId: null,
      dailyTurns: 100,
    };
    const explicit = parseTestPeople({
      people: [{ ...jo, admin: true }, secondOp, kid],
    });
    expect(isAdmin(explicit.get('jo') ?? jo, explicit)).toBe(true);
    expect(isAdmin(explicit.get('alex') ?? secondOp, explicit)).toBe(false);
    expect(isAdmin(explicit.get('kid') ?? kid, explicit)).toBe(false);

    const withOwnerIds = parseTestPeople({
      people: [{ ...jo, discordId: '308072071949320204' }, secondOp, kid],
    });
    const owners = { discord: new Set(['308072071949320204']) };
    expect(isAdmin(withOwnerIds.get('jo') ?? jo, withOwnerIds, owners)).toBe(
      true,
    );
    expect(
      isAdmin(withOwnerIds.get('alex') ?? secondOp, withOwnerIds, owners),
    ).toBe(false);

    const noExplicit = parseTestPeople({ people: [jo, kid] });
    expect(isAdmin(noExplicit.get('jo') ?? jo, noExplicit)).toBe(true);
    expect(isAdmin(noExplicit.get('kid') ?? kid, noExplicit)).toBe(false);
  });
});

describe('readPeople', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mate-people-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test('reads the file at boot', () => {
    const path = join(dir, 'people.json');
    writeFileSync(path, JSON.stringify({ people: [jo] }));
    expect(readPeople(path).get('jo')?.name).toBe('Jo');
  });

  test('refuses a missing or unparsable file', () => {
    expect(() => readPeople(join(dir, 'absent.json'))).toThrow(ConfigError);
    const path = join(dir, 'bad.json');
    writeFileSync(path, '{ people: ');
    expect(() => readPeople(path)).toThrow('is not JSON');
  });
});

test('agent access is explicit, revocable and independent of personal tools', () => {
  const people = parseTestPeople({ people: [kid] });
  const privileged = PROFILES.get('operator')!;
  const personal = { ...privileged, personalChat: true as const };
  const future = { ...privileged, id: 'future' };
  const profiles = new Map([
    ...PROFILES,
    ['operator', personal] as const,
    ['future', future] as const,
  ]);
  const set = (all: boolean, ids: string[]) => {
    people.applyAccess(new Map([[kid.id, { all, ids }]]));
    return people.get(kid.id)!;
  };
  const limited = set(false, []);
  expect(profilesFor(limited, profiles)).toEqual(['operator']);
  expect(personalChatFor(limited, profiles)?.tools.base).toEqual([]);
  expect(
    personalChatFor({ ...limited, profile: 'operator' }, profiles)?.grants
      .github,
  ).toBe(false);
  expect(
    personalChatFor({ ...limited, profile: 'retired' }, profiles)?.tools.mcp,
  ).toEqual([]);
  expect(mayRun(limited, personal, privileged, true)).toBe(false);
  expect(profilesFor(set(false, ['future']), profiles)).toEqual([
    'operator',
    'future',
  ]);
  expect(profilesFor(set(false, []), profiles)).not.toContain('future');
  const personalOnly = personalChatFor(set(false, [kid.profile]), profiles);
  expect(personalOnly?.tools.base).toEqual([]);
  expect(personalOnly?.authorizationId).not.toBe(kid.profile);
  expect(profilesFor(set(true, []), profiles)).toContain('future');
});

test('migration snapshots effective access and keeps job grants out of chat', () => {
  const people = parseTestPeople({ people: [jo, kid] });
  people.applyProfileOverrides({ jo: kid.profile });
  const profiles = new Map(PROFILES);
  const reader = profiles.get(kid.profile)!;
  const job = { ...reader, mode: 'job' as const, id: 'old-job' };
  profiles.set(job.id, job);
  const grants = legacyGrants(people, profiles);
  const old = profilesFor(people.get('jo')!, profiles);
  people.applyAccess(new Map([[jo.id, { all: false, ids: grants.jo! }]]));
  const member = { ...people.get('jo')!, admin: true };
  expect(mayRun({ ...member, admin: false }, job, reader, true)).toBe(false);
  expect(profilesFor(member, profiles).sort()).toEqual(old.sort());
  expect(mayRun(member, job, reader, true)).toBe(true);
  expect(mayRun(member, job, reader)).toBe(false);
  expect(mayRun(member, { ...job, mode: 'interactive' }, reader, true)).toBe(
    false,
  );
  expect(mayRun(member, { ...job, id: 'future-job' }, reader, true)).toBe(
    false,
  );
  expect(
    mayRun(
      member,
      { ...job, grants: profiles.get('operator')!.grants },
      reader,
      true,
    ),
  ).toBe(false);
});

test('access signals expire on a role or grant change, not a settings refresh', () => {
  const people = parseTestPeople({ people: [jo, kid] });
  const apply = (all: boolean, ids: string[]) =>
    people.applyAccess(new Map([[jo.id, { all, ids }]]));
  apply(true, ['a']);
  const owner = people.accessSignal(jo.id);
  const other = people.accessSignal(kid.id);
  apply(true, ['a']);
  expect(owner.aborted).toBe(false);
  apply(false, ['a']);
  expect(owner.aborted).toBe(true);
  const member = people.accessSignal(jo.id);
  expect(member.aborted).toBe(false);
  apply(false, []);
  expect(member.aborted).toBe(true);
  expect(other.aborted).toBe(false);
});
