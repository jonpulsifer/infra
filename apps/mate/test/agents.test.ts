import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { CredRequest, CredResponse } from '@repo/mate-hands/protocol';
import { prepareAgentWorkspace } from '../src/agent-workspace.ts';
import {
  AgentDefinitionSchema,
  AgentRegistry,
  AgentRosterSchema,
  agentEntry,
  CommunicationPreferencesSchema,
  initialRoster,
  type RepositoryAccess,
  scopedCapabilities,
} from '../src/agents.ts';
import {
  Credentials,
  REPOSITORY_CREDENTIALS_PATH,
} from '../src/credentials.ts';
import type { ExecutorClient } from '../src/executor.ts';
import { GithubAppError } from '../src/github-app.ts';
import {
  GITHUB_PRESET_PERMISSIONS,
  type GithubPolicy,
} from '../src/github-policy.ts';
import {
  composePersonalChat,
  grantsWithin,
  lists,
  profileWithin,
} from '../src/profiles.ts';
import { WORKSPACE_LABEL } from '../src/sandbox-shape.ts';
import { sandboxNameFor } from '../src/sandboxes.ts';
import {
  begin,
  cleanUp,
  FakeApp,
  Hooks,
  rig,
  SANDBOX_CONFIG,
  THREAD,
} from './executor-support.ts';
import { FIXTURE_PROFILES as PROFILES } from './fixtures-profiles.ts';
import { fixtureRoster } from './fixtures-roster.ts';

const empty = AgentDefinitionSchema.parse({
  prompt: '',
  tools: null,
  skills: null,
  repositories: [],
  setup: '',
});
afterEach(cleanUp);

test('agent MCP picks pin individual names across discovery, restarts and revocation', () => {
  let tools = [
    'weather_current',
    'weather_alerts',
    'kthx_listApps',
    'kthx_crewList',
    'elevenlabs_voices',
  ];
  const registry = () =>
    new AgentRegistry([], null, [], undefined, [], ['elevenlabs_*'], {
      available: () => tools,
      readOnlyPrefixes: ['weather_'],
      privatePrefixes: ['kthx_', 'elevenlabs_'],
    });
  const agents = registry();
  const helper = {
    ...empty,
    accessTier: 'member' as const,
    tools: ['read', 'weather_current', 'kthx_listApps', 'elevenlabs_voices'],
  };
  const operator = {
    ...empty,
    tools: ['kthx_crewList', 'elevenlabs_voices', 'weather_current'],
  };
  const roster = fixtureRoster({ helper, operator }, []);
  agents.loadRoster(fixtureRoster({}, []));
  expect(agents.validate('helper', helper, true)).toBeNull();
  expect(agents.validate('helper', helper)).toMatch(/not available/);
  expect(agents.validate('operator', operator, true)).toBeNull();
  for (const name of [
    'kthx_*',
    'elevenlabs_*',
    'kthx_crewList',
    'weather_unknown',
    'elevenlabs_unapproved',
    'weather_c*',
    'weather_current.*',
    'site_create',
  ]) {
    expect(
      agents.validate(
        'helper',
        { ...empty, accessTier: 'member', tools: [name] },
        true,
      ),
    ).toMatch(/not available/);
  }
  expect(
    agents.validate(
      'operator',
      { ...empty, tools: ['weather_*', 'weather_current'] },
      true,
    ),
  ).toMatch(/not both/);
  tools = [];
  const loaded = registry();
  loaded.loadRoster(
    AgentRosterSchema.parse(JSON.parse(JSON.stringify(roster))),
  );
  expect(loaded.validate('helper', helper, true)).toBeNull();
  expect(loaded.validate('helper', helper)).toMatch(/Only the owner/);
  const user = loaded.profiles.get('operator')!;
  expect(lists(user, 'kthx_crewList')).toBe(true);
  expect(lists(user, 'kthx_crewSaveAgent')).toBe(false);
  expect(lists(user, 'elevenlabs_voices')).toBe(true);
  expect(lists(user, 'elevenlabs_future')).toBe(false);
  const custom = loaded.profiles.get('helper')!;
  expect(custom.privateMcp).toEqual(['kthx_listApps', 'elevenlabs_voices']);
  expect(lists(custom, 'kthx_listApps')).toBe(false);
  expect(lists(custom, 'elevenlabs_voices')).toBe(false);
  expect(lists(custom, 'weather_current')).toBe(true);
  expect(lists(custom, 'weather_alerts')).toBe(false);
  expect(lists(custom, 'weather_future')).toBe(false);
  loaded.loadRoster(fixtureRoster({ helper: { ...empty, tools: [] } }, []));
  expect(loaded.profiles.get('helper')?.privateMcp).toEqual([]);
  expect(loaded.profiles.get('helper')?.tools.mcp).toEqual([]);
  expect(loaded.validate('helper', helper, true)).toMatch(/not available/);
});

