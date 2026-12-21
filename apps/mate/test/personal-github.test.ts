import { expect, test } from 'bun:test';
import { AgentRegistry, initialRoster } from '../src/agents.ts';
import { readConfig } from '../src/config.ts';
import { parsePeople, personalChatFor } from '../src/people.ts';
import {
  personalGithubEligible,
  personalGithubView,
  seedPersonalGithub,
  withPersonalGithub,
} from '../src/personal-github.ts';
import { loadPromptSource } from '../src/profile.ts';
import { jobProfile } from '../src/profiles.ts';
import {
  SUBAGENT_ROLES,
  validateSubagentDelegation,
} from '../src/subagent-roles.ts';
import { threadProfile } from '../src/thread-access.ts';
import { RecordingLog } from './support.ts';

const checkout = 'org/app';
const config = readConfig({
  DISCORD_TOKEN: 'token',
  MATE_GUILD_ID: '1509024936717455381',
  MATE_ALLOWED_USER_IDS: '308072071949320204',
  MATE_ALLOWED_CHANNEL_IDS: '1509024937422356532',
  MATE_SANDBOX_IMAGE_FILE: '/unused',
  MATE_CHECKOUT_REPO: 'https://github.com/org/app',
  MATE_GITHUB_EXTRA_REPOS: 'extra',
  MATE_GITHUB_OPERATOR_ACTIONS_WRITE: 'true',
  MATE_GITHUB_APP_ID: '1',
});
const registry = new AgentRegistry([], config.githubApp);
registry.setDiscoveredRepositories(['org/new']);
registry.loadRoster(initialRoster());
const slot = registry.profiles.get('primary')!;
const existing = seedPersonalGithub('owner', slot, checkout, true);
const added = { repo: 'org/new', preset: 'triage' as const };
const updated = { ...existing, revision: 2, repos: [...existing.repos, added] };

test('migration uses effective configured defaults, not discovery, and respects the deployment ceilings', () => {
  expect(personalGithubEligible(slot)).toBe(true);
  expect(
    personalGithubEligible({ ...slot, githubPolicyIsDefault: false }),
  ).toBeFalsy();
  expect(
    personalGithubEligible({ ...slot, installationAuthority: false }),
  ).toBeFalsy();
  expect(existing).toMatchObject({
    revision: 1,
    checkoutActionsWrite: true,
    repos: [
      { repo: checkout, preset: 'contribute' },
      { repo: 'org/extra', preset: 'contribute' },
    ],
  });
  expect(
    seedPersonalGithub('owner', slot, checkout, true, ['org/extra']),
  ).toMatchObject({
    repos: [{ repo: 'org/extra', preset: 'contribute' }],
    checkoutActionsWrite: false,
  });
  expect(
    personalGithubView(updated, { ...config, githubAllowedRepos: ['org/new'] }),
  ).toMatchObject({ repos: [added], checkoutActionsWrite: false });
  expect(
    personalGithubView(updated, {
      ...config,
      sandbox: { ...config.sandbox, githubCheckoutActionsWrite: false },
    }),
  ).toMatchObject({ checkoutActionsWrite: false, actionsWriteAllowed: false });
  expect(
    personalGithubView(updated, {
      ...config,
      githubApp: { ...config.githubApp!, repo: 'different' },
    }),
  ).toMatchObject({ repos: [], checkoutActionsWrite: false });
});

test('an existing personal thread gets the current owner policy without changing the shared slot, other callers or schedules', async () => {
  const people = parsePeople(
    {
      people: ['owner', 'other'].map((id) => ({
        id,
        name: id,
        profile: slot.id,
        logins: [`${id}@example.test`],
        voiceId: null,
        dailyTurns: 1,
      })),
    },
    registry.profiles,
    'owner@example.test',
  );
  const apply = (saved: typeof existing, all = true) => {
    people.applyAccess(
      new Map([
        [
          'owner',
          { all, ids: [], personalGithub: personalGithubView(saved, config) },
        ],
        ['other', { all: true, ids: [] }],
      ]),
    );
    return personalChatFor(people.get('owner'), registry.profiles)!;
  };
  const prompts = await loadPromptSource({
    root: import.meta.dir,
    workspace: '/workspace',
    checkoutRef: 'main',
    configured: {
      github: true,
      vault: false,
      kube: { admin: false, reader: false },
    },
    log: new RecordingLog(),
  });
  const before = apply(existing);
  const active = apply(updated);
  expect(before).not.toBe(active);
  expect(personalChatFor(people.get('owner'), registry.profiles)).toBe(active);
  expect(threadProfile(slot, people.get('owner'), slot)).toBe(active);
  expect(active.githubPolicy?.repos).toContainEqual(added);
  expect(slot.githubPolicy?.repos).toEqual(existing.repos);
  expect(
    personalChatFor(people.get('other'), registry.profiles)?.githubPolicy,
  ).toBe(slot.githubPolicy);
  expect(
    threadProfile(slot, people.get('owner'), slot, {
      person: 'owner',
      automationId: 'schedule',
    })?.githubPolicy,
  ).toBe(slot.githubPolicy);
  const prompt = prompts.forProfile(before).compile!('web', undefined, active);
  expect(prompt).toContain('org/new (triage)');
  expect(prompt).toContain('GitHub Actions write is enabled only on org/app');
  const empty = apply({
    ...existing,
    revision: 3,
    repos: [],
    checkoutActionsWrite: false,
  });
  expect(empty.githubPolicy).toEqual({ mode: 'none', repos: [] });
  const revoked = prompts.forProfile(active).compile!('web', undefined, empty);
  expect(revoked).not.toContain('org/new');
  expect(revoked).not.toContain('You may merge');
  expect(revoked).toContain('No GitHub repository credentials');
  expect(apply(updated, false).grants.github).toBe(false);
});

test('personal additions cannot widen the worker boundary', () => {
  const parentProfile = withPersonalGithub(
    slot,
    personalGithubView(updated, config),
  );
  const roleSpec = SUBAGENT_ROLES.implementer;
  expect(
    validateSubagentDelegation({
      parentProfile,
      roleSpec,
      requestedIsolation: 'shared',
    }),
  ).toContain('isolation');
  const worker = jobProfile(parentProfile);
  expect(worker.githubPolicy?.repos.map((entry) => entry.repo)).toEqual([
    checkout,
    'org/extra',
  ]);
  expect(worker.personalCheckout?.actionsWrite).toBe(false);
  const agentProfile = {
    ...slot,
    personalChat: undefined,
    id: 'peer',
    githubPolicy: { mode: 'selected' as const, repos: [added] },
  };
  expect(
    validateSubagentDelegation({ parentProfile, roleSpec, agentProfile }),
  ).toContain('GitHub policy');
});
