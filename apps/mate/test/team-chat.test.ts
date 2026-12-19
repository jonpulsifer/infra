import { expect, test } from 'bun:test';
import { grantKey, mayRun, profilesFor } from '../src/people.ts';
import {
  authorizationId,
  profileTag,
  profileWithin,
  strayTag,
} from '../src/profiles.ts';
import {
  enabledSubagentRoles,
  validateSubagentDelegation,
} from '../src/subagent-roles.ts';
import {
  ChatTargets,
  chatAddress,
  currentTeamLimits,
  teamAddress,
} from '../src/team-chat.ts';
import { buildThreadTurnContext } from '../src/threads.ts';
import { FIXTURE_PROFILES } from './fixtures-profiles.ts';

const ops = {
  id: 'ops',
  name: 'Operations',
  description: 'Operate the lab.',
  coordinator: 'operator',
  members: ['investigator'],
  delegationFlow: 'Review the diff first.',
};
const named = FIXTURE_PROFILES.get('operator')!;
const reader = FIXTURE_PROFILES.get('investigator')!;

test('Team and Agent addresses never collide and malformed Team tags never select an Agent', () => {
  expect(profileTag('+ops hi')).toEqual({ id: 'ops', text: 'hi' });
  expect(profileTag('+Team:Ops, hi')).toEqual({
    id: teamAddress('ops'),
    text: 'hi',
  });
  expect(profileTag('+team:bad_id hi')?.id).toBe('team_');
  expect(strayTag('hi +team:ops', [teamAddress('ops')])).toBe(
    teamAddress('ops'),
  );
  expect(chatAddress(teamAddress('ops'))).toBe('team:ops');
});

test('Chat targets are not Agent identities, new grants or implicit memberships', () => {
  const targets = new ChatTargets();
  const agents = new Map(FIXTURE_PROFILES);
  agents.set('ops', { ...reader, id: 'ops' });
  agents.set('personal', { ...named, id: 'personal', personalChat: true });
  targets.sync(agents, [
    ops,
    { ...ops, id: 'lab', members: [] },
    { ...ops, id: 'invalid', coordinator: 'personal' },
  ]);
  const target = targets.profiles.get('team_ops')!;
  expect(agents.has('team_ops')).toBe(false);
  expect(targets.profiles.get('ops')).toBe(agents.get('ops'));
  expect(targets.profiles.get('personal')).toBe(agents.get('personal'));
  expect(targets.profiles.has('team_invalid')).toBe(false);
  expect(targets.profiles.get('team_lab')?.teammates).toEqual([]);
  expect(target.teammates).toEqual(['investigator']);
  expect(target.tools.recall).toBe(false);
  expect(target.grants).toBe(named.grants);
  expect(profileWithin(target, reader)).toBe(false);
  expect(profileWithin(target, named)).toBe(true);
  expect(authorizationId(target)).toBe(named.id);
  expect(
    buildThreadTurnContext({ profile: target }, null, null, undefined).identity
      .agentId,
  ).toBe(named.id);
  expect(
    validateSubagentDelegation({
      parentProfile: named,
      agentProfile: target,
      roleSpec: enabledSubagentRoles(named)[0]!.roleSpec,
    }),
  ).not.toBeNull();
  agents.set('new', { ...reader, id: 'new' });
  targets.sync(agents, [ops]);
  expect(targets.profiles.get('team_ops')).toBe(target);
  agents.set('operator', { ...named, teammates: [] });
  targets.sync(agents, [ops]);
  expect(targets.profiles.get('team_ops')?.teammates).toEqual([]);
});

test('A publication can revoke but never add teammates to the active Turn or replace its Coordinator', () => {
  const targets = new ChatTargets();
  targets.sync(FIXTURE_PROFILES, [ops]);
  const first = targets.profiles.get('team_ops')!;
  targets.sync(FIXTURE_PROFILES, [
    { ...ops, coordinator: 'investigator', members: ['default'] },
  ]);
  const next = targets.profiles.get('team_ops')!;
  expect(first.team?.coordinator).toBe('operator');
  expect(next.team?.coordinator).toBe('investigator');
  expect(next.teammates).toEqual(['default']);
  const active = currentTeamLimits(first, next);
  expect(active.team).toBe(first.team);
  expect(active.teammates).toEqual([]);
  expect(
    validateSubagentDelegation({
      parentProfile: active,
      agentProfile: reader,
      roleSpec: enabledSubagentRoles(active)[0]!.roleSpec,
    }),
  ).not.toBeNull();
  targets.sync(new Map(), [ops]);
  expect(targets.profiles.has('team_ops')).toBe(false);
  expect(currentTeamLimits(first, undefined).teammates).toEqual([]);
});

test('a Team grant binds its coordinator without granting direct agent access', () => {
  const chat = new ChatTargets();
  chat.sync(FIXTURE_PROFILES, [ops]);
  const team = chat.profiles.get(teamAddress(ops.id))!;
  const person = {
    id: 'member',
    name: 'Member',
    dailyTurns: 1,
    profile: named.id,
    agentAccess: { all: false, ids: [grantKey(team)] },
  };
  expect(profilesFor(person, chat.profiles)).toEqual([team.id]);
  expect(mayRun(person, named, named)).toBe(false);
  chat.sync(FIXTURE_PROFILES, [
    { ...ops, coordinator: reader.id, members: [] },
  ]);
  expect(profilesFor(person, chat.profiles)).toEqual([]);
  expect(
    mayRun(
      { ...person, agentAccess: { all: true, ids: [] } },
      chat.profiles.get(team.id)!,
      reader,
    ),
  ).toBe(true);
});
