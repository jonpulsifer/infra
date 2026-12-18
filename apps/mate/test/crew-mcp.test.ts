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
    'kthx_crewSaveAgent',
    'kthx_crewSaveAutomation',
  ]);
  expect(Object.keys(AgentDefinitionSchema.shape).sort()).toEqual(
    [
      ...Object.keys(ScopedAgentSettingsSchema.shape),
      'persona',
      'links',
      'teammates',
      'webNarration',
      'sitePalette',
      'sprite',
      'tools',
      'skills',
      'repositories',
      'setup',
      'sandboxPool',
      'githubPolicy',
      'siteAccess',
      'enginePolicy',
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
  const person = { id: 'jo' };
  const access = {
    person,
    admin: {
      isAdmin: () => true,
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
  expect(saved).toMatchObject({
    ...schedule,
    slug: expect.stringMatching(/^scoped-[a-f0-9]{32}$/),
  });
  for (const patch of [
    { profile: 'operator' },
    { slug: 'owner' },
    { enginePolicy: { role: 'admin' } },
    { siteAccess: {} },
    { githubPolicy: {} },
  ])
    await expect(
      command(access, 'kthx_crewSaveAutomation', { ...schedule, ...patch }),
    ).rejects.toThrow();
  authorized = false;
  expect((await call()).isError).toBe(true);
});