test('individual tool grants fit a large connector and never widen scoped agents', () => {
  const names = Array.from({ length: 276 }, (_, i) => `elevenlabs_tool_${i}`);
  const registry = new AgentRegistry(
    [],
    null,
    [],
    undefined,
    [],
    ['elevenlabs_*'],
    { available: () => names, privatePrefixes: ['elevenlabs_'] },
  );
  const roster = fixtureRoster({ helper: empty }, []);
  roster.entries.helper!.capabilities.tools.base = ['read'];
  roster.entries.helper!.capabilities.tools.mcp = [];
  registry.loadRoster(roster);
  const picks = AgentDefinitionSchema.parse({ ...empty, tools: names });
  expect(registry.validate('operator', picks, true)).toBeNull();
  expect(registry.validate('helper', picks, true)).toMatch(/not available/);
  expect(registry.profiles.get('helper')?.privateMcp).toEqual([]);
  expect(
    AgentDefinitionSchema.safeParse({ ...empty, skills: names }).success,
  ).toBe(false);
});

test('registration is not a grant; preserve legacy defaults without extending them to new connectors', () => {
  const registry = new AgentRegistry([], null, [], undefined, [], [], {
    available: () => ['tides_today', 'weather_current', 'notes_read'],
    readOnlyPrefixes: ['weather_', 'tides_'],
    ownerPrefixes: ['notes_'],
    privatePrefixes: [],
  });
  const roster = fixtureRoster(
    {
      legacy: empty,
      fresh: empty,
      shared: { ...empty, tools: ['tides_today'] },
      private: { ...empty, tools: ['notes_read'] },
    },
    [],
  );
  roster.entries.legacy!.capabilities.tools.mcp = ['weather_*'];
  roster.entries.operator!.capabilities.tools.mcp.push('weather_*');
  registry.loadRoster(roster);
  expect(registry.catalogue().customMcpPatterns).toEqual([
    'kthx_*',
    'weather_*',
    'tides_*',
  ]);
  expect(registry.catalogue().tierMcpPatterns?.member).toEqual([
    'weather_*',
    'tides_*',
  ]);
  for (const id of ['operator', 'legacy', 'fresh']) {
    const profile = registry.profiles.get(id)!;
    expect(lists(profile, 'weather_current')).toBe(id !== 'fresh');
    expect(lists(profile, 'tides_today')).toBe(false);
    expect(lists(profile, 'notes_read')).toBe(false);
    expect(
      registry.validate(id, { ...empty, tools: ['tides_today'] }),
    ).toBeNull();
    expect(registry.validate(id, { ...empty, tools: ['notes_read'] })).toMatch(
      /not available/,
    );
    expect(
      registry.validate(id, { ...empty, tools: ['notes_read'] }, true),
    ).toBeNull();
    expect(
      registry.validate(id, { ...empty, tools: ['notes_*'] }, true),
    ).toMatch(/not available/);
  }
  expect(registry.profiles.get('private')?.privateMcp).toEqual(['notes_read']);
  expect(lists(registry.profiles.get('private')!, 'notes_read')).toBe(false);
  expect(registry.profiles.get('shared')?.tools.mcp).toEqual(['tides_today']);
});

test('GitHub discovery updates selectable workspaces without granting them to the default agent', () => {
  const agents = new AgentRegistry([], {
    owner: 'lab',
    repo: 'infra',
    appId: '1',
    keyFile: 'unused',
  });
  agents.setDiscoveredRepositories(['team/tools']);
  agents.loadRoster(fixtureRoster({}, []));
  expect(agents.profiles.get('operator')?.githubPolicy?.repos).toEqual([
    { repo: 'lab/infra', preset: 'contribute' },
  ]);
  const roster = fixtureRoster({ helper: empty }, []);
  roster.entries.helper!.capabilities.workspace = 'deployment';
  roster.entries.helper!.capabilities.defaultGithubAccess = 'contribute';
  agents.loadRoster(roster);
  const template = agents.catalogue().agents.find(({ id }) => id === 'helper');
  expect(template?.inheritedGithubPolicy).toEqual({
    mode: 'selected',
    repos: [{ repo: 'lab/infra', preset: 'contribute' }],
  });
  expect(template?.definition.githubPolicy).toBeUndefined();
  expect(
    agents.validate('helper', {
      ...empty,
      githubPolicy: {
        mode: 'selected',
        repos: [{ repo: 'lab/infra', preset: 'maintain' }],
      },
    }),
  ).toBeNull();
  agents.loadRoster(fixtureRoster({}, []));
  const helper = {
    ...empty,
    repositories: [{ name: 'team/tools', access: 'read' as const }],
  };
  expect(agents.validate('helper', helper)).toBeNull();
  agents.setDiscoveredRepositories(['team/docs']);
  expect(agents.validate('helper', helper)).toMatch(/outside Crew/);
});

