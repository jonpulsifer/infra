import { expect, test } from 'bun:test';
import {
  AgentRegistry,
  AgentRosterSchema,
  initialRoster,
  isScopedCeiling,
  scopedCapabilities,
} from '../src/agents.ts';
import { isDefaultSuperAdmin, resolvePrincipalLimits } from '../src/limits.ts';
import { parsePeople } from '../src/people.ts';
import { PostgresSettingsStore } from '../src/settings.ts';
import { MemoryThreadStore } from '../src/store.ts';
import { Threads, utcDay } from '../src/threads.ts';
import { withDatabase } from './db.ts';
import { FakeChannel } from './fake-channel.ts';
import { FIXTURE_PROFILES } from './fixtures-profiles.ts';
import { StubBrain } from './stub-brain.ts';
import {
  FakeClock,
  NOON_UTC,
  RecordingInstruments,
  RecordingLog,
  settle,
} from './support.ts';

const database = withDatabase();
const discordId = '999072071949320204';
const member = {
  id: 'member',
  name: 'Member',
  logins: ['member@example.test'],
  profile: 'operator',
  voiceId: null,
};

test('saved super-admin grants and revocations survive legacy quota data', async () => {
  const people = parsePeople(
    {
      people: [
        { ...member, dailyTurns: 0 },
        { ...member, id: 'owner', logins: ['owner@example.test'] },
        {
          ...member,
          id: 'staff',
          logins: ['staff@example.test'],
          superAdmin: true,
        },
        { ...member, id: 'guest', logins: ['guest@example.test'] },
      ],
    },
    undefined,
    'owner@example.test',
  );
  const owner = people.get('owner')!;
  const staff = people.get('staff')!;
  expect(isDefaultSuperAdmin(owner)).toBeTrue();
  expect(isDefaultSuperAdmin(staff)).toBeTrue();
  expect(isDefaultSuperAdmin(people.get('member')!)).toBeFalse();
  expect(resolvePrincipalLimits(staff).superAdmin).toBeTrue();

  const { sql } = database();
  const principalLimits = {
    member: { dailyTurns: 0, turnsPerThread: 1, superAdmin: true },
    owner: { superAdmin: false },
    staff: { unlimited: true, dailyTurns: null, superAdmin: false },
    guest: { unlimited: true, turnsPerThread: null },
  };
  const retired = {
    maxTurnsPerDay: 1,
    maxTurnsPerThread: 1,
    profileLimits: { operator: { turnsPerDay: 0 } },
    apertureBudget: { dailyUsd: 1, alertPercent: 80 },
    'aperture-spend:2026-01-01': { exhausted: true },
  };
  for (const [key, value] of Object.entries({
    ...retired,
    principalLimits,
    turnCap: 3,
    sandboxCap: 2,
  })) {
    await sql`INSERT INTO mate_settings (key,value,updated_at) VALUES (${key},${JSON.stringify(value)},0)`;
  }
  const saved = await new PostgresSettingsStore(sql).readAll();
  expect(saved).toEqual({ principalLimits, turnCap: 3, sandboxCap: 2 });
  const settings = { principalLimits: saved.principalLimits! };
  expect(resolvePrincipalLimits(owner, settings).superAdmin).toBeTrue();
  expect(resolvePrincipalLimits(staff, settings).superAdmin).toBeFalse();
  expect(
    resolvePrincipalLimits(people.get('member')!, settings).superAdmin,
  ).toBeTrue();
  expect(
    resolvePrincipalLimits(people.get('guest')!, settings).superAdmin,
  ).toBeFalse();
});

test('old roster budgets compile to execution timeouts only', () => {
  const roster = initialRoster();
  roster.entries.primary!.capabilities.budget = {
    turnMinutes: 5,
    turnsPerThread: 1,
    turnsPerDay: null,
  };
  const registry = new AgentRegistry([], null);
  registry.loadRoster(AgentRosterSchema.parse(roster));
  expect(registry.profiles.get('primary')?.budget).toEqual({ turnMinutes: 5 });
});

test('legacy roster entries retain their scoped access classification', () => {
  const restricted = scopedCapabilities();
  restricted.budget.turnsPerThread = 2;
  expect(isScopedCeiling(restricted)).toBeTrue();
  restricted.budget.turnsPerDay = 5;
  expect(isScopedCeiling(restricted)).toBeFalse();
});

test('a non-admin with a zero legacy allowance can exceed former thread and daily defaults', async () => {
  const people = parsePeople({
    people: [{ ...member, discordId, dailyTurns: 0 }],
  });
  const clock = new FakeClock(NOON_UTC);
  const metrics = new RecordingInstruments();
  const store = new MemoryThreadStore(clock);
  const brain = new StubBrain({ clock, script: () => [{ text: 'ok' }] });
  class Discord extends FakeChannel {
    override readonly name = 'discord';
  }
  const threads = new Threads({
    defaultProfile: () => 'operator',
    profiles: FIXTURE_PROFILES,
    channels: [new Discord('bot', new Set([discordId]), new Set(['chat']))],
    brain,
    store,
    clock,
    log: new RecordingLog(),
    config: { quietMs: 30 * 60_000, maxConcurrent: 1 },
    metrics,
    resolveAuthor: (channel, id) => people.onChannel(channel, id),
  });
  for (let i = 0; i < 121; i++) {
    await threads.onMessage({
      channel: 'discord',
      id: `message-${i}`,
      chat: 'chat',
      threadId: i === 0 ? null : 'message-0',
      authorId: discordId,
      authorIsBot: false,
      content: `turn ${i}`,
      mentionsMe: true,
    });
    await settle();
  }
  expect(brain.prompts).toHaveLength(121);
  expect(metrics.started).toBe(121);
  expect((await store.get('discord:message-0'))?.turns).toBe(121);
  expect(await store.personTurns('member', utcDay(NOON_UTC))).toBe(121);
});
