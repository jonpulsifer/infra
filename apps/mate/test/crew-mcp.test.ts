import { expect, test } from 'bun:test';
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import { AgentDefinitionSchema } from '../src/agents.ts';
import { AutomationInput } from '../src/automations.ts';
import { type CrewAccess, command, crewTools } from '../src/crew-mcp.ts';
import { ScopedAgentSettingsSchema } from '../src/web-admin.ts';

test('admin field parity: every field is scoped or explicitly human-only', () => {
  const tools = crewTools(() => undefined);
  expect(tools.map((t) => t.name)).toEqual([
    'kthx_crewGetDelivery',
    'kthx_crewRecordDelivery',
    'kthx_crewFollowDelivery',
    'kthx_crewVerifyAgent',
    'kthx_crewInspectGithub',
    'kthx_crewList',
    'kthx_crewListAutomations',
    'kthx_crewSaveAgent',
    'kthx_crewSaveAutomation',
  ]);
  expect(Object.keys(AgentDefinitionSchema.shape).sort()).toEqual(
    [
      ...Object.keys(ScopedAgentSettingsSchema.shape).filter(
        (k) => !['readonlySubagents', 'turnMinutes'].includes(k),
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
  for (const patch of [{ ownerLogin: undefined }, { profile: 'notes' }])
    await expect(
      command(
        { ...access, person: { ...access.person, ...patch } },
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
  const githubPolicy = {
    mode: 'selected',
    repos: [{ repo: 'org/repo', preset: 'read' }],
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
              githubPolicy,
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
    automations: [
      { ...job, githubPolicy },
      { ...job, id: 'other', githubPolicy: null },
    ],
  });
  await expect(command(access, name, { owner: 'other' })).rejects.toThrow();
  await expect(command(undefined, name, {})).rejects.toThrow();
});

test('verification respects run access, site scope, live revocation and lookup failures', async () => {
  const profile = {
    id: 'studio',
    mode: 'interactive',
    siteAccess: { allowedSites: ['music'], maxRole: 'viewer' },
    prompt: 'private',
  };
  let reads = 0;
  let offline = false;
  const access = {
    person: {
      id: 'jo',
      profile: 'operator',
      ownerLogin: 'jo@example.test',
      agentAccess: { all: false, ids: ['studio'] },
    },
    admin: {
      crewOperator: () => 'operator',
      isAdmin: () => true,
      isSuperAdmin: () => true,
      canManageAgents: () => true,
      isScopedAgent: () => false,
    },
    profiles: new Map([
      ['studio', profile],
      ['hidden', { ...profile, id: 'hidden' }],
    ]),
    preview: () => ({
      identity: 'studio-agent@example.test',
      tools: ['site_read_files'],
    }),
    sites: {
      listSites: async (_: unknown, scope: string, after?: string) => {
        reads++;
        if (offline) throw Error('private error');
        return scope === 'accessible' && after === '1'
          ? { items: [{ name: 'music', role: 'editor' }], next: null }
          : { items: [], next: '1' };
      },
    },
  } as unknown as CrewAccess;
  const verify = (site: string, id = 'studio') =>
    command(access, 'kthx_crewVerifyAgent', { id, site });
  expect(await command(access, 'kthx_crewList', {})).toMatchObject({
    inspectable: ['studio'],
  });
  await expect(verify('music', 'hidden')).rejects.toThrow();
  await expect(verify('music', 'missing')).rejects.toThrow();
  expect(await verify('other')).toMatchObject({ siteRole: 'none' });
  expect(reads).toBe(0);
  const inspect = (who?: CrewAccess) =>
    crewTools(() => who)
      .find((t) => t.name === 'kthx_crewVerifyAgent')!
      .execute(
        { id: 'hidden' },
        { conversationId: ROOT_CONVERSATION_ID } as never,
        {} as never,
      );
  expect(await inspect()).toMatchObject({
    isError: true,
    output: [{ text: expect.stringContaining('direct owner turn') }],
  });
  expect(await inspect(access)).toMatchObject({
    isError: true,
    output: [{ text: expect.stringContaining('inspectable IDs') }],
  });
  expect(await verify('music')).toMatchObject({
    editable: false,
    siteRole: 'viewer',
  });
  expect(reads).toBe(2);
  offline = true;
  expect(await verify('music')).toMatchObject({ siteRole: 'unknown' });
  await expect(
    command(
      access,
      'kthx_crewVerifyAgent',
      { id: 'studio', site: 'music' },
      async () => undefined,
    ),
  ).rejects.toThrow('Access changed');
});

test('GitHub inspection projects only live policy for runnable profiles', async () => {
  const profile = {
    id: 'janitor',
    mode: 'interactive',
    prompt: 'private',
    grants: { github: true },
    githubPolicy: {
      mode: 'selected',
      repos: [{ repo: 'org/repo', preset: 'read' }],
    },
  };
  const access = {
    person: {
      id: 'jo',
      ownerLogin: 'jo@example.test',
      profile: 'operator',
      agentAccess: { all: false, ids: ['janitor'] },
    },
    admin: {
      crewOperator: () => 'operator',
      isAdmin: () => true,
      isSuperAdmin: () => true,
      canManageAgents: () => true,
    },
    profiles: new Map([
      ['janitor', profile],
      ['hidden', { ...profile, id: 'hidden' }],
    ]),
  } as unknown as CrewAccess;
  const name = 'kthx_crewInspectGithub';
  expect<unknown>(await command(access, name, { id: 'janitor' })).toEqual({
    id: 'janitor',
    githubGrant: true,
    mode: 'selected',
    repos: [
      {
        repo: 'org/repo',
        preset: 'read',
        permissions: {
          contents: 'read',
          metadata: 'read',
          issues: 'read',
          pull_requests: 'read',
        },
      },
    ],
  });
  profile.githubPolicy = { mode: 'none', repos: [] };
  expect(await command(access, name, { id: 'janitor' })).toMatchObject({
    mode: 'none',
    repos: [],
  });
  for (const args of [
    { id: 'hidden' },
    { id: 'missing' },
    { id: 'janitor', owner: 'other' },
  ])
    await expect(command(access, name, args)).rejects.toThrow();
  await expect(command(undefined, name, { id: 'janitor' })).rejects.toThrow();
});