test('saved agents compose capabilities without changing existing grants', () => {
  const agents = new AgentRegistry(['reviewer'], null);
  agents.loadRoster(
    fixtureRoster(
      {
        operator: {
          ...empty,
          prompt: 'Speak plainly',
          tools: ['read'],
          skills: [],
        },
        notes: { ...empty, tools: ['read', 'weather_*'], skills: ['reviewer'] },
        memberNotes: {
          ...empty,
          accessTier: 'member',
          tools: ['read', 'weather_*'],
          skills: ['reviewer'],
        },
      },
      [],
    ),
  );
  const operator = agents.profiles.get('operator')!;
  const notes = agents.profiles.get('notes')!;
  const memberNotes = agents.profiles.get('memberNotes')!;
  expect(operator.grants).toEqual(PROFILES.get('operator')!.grants);
  expect(operator.prompt).toBe('Speak plainly');
  expect(lists(operator, 'read')).toBe(true);
  expect(lists(operator, 'bash')).toBe(false);
  expect(lists(operator, 'site_create')).toBe(false);
  expect(grantsWithin(notes.grants, PROFILES.get('investigator')!.grants)).toBe(
    false,
  );
  expect(grantsWithin(notes.grants, operator.grants)).toBe(true);
  expect(notes.workspace?.skills).toEqual(['reviewer']);
  expect(notes.grants).toEqual(operator.grants);
  expect(memberNotes.grants).toEqual({
    kube: null,
    github: false,
    ssh: false,
    talos: false,
    kthxSites: true,
    switchboard: false,
    vault: true,
  });
  expect(
    agents.validate('investigator', { ...empty, tools: ['kthx_*'] }),
  ).toMatch(/retired/);
  expect(agents.validate('operator', { ...empty, setup: 'exit 0' })).toMatch(
    /deployment workspace/,
  );
  expect(
    agents.validate('notes', {
      ...empty,
      repositories: [{ name: 'lab/private', access: 'read-write' }],
    }),
  ).toMatch(/outside Crew/);
  expect(
    AgentDefinitionSchema.safeParse({ ...empty, grants: { kube: 'admin' } })
      .success,
  ).toBe(false);
});

test('a saved roster keeps the personal wire profile outside the named roster', () => {
  const registry = new AgentRegistry([], null);
  registry.loadRoster(fixtureRoster({ notes: empty }, []));
  expect([...registry.profiles.keys()]).toEqual(['operator', 'notes']);
  expect(registry.profiles.get('operator')).toMatchObject({
    displayName: 'Personal chat',
    personalChat: true,
  });
  expect(registry.catalogue().agents.map(({ id }) => id)).toEqual(['notes']);
  expect(registry.validate('builder', empty)).toMatch(/retired/);
  expect(registry.validate('default', empty)).toMatch(/retired/);
  expect(registry.validate('investigator', empty)).toMatch(/retired/);
  expect(registry.profiles.get('operator')?.grants).toEqual(
    PROFILES.get('operator')!.grants,
  );
});

test('initialRoster grants member kthxSites and sandbox vault without cluster or GitHub access', () => {
  const roster = initialRoster();
  expect(roster.entries.member?.capabilities.grants).toEqual({
    kube: null,
    github: false,
    ssh: false,
    talos: false,
    kthxSites: true,
    switchboard: false,
    vault: true,
  });
});

test('retired agents stay retired when definitions load after a restart', () => {
  const registry = new AgentRegistry([], null);
  const definitions = { notes: empty };
  registry.loadRoster(fixtureRoster(definitions, ['notes', 'investigator']));
  expect(registry.profiles.has('notes')).toBe(false);
  expect(registry.profiles.has('investigator')).toBe(false);
  expect(registry.profiles.has('operator')).toBe(true);
  expect(registry.validate('notes-agent', empty)).toMatch(/retired/);
});

test('setup runs once before the first tool and edits replace the claim', async () => {
  const agents = new AgentRegistry([], null);
  const definition = { ...empty, setup: "printf 'one\\n' >> .setup-log" };
  agents.loadRoster(fixtureRoster({ notes: definition }, []));
  const first = agents.profiles.get('notes')!;
  const r = rig();
  const thread = r.executor.thread(THREAD, new Hooks(), first);
  for (const _ of [1, 2]) {
    const turn = begin(thread);
    try {
      expect(
        (
          await turn.env.exec(
            'test -f .setup-log',
            undefined,
            BACKGROUND_CONTEXT,
          )
        ).ok,
      ).toBe(true);
    } finally {
      await turn.lease.finish();
      turn.end();
    }
  }
  const name = sandboxNameFor(THREAD, first);
  const metadata = () =>
    r.fake.claims.get(name)?.metadata as
      | { uid: string; labels: Record<string, string> }
      | undefined;
  const claim = metadata();
  expect(claim?.labels?.[WORKSPACE_LABEL]).toEqual(first.workspace?.key);
  expect(readFileSync(join(r.workspace, '.setup-log'), 'utf8')).toBe('one\n');

  agents.loadRoster(
    fixtureRoster(
      {
        notes: { ...definition, setup: "printf 'two\\n' >> .setup-log" },
      },
      [],
    ),
  );
  const second = agents.profiles.get('notes')!;
  const controller = new AbortController();
  const lease = thread.beginTurn(
    { signal: controller.signal, onEvent: () => {} },
    second,
  );
  try {
    expect(
      (
        await thread.env.exec(
          'grep -qx two .setup-log',
          undefined,
          BACKGROUND_CONTEXT,
        )
      ).ok,
    ).toBe(true);
    expect(metadata()?.uid).not.toBe(claim?.uid);
    expect(metadata()?.labels?.[WORKSPACE_LABEL]).toEqual(
      second.workspace?.key,
    );
  } finally {
    await lease.finish();
    controller.abort();
  }
});

