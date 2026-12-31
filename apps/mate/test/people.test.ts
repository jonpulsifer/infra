import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigError } from '../src/config.ts';
import {
  isAdmin,
  mayRun,
  parsePeople,
  personalChatFor,
  profilesFor,
  readPeople,
} from '../src/people.ts';
import { FIXTURE_PROFILES as PROFILES } from './fixtures-profiles.ts';

const parseTestPeople = (raw: unknown) => parsePeople(raw, PROFILES);

const jo = {
  id: 'jo',
  name: 'Jo',
  logins: ['Jo@Example.com'],
  profile: 'operator',
  voiceId: null,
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
  test('accepts and discards valid legacy Slack IDs', () => {
    const people = parseTestPeople({ people: [{ ...jo, slackId: 'U123ABC' }] });
    expect(people.get('jo')?.id).toBe('jo');
    expect(people.get('jo')).not.toHaveProperty('slackId');
    expect(() =>
      parseTestPeople({ people: [{ ...jo, slackId: 'invalid' }] }),
    ).toThrow(ConfigError);
  });

  test('finds a person by any of their logins, trimmed and in any case', () => {
    const people = parseTestPeople({ people: [jo, kid] });
    expect(people.signedIn('  jo@example.COM ')?.id).toBe('jo');
    expect(people.signedIn('kid@github')?.id).toBe('kid');
    expect(people.signedIn('stranger@example.com')).toBeUndefined();
    expect(people.get('kid')).toMatchObject({
      name: 'Kid',
      profile: 'investigator',
      voiceId: 'voice-1',
    });
    expect(people.get('kid')).not.toHaveProperty('dailyTurns');
    expect([...people.ids]).toEqual(['jo', 'kid']);
  });

  test('binds the owner independently of profile and never trusts an owner field from the registry', () => {
    const entries = { people: [jo, kid] };
    const people = parsePeople(entries, PROFILES, 'kid@example.com');
    expect(isAdmin(people.get('jo')!)).toBe(false);
    expect(isAdmin(people.get('kid')!)).toBe(true);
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
      people: [{ ...jo, discordId: '308072071949320204' }],
    });
    expect(people.get('jo')).toMatchObject({
      discordId: '308072071949320204',
    });
    refused({ people: [{ ...jo, discordId: 'not-a-snowflake' }] }, 'discordId');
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

  test('requires explicit admin access regardless of channel identity or profile name', () => {
    const secondOp = {
      id: 'alex',
      name: 'Alex',
      logins: ['alex@example.com'],
      profile: 'operator',
      voiceId: null,
    };
    const explicit = parseTestPeople({
      people: [{ ...jo, admin: true }, secondOp, kid],
    });
    expect(isAdmin(explicit.get('jo') ?? jo)).toBe(true);
    expect(isAdmin(explicit.get('alex') ?? secondOp)).toBe(false);
    expect(isAdmin(explicit.get('kid') ?? kid)).toBe(false);

    const withOwnerIds = parseTestPeople({
      people: [{ ...jo, discordId: '308072071949320204' }, secondOp, kid],
    });
    expect(isAdmin(withOwnerIds.get('jo')!)).toBe(false);

    const noExplicit = parseTestPeople({ people: [jo, kid] });
    expect(isAdmin(noExplicit.get('jo') ?? jo)).toBe(false);
    expect(isAdmin(noExplicit.get('kid') ?? kid)).toBe(false);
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

test('signedIn auto-assigns member tier for pulsifer.ca logins and rejects unknown external domains', () => {
  const people = parseTestPeople({ people: [jo, kid] });
  const auto = people.signedIn('Alice.Smith@PULSIFER.CA');
  expect(auto).toMatchObject({
    id: 'alice-smith',
    name: 'Alice Smith',
    logins: ['alice.smith@pulsifer.ca'],
    profile: 'member',
    tier: 'member',
    voiceId: null,
  });
  expect(people.signedIn('alice.smith@pulsifer.ca')).toBe(auto);
  expect(people.get('alice-smith')).toBe(auto);
  expect(people.signedIn('stranger@gmail.com')).toBeUndefined();
  expect(people.signedIn('mate@pulsifer.ca')).toBeUndefined();

  const colliding = people.signedIn('jo@pulsifer.ca');
  expect(colliding).toMatchObject({
    id: 'jo-member',
    tier: 'member',
    profile: 'member',
  });

  const base = PROFILES.get('operator')!;
  const memberProfile = {
    ...base,
    id: 'member',
    grants: {
      kube: null,
      github: false,
      ssh: false,
      talos: false,
      kthxSites: true,
      switchboard: false,
      vault: true,
    },
  };
  expect(mayRun(auto!, memberProfile, memberProfile, true)).toBe(true);
  expect(
    mayRun(
      auto!,
      { ...memberProfile, grants: { ...memberProfile.grants, kube: 'reader' } },
      memberProfile,
      true,
    ),
  ).toBe(false);

  const persisted = new Map([
    ['operator', { ...base, personalChat: true as const }],
  ]);
  expect(profilesFor(auto!, persisted)).toEqual(['operator']);
  expect(personalChatFor(auto!, persisted)?.grants).toEqual(
    memberProfile.grants,
  );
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
