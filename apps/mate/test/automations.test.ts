import { describe, expect, test } from 'bun:test';
import { AgentRegistry } from '../src/agents.ts';
import {
  type Automation,
  AutomationInput,
  type AutomationStore,
  Automations,
  dueAutomationDay,
} from '../src/automations.ts';
import { silentLog } from '../src/log.ts';
import type { PersonEntry } from '../src/people.ts';
import type { Start } from '../src/threads.ts';
import { FIXTURE_PROFILES as PROFILES } from './fixtures-profiles.ts';
import { fixtureRoster } from './fixtures-roster.ts';
import { FakeClock } from './support.ts';

const OWNER: PersonEntry = {
  id: 'jo',
  name: 'Jo',
  profile: 'operator',
  dailyTurns: 20,
  logins: ['jo@example.test'],
  voiceId: null,
};

const MODEL = 'aperture/gpt-6-luna';

const JOB: Automation = {
  id: 'weekly-summary',
  owner: OWNER.id,
  title: 'Weekly summary',
  prompt: 'Summarize the notes in the workspace.',
  profile: 'investigator',
  model: MODEL,
  enabled: true,
  schedule: { time: '09:00', timezone: 'America/Halifax', weekday: 1 },
  updatedAt: Date.parse('2026-12-12T19:00:00Z'),
};

describe('schedule matching', () => {
  test('honours local weekday and time before and after the DST change', () => {
    for (const [date, hour] of [
      ['2026-12-14', 13],
      ['2026-07-13', 12],
    ] as const) {
      const job = { ...JOB, updatedAt: Date.parse('2026-01-01T12:00:00Z') };
      const start = Date.parse(`${date}T${hour}:00:00Z`);
      expect(dueAutomationDay(job, start - 60_000)).toBeNull();
      expect(dueAutomationDay(job, start)).toBe(date);
      expect(dueAutomationDay(job, start + 3_600_000)).toBe(date);
      expect(dueAutomationDay(job, start + 86_400_000)).toBeNull();
    }
  });

  test('waits for the next occurrence after a pause or a same-day late save', () => {
    const now = Date.parse('2026-12-14T14:00:00Z');
    expect(dueAutomationDay({ ...JOB, enabled: false }, now)).toBeNull();
    expect(
      dueAutomationDay({ ...JOB, updatedAt: now - 60_000 }, now),
    ).toBeNull();
    expect(dueAutomationDay({ ...JOB, updatedAt: now - 7_200_000 }, now)).toBe(
      '2026-12-14',
    );
  });

  test('validates prompts, time and timezone', () => {
    const { id: _id, owner: _owner, updatedAt: _updatedAt, ...input } = JOB;
    expect(AutomationInput.safeParse(input).success).toBe(true);
    expect(AutomationInput.safeParse({ ...input, model: null }).success).toBe(
      true,
    );
    expect(AutomationInput.safeParse({ ...input, model: '' }).success).toBe(
      false,
    );
    expect(AutomationInput.safeParse({ ...input, prompt: '   ' }).success).toBe(
      false,
    );
    expect(
      AutomationInput.safeParse({
        ...input,
        schedule: { ...input.schedule, time: '24:30' },
      }).success,
    ).toBe(false);
    expect(
      AutomationInput.safeParse({
        ...input,
        schedule: { ...input.schedule, timezone: 'Somewhere/Invalid' },
      }).success,
    ).toBe(false);
  });
});

test('a due automation runs as its owner, retries with the same session, and stops if the owner loses access', async () => {
  const starts: Start[] = [];
  const registry = new AgentRegistry([], null);
  registry.loadRoster(
    fixtureRoster(
      {
        notes: {
          prompt: '',
          setup: '',
          tools: null,
          skills: null,
          repositories: [],
        },
      },
      [],
    ),
  );
  const custom = { ...JOB, profile: 'notes' };
  const ids = new Map<string, string>();
  const dispatched = new Set<string>();
  const store: AutomationStore = {
    list: async () => [{ ...JOB, id: 'removed-profile' }, custom],
    save: async () => null,
    claim: async (_, day) => {
      if (dispatched.has(day)) return null;
      const id = ids.get(day) ?? crypto.randomUUID();
      ids.set(day, id);
      return id;
    },
    dispatched: async (_, day) => {
      dispatched.add(day);
    },
  };
  let owner: PersonEntry | undefined = OWNER;
  let unavailable = true;
  const clock = new FakeClock(Date.parse('2026-12-14T13:00:00Z'));
  const setup = () =>
    new Automations({
      profiles: registry.profiles,
      store,
      models: [MODEL],
      clock,
      log: silentLog,
      admin: () => owner,
      threads: {
        start: async (run) => {
          starts.push(run);
          if (unavailable) throw new Error('store unavailable');
          return true;
        },
      },
    });
  const { profileSprites } = await setup().list(OWNER);
  expect(profileSprites).toEqual({
    notes: registry.profiles.get('notes')?.sprite,
  });
  expect(profileSprites.notes).toHaveProperty('seed');
  await setup().runDue();
  unavailable = false;
  await setup().runDue();
  await setup().runDue();
  expect(starts).toHaveLength(2);
  expect(starts[0]).toEqual(starts[1]);
  expect(starts[1]).toMatchObject({
    automation: { id: JOB.id, title: JOB.title, model: MODEL },
    profile: custom.profile,
    asker: OWNER.id,
    text: JOB.prompt,
  });
  await clock.advance(7 * 86_400_000);
  owner = undefined;
  await setup().runDue();
  expect(starts).toHaveLength(2);
});