test('stamps separate Git credential entries and revokes both at the turn boundary', async () => {
  const app = Object.assign(new FakeApp(), {
    async repositoryToken(names: readonly string[], access: RepositoryAccess) {
      scopes.push({ names, access });
      return { token: `fake-${access}` };
    },
  });
  const scopes: { names: readonly string[]; access: RepositoryAccess }[] = [];
  const agents = new AgentRegistry([], null);
  agents.loadRoster(
    fixtureRoster(
      {
        notes: {
          ...empty,
          repositories: [
            { name: 'owner/one', access: 'read' },
            { name: 'owner/two', access: 'read-write' },
          ],
        },
      },
      [],
    ),
  );
  const r = rig();
  const client = {
    hello: { home: r.home },
    isClosed: false,
    async call(
      method: string,
      params: { files: { path: string; content: string }[] },
    ) {
      expect(method).toBe('writeFiles');
      for (const { path, content } of params.files) {
        await Bun.write(path, content);
      }
    },
  } as unknown as ExecutorClient;
  const turn = new Credentials({
    kube: r.kube,
    namespace: 'mate',
    config: SANDBOX_CONFIG,
    log: r.log,
    githubApp: app,
  }).turn(agents.profiles.get('notes')!);
  const target = { sandbox: 'custom', pod: 'test' };
  await turn.stamp(target, client);
  expect(scopes).toEqual([
    { names: ['owner/one'], access: 'read' },
    { names: ['owner/two'], access: 'read-write' },
  ]);
  expect(app.minted).toBe(0);
  const file = join(r.home, REPOSITORY_CREDENTIALS_PATH);
  const credential = (path: string) =>
    Bun.spawnSync(['git', 'credential-store', '--file', file, 'get'], {
      stdin: Buffer.from(`protocol=https\nhost=github.com\npath=${path}\n\n`),
    }).stdout.toString();
  expect(credential('owner/one.git')).toContain('password=fake-read\n');
  expect(credential('owner/two.git')).toContain('password=fake-read-write\n');
  expect(credential('owner/other.git')).toBe('');
  await turn.retire(target, client);
  await turn.revoke();
  expect(readFileSync(file, 'utf8')).toBe('');
  expect(app.revoked).toEqual(['fake-read', 'fake-read-write']);
});

test('workspace checkout borrows only contents read and restores the agent policy for setup', async () => {
  const repo = 'owner/private';
  const app = new FakeApp();
  const permissions: Readonly<Record<string, string>>[] = [];
  const githubApp = Object.assign(app, {
    async scopedToken(name: string, scope: Readonly<Record<string, string>>) {
      expect(name).toBe(repo);
      permissions.push(scope);
      return { ...(await app.token()), expiresAt: Date.now() + 600_000 };
    },
  });
  const agents = new AgentRegistry([], null);
  agents.loadRoster(
    fixtureRoster(
      {
        notes: {
          ...empty,
          repositories: [{ name: repo, access: 'read-write' }],
          setup: 'run-setup',
        },
      },
      [],
    ),
  );
  const profile = agents.profiles.get('notes')!;
  const r = rig();
  const creds = new Credentials({
    kube: r.kube,
    namespace: 'mate',
    config: SANDBOX_CONFIG,
    log: r.log,
    githubApp,
  });
  let request: (req: CredRequest) => Promise<CredResponse>;
  const client = {
    hello: { home: r.home, cwd: r.workspace, credSocket: 'socket' },
    setHostRequestHandler(handler: typeof request) {
      request = handler;
      return () => request === handler;
    },
    async call(method: string, params: { command: string }) {
      if (method === 'exists') return false;
      if (method !== 'exec') return null;
      if (params.command.includes('clone')) {
        expect((await request({ kind: 'git', repo: 'owner/other' })).ok).toBe(
          false,
        );
        expect((await request({ kind: 'github', repo })).ok).toBe(false);
      }
      return { exitCode: (await request({ kind: 'git', repo })).ok ? 0 : 128 };
    },
  } as unknown as ExecutorClient;
  const prepare = async (policy: GithubPolicy | undefined) => {
    const turn = creds.turn({ ...profile, githubPolicy: policy });
    try {
      await turn.stamp({ sandbox: 'custom', pod: 'test' }, client);
      await prepareAgentWorkspace(
        client,
        turn,
        profile.workspace!,
        [],
        new AbortController().signal,
      );
    } finally {
      turn.seal();
      await turn.revoke();
    }
  };
  await prepare(profile.githubPolicy);
  expect(permissions).toEqual([
    { contents: 'read' },
    GITHUB_PRESET_PERMISSIONS.contribute,
  ]);
  expect(app.revoked.sort()).toEqual(['ghs-token-1', 'ghs-token-2']);
  await expect(
    prepare({
      mode: 'selected',
      repos: [{ repo, preset: 'custom', permissions: { issues: 'read' } }],
    }),
  ).rejects.toThrow('contents access is not granted');
  await expect(prepare({ mode: 'none', repos: [] })).rejects.toThrow(
    'not granted',
  );
  expect(app.asked).toBe(2);
  app.failMint = new GithubAppError(403, 'private diagnostic');
  await expect(prepare(profile.githubPolicy)).rejects.toThrow(
    /^could not clone owner\/private: GitHub token request failed \(HTTP 403\)$/,
  );
});

