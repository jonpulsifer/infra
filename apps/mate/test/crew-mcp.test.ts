import { expect, test } from 'bun:test';
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import { AgentDefinitionSchema } from '../src/agents.ts';
import { AutomationInput } from '../src/automations.ts';
import { type CrewAccess, command, crewTools } from '../src/crew-mcp.ts';
import { ScopedAgentSettingsSchema } from '../src/web-admin.ts';

test('admin field parity: every field is scoped or explicitly human-only', () => {
  const tools = crewTools(() => undefined);
  expect(tools.map((t) => t.name)).toEqual([
    'kthx_crewList',
    'kthx_crewListAutomations',
    'kthx_crewSaveAgent',
    'kthx_crewSaveAutomation',
  ]);
  expect(Object.keys(AgentDefinitionSchema.shape).sort()).toEqual(
    [
      ...Object.keys(ScopedAgentSettingsSchema.shape).filter(
        (k) => !['subagents', 'readonlySubagents', 'turnMinutes'].includes(k),
      ),
      'links',
      'sprite',
      'skills',
      'repositories',
      'setup',
      'githubPolicy',
      'siteAccess',
      'enginePolicy',
      'terminalHosts',
      'radioPublishing',
    ].sort(),
  );
  const automation = tools.find((t) => t.name === 'kthx_crewSaveAutomation')!;
  const fields = Object.keys(
    (automation.parameters as { properties: object }).properties,
  ).filter((k) => k !== 'id');
  expect(Object.keys(AutomationInput.shape).sort()).toEqual(
    [...fields, 'slug', 'githubPolicy', 'siteAccess', 'enginePolicy'].sort(),
  );
});

test('scoped edits cannot grant radio publishing or change terminal access', () => {
  const patch = { displayName: 'Notes' };
  expect(ScopedAgentSettingsSchema.safeParse(patch).success).toBe(true);
  expect(
    ScopedAgentSettingsSchema.safeParse({ ...patch, radioPublishing: true })
      .success,
  ).toBe(false);
  for (const terminalHosts of [
    [],
    [{ host: 'forge.example.ts.net', access: 'shell' }],
  ]) {
    expect(
      ScopedAgentSettingsSchema.safeParse({ ...patch, terminalHosts }).success,
    ).toBe(false);
  }
});

const schedule = {
  title: 'Notes',
  prompt: 'Read',
  profile: 'notes',
  enabled: true,
  schedule: { time: '08:00', timezone: 'UTC', weekday: null },
};
test('MCP binds live operator authorization and delegates only restricted schedules', async () => {
  let authorized = true;
  let saved: unknown;
  const person = {
    id: 'jo',
    profile: 'operator',
    ownerLogin: 'jo@example.test',
  };
  const access = {
    person,
    admin: {
      crewOperator: () => 'operator',
      isAdmin: () => true,
      isSuperAdmin: () => true,
      canManageAgents: () => authorized,
      isScopedAgent: (id: string) => id === 'notes',
    },
    automations: {
      save: async (owner: unknown, input: unknown) => {
        expect(owner).toBe(person);
        saved = input;
        return { id: 'saved' };
      },
    },
  } as unknown as CrewAccess;
  const tool = crewTools(() => access).find(
    (t) => t.name === 'kthx_crewSaveAutomation',
  )!;
  const call = () =>
    tool.execute(
      schedule,
      { conversationId: ROOT_CONVERSATION_ID } as never,
      {} as never,
    );
  expect((await call()).isError).not.toBe(true);
  expect(saved).toMatchObject(schedule);
  for (const patch of [
    { slug: 'owner' },
    { enginePolicy: { role: 'admin' } },
    { siteAccess: {} },
    { githubPolicy: {} },
  ])
    await expect(
      command(access, 'kthx_crewSaveAutomation', { ...schedule, ...patch }),
    ).rejects.toThrow();
  await expect(
    command(
      { ...access, person: { ...access.person, ownerLogin: undefined } },
      'kthx_crewList',
      {},
    ),
  ).rejects.toThrow();
  authorized = false;
  expect((await call()).isError).toBe(true);
});

test('automation listing includes non-scoped jobs without exposing prompts or accepting another owner', async () => {
  const person = {
    id: 'jo',
    profile: 'operator',
    ownerLogin: 'jo@example.test',
  };
  const job = {
    id: 'job',
    title: 'Janitor',
    enabled: false,
    schedule: schedule.schedule,
    profile: 'operator',
    model: null,
  };
  const access = {
    person,
    admin: {
      crewOperator: () => 'operator',
      isAdmin: () => true,
      isSuperAdmin: () => true,
      canManageAgents: () => true,
    },
    automations: {
      list: async (owner: unknown) => {
        expect(owner).toBe(person);
        return {
          automations: [
            {
              ...job,
              slug: 'janitor',
              prompt: 'private',
              enginePolicy: { role: 'admin' },
            },
            { ...job, id: 'other' },
          ],
        };
      },
    },
  } as unknown as CrewAccess;
  const name = 'kthx_crewListAutomations';
  expect<unknown>(await command(access, name, {})).toEqual({
    automations: [job, { ...job, id: 'other' }],
  });
  await expect(command(access, name, { owner: 'other' })).rejects.toThrow();
  await expect(command(undefined, name, {})).rejects.toThrow();
});