test('automations resolve deterministic slug identity and reject githubPolicy widening', async () => {
  const baseProfile = PROFILES.get('operator')!;
  const profiles = new Map(PROFILES);
  profiles.set('scoped', {
    ...baseProfile,
    id: 'scoped',
    githubPolicy: {
      mode: 'selected',
      repos: [{ repo: 'jonpulsifer/infra', preset: 'read' }],
    },
  });
  const savedRows: Automation[] = [];
  const store: AutomationStore = {
    list: async () => savedRows,
    save: async (ownerId, input, updatedAt, id) => {
      const item: Automation = {
        ...input,
        id: id ?? crypto.randomUUID(),
        slug: input.slug ?? 'weekly-check',
        identityEmail: `automation-${input.slug ?? 'weekly-check'}-agent@kthx.dev`,
        owner: ownerId,
        updatedAt,
      };
      savedRows.push(item);
      return item;
    },
    claim: async () => null,
    dispatched: async () => {},
  };
  const manager = new Automations({
    store,
    profiles,
    models: [MODEL],
    clock: new FakeClock(Date.parse('2026-12-14T13:00:00Z')),
    log: silentLog,
    admin: () => OWNER,
    threads: { start: async () => true },
  });

  await expect(
    manager.save(OWNER, {
      title: 'Widened',
      slug: 'widened',
      prompt: 'Try write',
      profile: 'scoped',
      model: MODEL,
      enabled: true,
      schedule: { time: '09:00', timezone: 'UTC', weekday: null },
      githubPolicy: {
        mode: 'selected',
        repos: [{ repo: 'jonpulsifer/infra', preset: 'maintain' }],
      },
    }),
  ).rejects.toThrow(/exceed the selected agent/);

  const saved = await manager.save(OWNER, {
    title: 'Narrowed',
    slug: 'weekly-check',
    prompt: 'Check status',
    profile: 'scoped',
    model: MODEL,
    enabled: true,
    schedule: { time: '09:00', timezone: 'UTC', weekday: null },
    githubPolicy: {
      mode: 'selected',
      repos: [{ repo: 'jonpulsifer/infra', preset: 'read' }],
    },
  });
  expect(saved.slug).toBe('weekly-check');
  expect(saved.identityEmail).toBe('automation-weekly-check-agent@kthx.dev');
});

test('legacy job access runs a schedule, never a replacement chat agent or a demoted owner', async () => {
  const legacy = {
    ...PROFILES.get(OWNER.profile)!,
    id: 'legacy-job',
    mode: 'job' as const,
  };
  const profiles = new Map(PROFILES).set(legacy.id, legacy);
  const job = { ...JOB, profile: legacy.id };
  const starts: Start[] = [];
  let owner = {
    ...OWNER,
    admin: true,
    agentAccess: { all: false, ids: ['automation:legacy-job'] },
  };
  const scheduler = new Automations({
    profiles,
    admin: () => owner,
    log: silentLog,
    clock: new FakeClock(),
    threads: {
      start: async (input) => {
        starts.push(input);
        return true;
      },
    },
    store: {
      list: async () => [job],
      save: async () => null,
      claim: async () => null,
      dispatched: async () => {},
    },
  });
  await scheduler.run(owner, job.id);
  owner = { ...owner, admin: false };
  await expect(scheduler.run(owner, job.id)).rejects.toMatchObject({
    status: 403,
  });
  owner = { ...owner, admin: true };
  profiles.set(legacy.id, { ...legacy, mode: 'interactive' });
  await expect(scheduler.run(owner, job.id)).rejects.toMatchObject({
    status: 403,
  });
  expect(starts.map((s) => s.profile)).toEqual([legacy.id]);
});

test('a retired scheduled pin inherits without allowing a new pin or relaxing scoped access', async () => {
  const starts: Start[] = [];
  const retired = 'opencode-go/gpt-6-luna';
  const job = { ...JOB, model: retired, slug: `scoped-${'a'.repeat(32)}` };
  const manager = new Automations({
    store: {
      list: async () => [job],
      save: async () => null,
      claim: async () => crypto.randomUUID(),
      dispatched: async () => {},
    },
    profiles: new Map(PROFILES),
    models: [],
    opencodeRetired: true,
    clock: new FakeClock(Date.parse('2026-12-14T13:00:00Z')),
    log: silentLog,
    admin: () => OWNER,
    isScopedAgent: () => true,
    threads: {
      start: async (run) => {
        starts.push(run);
        return true;
      },
    },
  });
  expect((await manager.list(OWNER)).automations[0]?.model).toBeNull();
  await manager.runDue();
  expect(starts).toHaveLength(1);
  expect(starts[0]?.automation?.model).toBeUndefined();
  expect(job.model).toBe(retired);
  await expect(manager.save(OWNER, job)).rejects.toThrow(
    /model is not available/,
  );
  job.model = 'other/blocked';
  await manager.runDue();
  expect(starts).toHaveLength(1);
});