test('a failed setup keeps tools off the partial workspace', async () => {
  const agents = new AgentRegistry([], null);
  agents.loadRoster(
    fixtureRoster({ notes: { ...empty, setup: 'exit 17' } }, []),
  );
  const profile = agents.profiles.get('notes')!;
  const r = rig();
  const turn = begin(r.executor.thread(THREAD, new Hooks(), profile));
  try {
    const result = await turn.env.exec(
      'touch should-not-run',
      undefined,
      BACKGROUND_CONTEXT,
    );
    expect(result.ok).toBe(false);
    if (result.ok)
      throw new Error('workspace command ran despite failed setup');
    expect(result.error.message).toContain('setup script failed');
    expect(await Bun.file(join(r.workspace, 'should-not-run')).exists()).toBe(
      false,
    );
    expect(r.fake.claims.has(sandboxNameFor(THREAD, profile))).toBe(false);
  } finally {
    await turn.lease.finish();
    turn.end();
  }
});

test('agents resolve @kthx.dev identity emails and persist githubPolicy, siteAccess, and enginePolicy', () => {
  const agents = new AgentRegistry([], null, [], 'kthx.dev', [
    'jonpulsifer/infra',
  ]);
  agents.loadRoster(
    fixtureRoster(
      {
        triage: {
          ...empty,
          githubPolicy: {
            mode: 'selected',
            repos: [{ repo: 'jonpulsifer/infra', preset: 'triage' }],
          },
          siteAccess: {
            allowedSites: ['status-page'],
            maxRole: 'editor',
          },
          enginePolicy: {
            role: 'viewer',
            allowedApps: ['wiki'],
          },
        },
      },
      [],
    ),
  );
  const triage = agents.profiles.get('triage')!;
  expect(triage.githubPolicy).toEqual({
    mode: 'selected',
    repos: [{ repo: 'jonpulsifer/infra', preset: 'triage' }],
  });
  expect(triage.siteAccess).toEqual({
    allowedSites: ['status-page'],
    maxRole: 'editor',
  });
  expect(triage.enginePolicy).toEqual({
    role: 'viewer',
    allowedApps: ['wiki'],
  });
  const catalogue = agents.catalogue();
  expect(catalogue.agents.find((a) => a.id === 'triage')?.identityEmail).toBe(
    'triage-agent@kthx.dev',
  );
  expect(catalogue.agents.find((a) => a.id === 'operator')).toBeUndefined();
  expect(
    agents.validate('triage', {
      ...empty,
      githubPolicy: {
        mode: 'selected',
        repos: [{ repo: 'jonpulsifer/forbidden', preset: 'read' }],
      },
    }),
  ).toMatch(/outside/);
});

test('custom agents can enable subagent and handoff tools and enforce worktree constraints', () => {
  const agents = new AgentRegistry([], null);
  agents.loadRoster(
    fixtureRoster(
      {
        orchestrator: {
          ...empty,
          tools: [
            'read',
            'write',
            'edit',
            'bash',
            'subagent_*',
            'worktree',
            'handoff',
          ],
        },
        plain: {
          ...empty,
          tools: ['read', 'bash', 'handoff'],
        },
        broken: {
          ...empty,
          tools: ['read', 'write', 'worktree'],
        },
      },
      [],
    ),
  );
  const orchestrator = agents.profiles.get('orchestrator')!;
  const plain = agents.profiles.get('plain')!;
  const broken = agents.profiles.get('broken')!;
  expect(orchestrator.tools.subagents).toBe(true);
  expect(orchestrator.tools.worktree).toBe(true);
  expect(orchestrator.tools.handoff).toBe(true);
  expect(lists(orchestrator, 'subagent_run')).toBe(true);
  expect(lists(orchestrator, 'worktree')).toBe(true);

  expect(plain.tools.subagents).toBe(false);
  expect(plain.tools.worktree).toBe(false);
  expect(plain.tools.handoff).toBe(true);

  expect(lists(broken, 'worktree')).toBe(false);
  expect(
    agents.validate('investigator', { ...empty, tools: ['read', 'worktree'] }),
  ).toMatch(/retired/);
});

test('role defaults compile only for the configured parent and validate available models', () => {
  const model = 'provider/model';
  const agents = new AgentRegistry([], null, [model]);
  const definition = AgentDefinitionSchema.parse({
    ...empty,
    subagentDefaults: {
      implementer: { model, thinking: 'high', maxTurns: 40 },
    },
  });
  expect(agents.validate('operator', definition)).toBeNull();
  agents.loadRoster(fixtureRoster({ operator: definition }, []));
  expect(agents.profiles.get('operator')?.subagentDefaults).toEqual(
    definition.subagentDefaults,
  );
  expect(agents.profiles.get('investigator')?.subagentDefaults).toBeUndefined();
  expect(
    new AgentRegistry([], null).validate('operator', definition),
  ).toContain('not available');
  for (const subagentDefaults of [
    { unknown: {} },
    { planner: { maxTurns: 81 } },
    { planner: { routing: 'fast', model } },
    { reviewer: { instructions: 'a'.repeat(4001) } },
    { reviewer: { isolation: 'shared' } },
  ])
    expect(
      AgentDefinitionSchema.safeParse({ ...empty, subagentDefaults }).success,
    ).toBe(false);
});

test('specialists and disabled roles belong only to their coordinator', () => {
  const model = 'provider/model';
  const specialist = {
    baseRole: 'reviewer',
    description: 'Check documentation',
    model,
    instructions: 'Verify links.',
  };
  const definition = AgentDefinitionSchema.parse({
    ...empty,
    disabledSubagentRoles: ['reviewer'],
    specialists: { 'docs-reviewer': specialist },
  });
  const registry = new AgentRegistry([], null, [model]);
  registry.loadRoster(fixtureRoster({ operator: definition }, []));
  expect(registry.validate('operator', definition)).toBeNull();
  expect(registry.profiles.get('operator')).toMatchObject({
    disabledSubagentRoles: ['reviewer'],
    specialists: { 'docs-reviewer': specialist },
  });
  expect(registry.profiles.get('investigator')?.specialists).toBeUndefined();
  expect(
    new AgentRegistry([], null).validate('operator', definition),
  ).toContain('docs-reviewer');
  for (const specialists of [
    { reviewer: specialist },
    { constructor: specialist },
    { 'bad name': specialist },
    { docs: { ...specialist, description: ' ' } },
    { docs: { ...specialist, baseRole: 'other' } },
    { docs: { ...specialist, readOnly: false } },
    { docs: { ...specialist, routing: 'fast' } },
    Object.fromEntries(
      Array.from({ length: 13 }, (_, i) => [`type${i}`, specialist]),
    ),
  ]) {
    expect(
      AgentDefinitionSchema.safeParse({ ...empty, specialists }).success,
    ).toBe(false);
  }
  for (const disabledSubagentRoles of [['other'], ['planner', 'planner']])
    expect(
      AgentDefinitionSchema.safeParse({ ...empty, disabledSubagentRoles })
        .success,
    ).toBe(false);
});

test('only registered Inky designs are accepted by name', () => {
  for (const sprite of ['inky', 'aurora', 'abyss', 'captain'] as const)
    expect(AgentDefinitionSchema.parse({ ...empty, sprite }).sprite).toBe(
      sprite,
    );
  expect(
    AgentDefinitionSchema.safeParse({ ...empty, sprite: 'other' }).success,
  ).toBe(false);
});

test('catalogue provides help for every agent, role, and communication setting', () => {
  const settings = new AgentRegistry([], null).catalogue().settings;
  if (!settings) throw new Error('missing agent settings metadata');
  expect(Object.keys(settings).sort()).toEqual(
    [
      ...Object.keys(AgentDefinitionSchema.shape),
      'instructions',
      'routing',
      'thinking',
      'maxTurns',
      'model',
      ...Object.keys(CommunicationPreferencesSchema.shape).map(
        (key) => `communication.${key}`,
      ),
    ].sort(),
  );
  for (const setting of Object.values(settings)) {
    expect(setting.label.trim()).not.toBe('');
    expect(setting.description.trim()).not.toBe('');
    for (const option of setting.options ?? []) {
      expect(option.label.trim()).not.toBe('');
      expect(option.description.trim()).not.toBe('');
    }
  }
  expect(settings.routing?.options?.map(({ value }) => value)).toEqual([
    'parent',
    'fast',
    'cross-family',
  ]);
  expect(settings.thinking?.options?.map(({ value }) => value)).toEqual([
    'off',
    'minimal',
    'low',
    'medium',
    'high',
    'xhigh',
  ]);
  const roleDefaults = AgentDefinitionSchema.shape.subagentDefaults.unwrap();
  const accepts = (value: unknown) =>
    roleDefaults.safeParse({ researcher: value }).success;
  for (const { value } of settings.routing?.options ?? [])
    expect(accepts({ routing: value })).toBe(true);
  for (const { value } of settings.thinking?.options ?? [])
    expect(accepts({ thinking: value })).toBe(true);
  const { min, max } = settings.maxTurns ?? {};
  if (min === undefined || max === undefined)
    throw new Error('missing turn bounds');
  expect(accepts({ maxTurns: min })).toBe(true);
  expect(accepts({ maxTurns: max })).toBe(true);
  expect(accepts({ maxTurns: min - 1 })).toBe(false);
  expect(accepts({ maxTurns: max + 1 })).toBe(false);
  for (const key of [
    'routing',
    'thinking',
    'maxTurns',
    'model',
    'defaultModel',
  ]) {
    expect(settings[key]?.defaultValue).toBeUndefined();
  }
  expect(settings['communication.verbosity']?.defaultValue).toBe('concise');
  expect(settings['communication.progress']?.defaultValue).toBe('milestones');
});

test('team choices narrow named peers without granting access or hiding eligible alternatives from the editor', () => {
  const registry = new AgentRegistry([], null);
  const parent = { ...empty, tools: ['read', 'subagent_*'], teammates: [] };
  registry.loadRoster(
    fixtureRoster(
      { coordinator: parent, checker: empty, plain: { ...empty, tools: [] } },
      [],
    ),
  );
  const options = registry.catalogue().agents;
  const coordinator = options.find((a) => a.id === 'coordinator')!;
  expect(registry.profiles.get('coordinator')?.teammates).toEqual([]);
  expect(coordinator.peerOptions?.map((p) => p.id)).not.toContain('operator');
  expect(registry.profiles.get('checker')?.teammates).toBeUndefined();
  expect(coordinator.peerOptions?.map((p) => p.id)).not.toContain(
    'coordinator',
  );
  expect(
    coordinator.peerOptions?.find((p) => p.id === 'checker')?.roles,
  ).toContain('reviewer');
  expect(
    options
      .find((a) => a.id === 'plain')
      ?.peerOptions?.find((p) => p.id === 'coordinator'),
  ).toMatchObject({ roles: [], reason: expect.any(String) });
  expect(
    registry.validate('coordinator', { ...parent, teammates: ['coordinator'] }),
  ).toMatch(/own teammate/);
  expect(
    registry.validate('coordinator', { ...parent, teammates: ['missing'] }),
  ).toMatch(/current roster/);
  expect(
    registry.validate('coordinator', { ...parent, teammates: ['checker'] }),
  ).toBeNull();
  expect(
    AgentDefinitionSchema.safeParse({
      ...parent,
      teammates: ['checker', 'checker'],
    }).success,
  ).toBe(false);
});

test('restricted integrations are exact, owner-only and never general grants', () => {
  const voice = [
    'elevenlabs_account_get_usage',
    'elevenlabs_creative_list_voices',
    'elevenlabs_creative_generate_speech',
    'elevenlabs_creative_generate_in_flow',
    'elevenlabs_creative_get_flow_run_status',
    'elevenlabs_creative_get_flow_node_types',
    'elevenlabs_creative_get_model_guide',
    'elevenlabs_creative_get_flow',
    'elevenlabs_creative_show_flow_results',
  ];
  const denied = [
    'elevenlabs_*',
    'elevenlabs_other',
    'site_*',
    'site_delete',
    'site_set_visibility',
    'bash',
    'kthx_deployApp',
  ];
  const registry = new AgentRegistry([], null, [], undefined, [], [], {
    available: () => [...voice, ...denied],
    privatePrefixes: ['elevenlabs_'],
  });
  const roster = fixtureRoster({}, []);
  const disco = {
    capabilities: scopedCapabilities(),
    definition: { ...empty, tools: ['read'] },
  };
  registry.loadRoster({ ...roster, entries: { ...roster.entries, disco } });
  expect(registry.profiles.get('disco')?.privateMcp).toEqual([]);
  const definition = {
    ...empty,
    tools: [...voice, 'site_create', 'site_read_files', 'site_write_files'],
  };
  expect(
    registry.validate(
      'disco',
      { ...definition, siteAccess: { allowedSites: ['radio'] } },
      true,
    ),
  ).toMatch(/Site Access/);
  expect(registry.validate('disco', definition)).toMatch(/owner/);
  expect(registry.validate('disco', definition, true)).toBeNull();
  for (const tool of denied)
    expect(
      registry.validate('disco', { ...empty, tools: [tool] }, true),
    ).not.toBeNull();
  registry.loadRoster({
    ...roster,
    entries: { ...roster.entries, disco: { ...disco, definition } },
  });
  const profile = registry.profiles.get('disco')!;
  expect(profile.privateMcp).toEqual(voice);
  expect(profile.tools.mcp).toEqual([]);
  expect(profile.grants.kthxSites).toBe(false);
  expect(profile.privateSiteTools).toHaveLength(3);
  registry.loadRoster({
    ...roster,
    entries: {
      ...roster.entries,
      disco: {
        ...disco,
        definition: {
          ...definition,
          siteAccess: { allowedSites: ['radio'], maxRole: 'viewer' },
        },
      },
    },
  });
  expect(registry.profiles.get('disco')?.siteAccess).toBeUndefined();
  const saved = registry
    .catalogue()
    .agents.find((agent) => agent.id === 'disco')!.definition;
  expect(saved.siteAccess).toBeUndefined();
  expect(registry.validate('disco', saved, true)).toBeNull();
  expect(registry.validate('disco', empty)).toMatch(/owner/);
});

test('installation access follows the full V4 binding, never a name or a composed chat slot', () => {
  const registry = new AgentRegistry([], null);
  const roster = initialRoster();
  const current = roster.entries[roster.defaultAgent]!;
  expect(roster.retired).toEqual([]);
  expect(() => registry.defaultAgent()).toThrow('roster');
  const entries = {
    active: current,
    operator: { ...current, definition: empty },
    investigator: agentEntry(empty),
  };
  registry.loadRoster({ ...roster, defaultAgent: 'active', entries });
  const active = registry.profiles.get('active')!;
  const named = registry.profiles.get('operator')!;
  expect(active.installationAuthority).toBe(true);
  expect(active.enginePolicy?.role).toBe('admin');
  expect(profileWithin(active, named)).toBe(false);
  for (const profile of [
    named,
    registry.profiles.get('investigator')!,
    composePersonalChat(active, named),
  ]) {
    expect(profile.installationAuthority).toBe(false);
    expect(profile.enginePolicy?.role).toBe('viewer');
  }
  registry.loadRoster({
    ...roster,
    defaultAgent: 'active',
    entries: {
      ...entries,
      active: {
        ...current,
        capabilities: {
          ...current.capabilities,
          grants: { ...current.capabilities.grants, vault: false },
        },
      },
    },
  });
  expect(registry.profiles.get('active')?.installationAuthority).toBe(false);
  expect(registry.profiles.get('active')?.enginePolicy?.role).toBe('viewer');
});

test('custom agents switch cleanly between Owner and Member tiers and normalize legacy readonly subagents', () => {
  const registry = new AgentRegistry([], null);
  const roster = fixtureRoster(
    {
      helper: { ...empty, accessTier: 'owner' },
      household: { ...empty, accessTier: 'member' },
    },
    [],
  );
  roster.entries.legacy = {
    capabilities: {
      ...roster.entries.household!.capabilities,
      tools: {
        ...roster.entries.household!.capabilities.tools,
        subagents: 'readonly',
      },
    },
    definition: { ...empty, tools: ['read', 'subagent_*'] },
  };
  registry.loadRoster(roster);
  expect(registry.profiles.get('legacy')?.tools.subagents).toBe(true);
  expect(registry.profiles.get('helper')?.grants).toEqual(
    registry.profiles.get('operator')?.grants,
  );
  expect(registry.profiles.get('household')?.grants).toEqual({
    kube: null,
    github: false,
    ssh: false,
    talos: false,
    kthxSites: true,
    switchboard: false,
    vault: true,
  });
  const switched = agentEntry(
    { ...empty, accessTier: 'owner', tools: ['read', 'bash', 'kthx_*'] },
    roster.entries.household,
  );
  expect(switched.capabilities.grants.kube).toBe('admin');
  expect(switched.capabilities.tools.subagents).toBe(true);
  expect(
    registry.validate('household', {
      ...empty,
      accessTier: 'owner',
      tools: ['read', 'bash', 'kthx_*'],
    }),
  ).toBeNull();
  expect(
    registry.catalogue().agents.find((a) => a.id === 'household')?.accessTier,
  ).toBe('member');
  expect(
    registry.catalogue().agents.find((a) => a.id === 'helper')?.accessTier,
  ).toBe('owner');
});

test('retired skills do not block edits or turn explicit selections into inheritance', () => {
  const agents = new AgentRegistry(['current'], null);
  const saved = { ...empty, skills: ['retired', 'current'] };
  agents.loadRoster(fixtureRoster({ notes: saved }, []));
  const edited = agents
    .catalogue()
    .agents.find((a) => a.id === 'notes')!.definition;
  expect(edited.skills).toEqual(['current']);
  expect(agents.validate('notes', edited)).toBeNull();
  expect(agents.validate('notes', saved)).toBe('unknown skill: retired');
  expect(
    agents.editorDefinition({ ...empty, skills: ['retired'] }, true).skills,
  ).toEqual([]);
  expect(agents.editorDefinition(empty, false).skills).toBeNull();
});

test('publishing migrates to an explicit tool and never follows a name or inherited defaults', () => {
  const registry = new AgentRegistry([], null);
  const roster = fixtureRoster(
    {
      'disco-studio': { ...empty, tools: null },
      station: {
        ...empty,
        accessTier: 'owner',
        radioPublishing: true,
        tools: null,
      },
    },
    [],
  );
  registry.loadRoster(roster);
  expect(
    registry.profiles.get('disco-studio')?.radioPublishing,
  ).toBeUndefined();
  const station = registry.catalogue().agents.find((a) => a.id === 'station')!;
  expect(station.tools).not.toContain('radio_publish');
  expect(station.definition.tools).toEqual([...station.tools, 'radio_publish']);
  expect(station.definition.radioPublishing).toBeUndefined();
  expect(registry.validate('station', station.definition, true)).toBeNull();
  expect(
    registry.validate('station', { ...station.definition, tools: [] }, false),
  ).toMatch(/owner/);
  expect(
    registry.validate(
      'station',
      { ...station.definition, accessTier: 'member' },
      true,
    ),
  ).not.toBeNull();
  expect(
    registry.validate(
      'station',
      { ...station.definition, tools: ['radio_publish', 'radio_folly'] },
      true,
    ),
  ).not.toBeNull();
});
