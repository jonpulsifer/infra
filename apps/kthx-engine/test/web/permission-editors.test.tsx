import { expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Screen, titleOf } from '../../src/web/app.tsx';
import { AgentsTab } from '../../src/web/views/mate/agents.tsx';
import { AutomationEditor } from '../../src/web/views/mate/automation-editor.tsx';
import { Connectors } from '../../src/web/views/mate/connectors.tsx';
import type { ScheduledAutomation } from '../../src/web/views/mate/lib/types.ts';
import { type FakeNode, installDomShim } from '../harness/dom.ts';
import { chooseMenuOption } from '../harness/picker.ts';

function nodes(node: FakeNode): FakeNode[] {
  return [node, ...node.childNodes.flatMap(nodes)];
}
function props(node: FakeNode) {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))!;
  return Reflect.get(node, key) as {
    value: string;
    disabled?: boolean;
    onClick(event?: unknown): void;
    onChange(event: unknown): void;
    onSubmit(event: unknown): void;
  };
}

async function edit(
  editor: ReactNode,
  change: (root: FakeNode, body: FakeNode) => void | Promise<void>,
  template = false,
  denied = false,
  siteTools: string[] = [],
) {
  const dom = installDomShim();
  const container = dom.document.createElement('div');
  const root = createRoot(container as unknown as Element);
  const original = globalThis.fetch;
  const catalogue = {
    radioConfigured: true,
    terminalTargets: ['forge.example.ts.net', 'homepi4.example.ts.net'],
    models: ['fast'],
    subagentRoles: [
      {
        id: 'researcher',
        modelTier: 'fast',
        instructions: 'Check original sources.',
        defaultIsolation: 'shared',
        readOnly: true,
        defaultMaxTurns: 12,
      },
    ],
    agents: [
      {
        id: 'helper',
        mode: 'interactive',
        builtIn: false,
        workspace: template ? 'deployment' : 'repositories',
        inheritedGithubPolicy: template
          ? {
              mode: 'selected',
              repos: [
                { repo: 'lab/notes', preset: 'contribute' },
                { repo: 'lab/wiki', preset: 'read' },
              ],
            }
          : undefined,
        tools: ['subagent_*', 'weather_*', ...siteTools],
        mcpPatterns: ['weather_*', 'tides_*'],
        privateMcpPrefixes: ['kthx_', 'elevenlabs_'],
        definition: {
          prompt: '',
          setup: '',
          tools: null,
          skills: null,
          repositories: [],
          ...(denied ? { githubPolicy: { mode: 'none', repos: [] } } : {}),
          enginePolicy: { role: 'viewer', allowedCommands: ['listApps'] },
          siteAccess: { maxRole: 'viewer' },
        },
      },
    ],
    repositories: [],
    skills: [],
    customTools: [],
  };
  const writes: unknown[] = [];
  try {
    globalThis.fetch = (async (input, init) => {
      if (String(input).endsWith('/admin/connectors'))
        return Response.json({
          canGrantPrivateMcp: true,
          servers: [
            {
              name: 'kthx',
              online: true,
              tools: ['kthx_listApps', 'kthx_deleteApp', 'kthx_crewSaveAgent'],
              localTools: ['kthx_crewSaveAgent'],
            },
            {
              name: 'tides',
              label: 'Tide tables',
              online: true,
              tools: ['tides_today', 'tides_later'],
            },
            {
              name: 'weather',
              label: 'Weather',
              online: true,
              tools: ['weather_current', 'weather_forecast'],
            },
            {
              name: 'elevenlabs',
              online: true,
              connected: true,
              enabled: ['elevenlabs_voices', 'elevenlabs_flows'],
              flowHelpers: ['elevenlabs_flows', 'elevenlabs_generate'],
              tools: [
                'elevenlabs_voices',
                'elevenlabs_generate',
                'elevenlabs_flows',
              ],
            },
          ],
        });
      if (String(input).endsWith('/github/repositories'))
        return Response.json({
          configured: true,
          repositories: ['team/notes', 'lab/notes', 'lab/wiki'].map(
            (fullName) => ({ fullName, private: true, defaultBranch: 'main' }),
          ),
        });
      if (String(input).endsWith('/listAppRows'))
        return Response.json({
          ok: true,
          value: {
            rows: [
              { kind: 'app', app: { name: 'one' } },
              { kind: 'app', app: { name: 'two' } },
              { kind: 'site', site: { name: 'notes' } },
            ],
            sites: { state: 'ok' },
            next: null,
          },
        });
      if (init?.method === 'PUT') writes.push(JSON.parse(String(init.body)));
      return Response.json(catalogue);
    }) as typeof fetch;
    await act(async () => root.render(editor));
    await change(container, dom.document.body);
    await act(async () => {
      props(nodes(container).find((n) => n.tagName === 'FORM')!).onSubmit({
        preventDefault() {},
      });
    });
    expect(writes).toHaveLength(1);
    return writes[0];
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = original;
    dom.restore();
  }
}

test('editing a schedule preserves custom presets, all repositories, site limits and command scope', async () => {
  const saved: ScheduledAutomation = {
    id: 'nightly',
    title: 'Nightly',
    prompt: 'Check',
    profile: 'helper',
    enabled: true,
    schedule: { time: '02:00', timezone: 'UTC', weekday: null },
    githubPolicy: {
      mode: 'selected',
      repos: [
        {
          repo: 'team/one',
          preset: 'custom',
          permissions: { contents: 'read' },
        },
        { repo: 'team/two', preset: 'read' },
      ],
    },
    enginePolicy: {
      role: 'viewer',
      allowedApps: ['one'],
      allowedCommands: ['listApps'],
    },
    siteAccess: { maxRole: 'viewer', allowedSites: ['notes'] },
  };
  const result = await edit(
    <AutomationEditor
      id={saved.id}
      catalogue={{ profiles: ['helper'], automations: [saved] }}
      onNavigate={() => {}}
    />,
    (root) => {
      const title = nodes(root).find(
        (n) => n.getAttribute('id') === 'automation-name',
      )!;
      act(() => props(title).onChange({ target: { value: 'New title' } }));
    },
  );
  expect(result).toMatchObject({
    title: 'New title',
    githubPolicy: saved.githubPolicy,
    enginePolicy: saved.enginePolicy,
    siteAccess: saved.siteAccess,
  });
});

test('MCP permissions snapshot the full filtered group and keep private picks separate from local tool changes', async () => {
  const result = await edit(<AgentsTab />, async (root) => {
    const toggle = (tool: string) => {
      const label = nodes(root).find(
        (n) => n.tagName === 'LABEL' && n.textContent === tool,
      )!;
      const input = nodes(label).find((n) => n.tagName === 'INPUT')!;
      act(() => props(input).onChange({ target: { checked: true } }));
    };
    expect(root.textContent).toContain('MCP tools');
    expect(root.textContent).not.toContain('elevenlabs_generate');
    expect(root.textContent).not.toContain('kthx_crewSaveAgent');
    const search = nodes(root).find(
      (n) => n.getAttribute('aria-label') === 'Search Weather tools',
    )!;
    act(() => props(search).onChange({ target: { value: 'forecast' } }));
    expect(root.textContent).not.toContain('weather_current');
    expect(root.textContent).toContain('Tide tables');
    toggle('weather_forecast');
    toggle('tides_today');
    toggle('kthx_listApps');
    toggle('elevenlabs_voices');
    const reset = nodes(root).find(
      (n) => n.tagName === 'BUTTON' && n.textContent === 'Reset local tools',
    )!;
    act(() => props(reset).onClick());
  });
  expect(result).toMatchObject({
    tools: [
      'subagent_*',
      'weather_current',
      'tides_today',
      'kthx_listApps',
      'elevenlabs_voices',
    ],
    enginePolicy: { role: 'viewer', allowedCommands: ['listApps'] },
  });
});

test('agent Flow shortcut adds only connector-approved tools without clearing other groups', async () => {
  const result = await edit(<AgentsTab />, async (root) => {
    const button = nodes(root).find(
      (n) => n.tagName === 'BUTTON' && n.textContent === 'Add Flow helpers (1)',
    )!;
    act(() => props(button).onClick());
  });
  expect(result).toMatchObject({
    tools: ['subagent_*', 'weather_*', 'elevenlabs_flows'],
  });
});

test('bulk agent grants snapshot only eligible tools, including those hidden by search', async () => {
  const result = await edit(<AgentsTab />, async (root) => {
    for (const name of ['elevenlabs', 'kthx']) {
      const group = nodes(root).find(
        (n) => n.getAttribute('aria-label') === `${name} tools`,
      )!;
      const search = nodes(group).find((n) => n.tagName === 'INPUT')!;
      act(() => props(search).onChange({ target: { value: 'voices' } }));
      expect(group.textContent).not.toContain('All including future');
      const select = nodes(group).find(
        (n) => n.tagName === 'BUTTON' && n.textContent === 'Select all tools',
      )!;
      expect(props(select).disabled).toBe(false);
      act(() => props(select).onClick());
    }
  });
  expect(result).toMatchObject({
    tools: [
      'subagent_*',
      'weather_*',
      'elevenlabs_voices',
      'elevenlabs_flows',
      'kthx_listApps',
      'kthx_deleteApp',
    ],
    enginePolicy: { role: 'viewer', allowedCommands: ['listApps'] },
  });
});

test('the owner can confirm unchanged ElevenLabs picks once for restricted agents', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const original = globalThis.fetch;
  const helper = 'elevenlabs_creative_get_flow_node_types';
  const saved: unknown[] = [];
  try {
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        saved.push(JSON.parse(String(init.body)));
        return Response.json({ ok: true });
      }
      return Response.json({
        servers: [
          {
            name: 'elevenlabs',
            connected: true,
            online: true,
            tools: [helper, 'elevenlabs_creative_generate_speech'],
            enabled: [helper],
            reviewAgentTools: saved.length === 0,
          },
        ],
      });
    }) as unknown as typeof fetch;
    await act(async () => root.render(<Connectors />));
    const button = (label: string) =>
      props(
        nodes(host).find(
          (n) => n.tagName === 'BUTTON' && n.textContent === label,
        )!,
      );
    expect(saved).toHaveLength(0);
    expect(host.textContent).toContain(helper);
    expect(host.textContent).not.toContain(
      'elevenlabs_creative_generate_speech',
    );
    expect(button('Confirm tools').disabled).toBe(false);
    await act(async () => button('Confirm tools').onClick());
    expect(saved).toEqual([{ tools: [helper], approvedForAgents: true }]);
    expect(button('Save tools').disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = original;
    dom.restore();
  }
});

test('the owner saves only the selected ElevenLabs tools', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const original = globalThis.fetch;
  const tools = [
    'elevenlabs_creative_generate_in_flow',
    'elevenlabs_creative_get_flow_run_status',
    'elevenlabs_creative_get_flow',
    'elevenlabs_transcripts',
  ];
  let saved: string[] = [];
  try {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (
        init?.method === 'PUT' &&
        String(url).endsWith('/admin/connectors/elevenlabs/tools')
      ) {
        saved = JSON.parse(String(init.body)).tools;
        return Response.json({ ok: true });
      }
      return Response.json({
        servers: [
          {
            name: 'elevenlabs',
            connected: true,
            online: true,
            tools,
            enabled: saved,
            descriptions: {
              elevenlabs_creative_generate_in_flow: 'Produce audio',
            },
            flowHelpers: ['elevenlabs_creative_get_flow'],
          },
        ],
      });
    }) as unknown as typeof fetch;
    await act(async () => root.render(<Connectors />));
    const save = () =>
      props(
        nodes(host).find(
          (n) => n.tagName === 'BUTTON' && n.textContent === 'Save tools',
        )!,
      );
    expect(save().disabled).toBe(true);
    const search = nodes(host).find(
      (n) => n.getAttribute('aria-label') === 'Search ElevenLabs tools',
    )!;
    act(() => props(search).onChange({ target: { value: 'produce' } }));
    expect(host.textContent).not.toContain('elevenlabs_transcripts');
    expect(host.textContent).toContain('Produce audio');
    const first = nodes(host).find(
      (n) => n.tagName === 'INPUT' && n !== search,
    )!;
    act(() => props(first).onChange({ target: { checked: true } }));
    await act(async () => save().onClick());
    expect(saved).toEqual([tools[0]!]);
    expect(save().disabled).toBe(true);
    const add = nodes(host).find(
      (n) => n.tagName === 'BUTTON' && n.textContent === 'Add Flow helpers (1)',
    )!;
    act(() => props(add).onClick());
    await act(async () => save().onClick());
    expect(saved).toEqual([tools[0]!, tools[2]!]);
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = original;
    dom.restore();
  }
});

test('Connections displays read-only server status and filters tools', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const original = globalThis.fetch;
  const tools = Array.from({ length: 300 }, (_, i) => `weather_station_${i}`);
  try {
    globalThis.fetch = (async () =>
      Response.json({
        servers: [
          { name: 'weather', online: true, tools },
          { name: 'kthx', online: true, tools: ['kthx_listApps'] },
        ],
      })) as unknown as typeof fetch;
    await act(async () => root.render(<Connectors />));
    expect(host.textContent).toContain('2 of 2 MCP servers online');
    expect(host.textContent).toContain('weather_station_299');
    expect(host.textContent).toContain('kthx_listApps');
    const search = nodes(host).find(
      (n) => n.getAttribute('aria-label') === 'Search Weather tools',
    )!;
    act(() => props(search).onChange({ target: { value: 'station_299' } }));
    expect(host.textContent).not.toContain('weather_station_298');
    expect(host.textContent).toContain('weather_station_299');
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = original;
    dom.restore();
  }
});

test('template grants preserve other repositories without changing checkout', async () => {
  const result = await edit(
    <AgentsTab />,
    (root) => {
      const picker = nodes(root).find(
        (n) => n.getAttribute('aria-label') === 'GitHub access for lab/notes',
      )!;
      expect(props(picker).value).toBe('contribute');
      act(() => props(picker).onChange({ target: { value: 'maintain' } }));
    },
    true,
  );
  expect(result).toMatchObject({
    repositories: [],
    setup: '',
    githubPolicy: {
      mode: 'selected',
      repos: [
        { repo: 'lab/notes', preset: 'maintain' },
        { repo: 'lab/wiki', preset: 'read' },
      ],
    },
  });
});

test('template grants stay inherited until explicitly changed', async () => {
  const result = await edit(<AgentsTab />, () => {}, true);
  expect(result).not.toHaveProperty('githubPolicy');
});

test('GitHub picker searches selected and available repos and keeps filtered grants', async () => {
  const result = await edit(<AgentsTab />, async (root) => {
    const field = (label: string) =>
      nodes(root).find((n) => n.getAttribute('aria-label') === label);
    function select(label: string, value: string) {
      act(() => props(field(label)!).onChange({ target: { value } }));
    }
    function filter(label: string) {
      act(() =>
        props(
          nodes(root).find(
            (n) => n.tagName === 'BUTTON' && n.textContent === label,
          )!,
        ).onClick(),
      );
    }
    select('Repository owner', 'lab');
    expect(field('GitHub access for team/notes')).toBeUndefined();
    select('GitHub access for lab/notes', 'contribute');
    filter('Not selected');
    expect(field('GitHub access for lab/notes')).toBeUndefined();
    select('GitHub access for lab/wiki', 'read');
    filter('Selected');
    select('Filter repositories', 'LAB notes');
    expect(field('GitHub access for lab/wiki')).toBeUndefined();
    expect(props(field('GitHub access for lab/notes')!).value).toBe(
      'contribute',
    );
  });
  expect(result).toMatchObject({
    githubPolicy: {
      mode: 'selected',
      repos: [
        { repo: 'lab/notes', preset: 'contribute' },
        { repo: 'lab/wiki', preset: 'read' },
      ],
    },
  });
});

test('site tools use the agent identity and do not save a second set of grants', async () => {
  const result = await edit(
    <AgentsTab />,
    (root) => {
      expect(root.textContent).not.toContain('Site role ceiling');
      expect(root.textContent).not.toContain('Read-only source');
      expect(root.textContent).not.toContain('site_write_files');
      expect(root.textContent).toContain('helper-agent@kthx.dev');
      expect(root.textContent).not.toContain(
        'Publish and roll back the physical radio feed',
      );
      expect(root.textContent).toContain('Editor to write');
      for (const label of ['Read site files', 'Write site files']) {
        const field = nodes(root).find(
          (n) => n.tagName === 'LABEL' && n.textContent === label,
        )!;
        const input = nodes(field).find((n) => n.tagName === 'INPUT')!;
        act(() => props(input).onChange({ target: { checked: true } }));
      }
      const reset = nodes(root).find(
        (n) => n.tagName === 'BUTTON' && n.textContent === 'Reset local tools',
      )!;
      act(() => props(reset).onClick());
    },
    false,
    false,
    ['site_read_files', 'site_create', 'site_write_files'],
  );
  expect(result).toMatchObject({
    tools: ['subagent_*', 'weather_*', 'site_read_files', 'site_write_files'],
  });
  expect(result).not.toHaveProperty('siteAccess');
});

test('live app and site picks save names without changing the command scope', async () => {
  const result = await edit(
    <AgentsTab />,
    async (root, body) => {
      const picker = (label: string) =>
        nodes(root).find((n) => n.getAttribute('aria-label') === label)!;
      await chooseMenuOption(picker('Add apps'), body, 'one');
      await chooseMenuOption(picker('Add apps'), body, 'two');
      await chooseMenuOption(picker('Add sites'), body, 'notes');
    },
    false,
    false,
    ['site_*'],
  );
  expect(result).toMatchObject({
    enginePolicy: {
      role: 'viewer',
      allowedCommands: ['listApps'],
      allowedApps: ['one', 'two'],
    },
    siteAccess: { maxRole: 'viewer', allowedSites: ['notes'] },
  });
});

test('create an agent from a prompt starter and schedule it without reselecting it', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const original = globalThis.fetch;
  const agents: {
    id: string;
    definition: unknown;
    tools: string[];
    builtIn: boolean;
    mode: string;
  }[] = [];
  const writes: unknown[] = [];
  const render = (path: string) =>
    root.render(<Screen path={path} onNavigate={render} />);
  const click = (label: string) =>
    act(async () => {
      props(
        nodes(host).find(
          (n) => n.tagName === 'BUTTON' && n.textContent === label,
        )!,
      ).onClick();
    });
  const submit = () =>
    act(async () => {
      props(nodes(host).find((n) => n.tagName === 'FORM')!).onSubmit({
        preventDefault() {},
      });
    });
  try {
    globalThis.fetch = (async (input, init) => {
      const path = String(input);
      if (path.endsWith('/me'))
        return Response.json({
          person: { admin: true, id: 'me' },
          canManageAgents: true,
        });
      if (path.endsWith('/agents/reviewer/preview')) {
        const { channel, definition, mockRequester } = JSON.parse(
          String(init?.body),
        );
        return Response.json([
          {
            tier: 1,
            title: 'Guardrails',
            source: 'Hardcoded',
            text: 'Verify scope.',
          },
          {
            tier: 5,
            title: 'Agent Prompt',
            source: 'Configured',
            text: 'Lead with the outcome.',
          },
          {
            tier: 5,
            title: 'Persona',
            source: 'Configured',
            text:
              channel +
              ': ' +
              definition.persona +
              (mockRequester === null ? ' (background)' : ''),
          },
        ]);
      }
      if (path.endsWith('/agents/reviewer')) {
        const definition = JSON.parse(String(init?.body));
        writes.push(definition);
        const existing = agents.find((agent) => agent.id === 'reviewer');
        if (existing) existing.definition = definition;
        else
          agents.push({
            id: 'reviewer',
            definition,
            tools: [],
            builtIn: false,
            mode: 'interactive',
          });
      }
      if (path.includes('/admin/agents'))
        return Response.json({
          agents,
          settings: {
            teammates: { label: 'Team', description: 'Named assignments' },
          },
          defaultPersonas: {
            deployment: 'Deployment persona.',
            repositories: 'Repository persona.',
          },
          customTools: [],
          skills: [],
          repositories: [],
        });
      if (path.endsWith('/automations')) {
        if (init?.method === 'POST') writes.push(JSON.parse(String(init.body)));
        return Response.json({
          automations: [],
          profiles: ['operator', 'reviewer'],
        });
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    const path = '/agents';
    await act(async () => render(path));
    expect(titleOf(path)).toContain('Agents');
    expect(host.textContent).not.toContain('Administration');
    expect(host.textContent).not.toContain('Chat settings tabs');
    expect(
      nodes(host)
        .filter((node) => node.tagName === 'H1')
        .map((node) => node.textContent),
    ).toEqual(['Agents']);
    expect(host.childNodes[0]?.classList.contains('max-w-none')).toBe(true);
    expect(host.textContent).toContain('Built-in calls');
    expect(host.textContent).toContain('Could not load Voice');
    expect(host.textContent).not.toContain('Agent ID');
    await click('New agent');
    await act(async () =>
      props(
        nodes(host).find(
          (n) => n.getAttribute('placeholder') === 'docs-reviewer',
        )!,
      ).onChange({ target: { value: 'reviewer' } }),
    );
    const instructions = () =>
      props(
        nodes(host).find((n) =>
          n.getAttribute('placeholder')?.startsWith('How should this agent'),
        )!,
      );
    const toggle = async (checked: boolean) =>
      act(async () =>
        props(
          nodes(host).find(
            (n) =>
              n.tagName === 'INPUT' &&
              n.parentNode?.textContent?.includes('Inherit default persona'),
          )!,
        ).onChange({ target: { checked } }),
      );
    expect(instructions().value).toBe('');
    await toggle(false);
    await click('Reviewer');
    const custom = `Careful reviewer. ${instructions().value}`;
    await act(async () =>
      instructions().onChange({ target: { value: custom } }),
    );
    const narration = nodes(host).find(
      (n) =>
        n.tagName === 'SELECT' &&
        n.parentNode?.textContent?.includes('Label tool use in web chat'),
    )!;
    await act(async () =>
      props(narration).onChange({ target: { value: 'false' } }),
    );
    await click('Delegation');
    const allowAll = nodes(host).find(
      (n) =>
        n.tagName === 'INPUT' &&
        n.parentNode?.textContent.includes('Allow all eligible agents'),
    )!;
    expect(host.textContent).toContain(
      'Choose individual agents after creation.',
    );
    act(() => props(allowAll).onChange({ currentTarget: { checked: false } }));
    await click('Review');
    await click('Preview effective system prompt');
    expect(dom.document.body.textContent).toContain('web: Careful reviewer.');
    expect(dom.document.body.textContent).toContain('Configured');
    const agentTier = nodes(dom.document.body).find(
      (n) => n.getAttribute('aria-label') === 'Tier 5',
    );
    expect(agentTier?.textContent).toContain('Lead with the outcome.');
    expect(
      nodes(dom.document.body).some(
        (n) => n.getAttribute('aria-label') === 'Tier 5',
      ),
    ).toBe(true);
    const background = nodes(dom.document.body).find(
      (n) =>
        n.tagName === 'INPUT' &&
        n.parentNode?.textContent?.includes('Background turn'),
    )!;
    await act(async () =>
      props(background).onChange({ target: { checked: true } }),
    );
    expect(dom.document.body.textContent).toContain(
      `web: ${custom} (background)`,
    );
    expect(writes).toHaveLength(0);
    const close = nodes(dom.document.body).find(
      (n) => n.getAttribute('aria-label') === 'Close',
    )!;
    await act(async () =>
      Reflect.apply(props(close).onClick, null, [{ defaultPrevented: false }]),
    );
    await submit();
    expect(writes[0]).toMatchObject({
      persona: custom,
      teammates: [],
      communication: { toolLabels: false },
      prompt: '',
      repositories: [],
      tools: null,
      skills: null,
    });
    expect(host.textContent).toContain('Agent saved.');
    await toggle(true);
    expect(instructions().value).toBe(custom);
    await submit();
    expect(writes[1]).not.toHaveProperty('persona');
    expect(writes[1]).toHaveProperty(
      'prompt',
      expect.stringContaining('Review changes'),
    );
    await click('Schedule');
    expect(host.textContent).toContain('New Automation');
    await click('Daily brief');
    await act(async () =>
      props(
        nodes(host).find((n) => n.getAttribute('id') === 'automation-name')!,
      ).onChange({ target: { value: 'Brief' } }),
    );
    await submit();
    expect(writes[2]).toMatchObject({
      profile: 'reviewer',
      title: 'Brief',
      prompt: expect.stringContaining('24 hours'),
    });
    await act(async () => render('/mate/automations/new?agent=unavailable'));
    expect(host.textContent).toContain('Choose an agent…');
    await submit();
    expect(writes).toHaveLength(3);
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = original;
    dom.restore();
  }
});

test('agent deletion stays disabled until its site is reassigned', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const original = globalThis.fetch;
  const empty = {
    prompt: '',
    tools: null,
    skills: null,
    repositories: [],
    setup: '',
  };
  const catalogue = {
    agents: [
      {
        id: 'helper',
        mode: 'interactive',
        builtIn: false,
        tools: [],
        definition: empty,
      },
    ],
    repositories: [],
    skills: [],
    customTools: [],
  };
  const impact = {
    owner: 'helper-agent@kthx.dev',
    sites: ['notes'],
    blockers: [],
    recipients: [{ login: 'owner@example.com', label: 'Owner' }],
  };
  const writes: string[] = [];
  const button = (label: string) =>
    nodes(dom.document.body)
      .concat(nodes(host))
      .find((n) => n.tagName === 'BUTTON' && n.textContent === label)!;
  const click = (label: string) =>
    act(async () => props(button(label)).onClick());
  try {
    globalThis.fetch = (async (input, init) => {
      const path = String(input);
      if (path.endsWith('/admin/agents/helper')) {
        if (init?.method === 'POST') {
          writes.push('handoff');
          expect(JSON.parse(String(init.body))).toEqual({
            site: 'notes',
            recipient: 'owner@example.com',
          });
          return Response.json({ ...impact, sites: [] });
        }
        if (init?.method === 'DELETE') {
          writes.push('delete');
          return Response.json({ ...catalogue, agents: [] });
        }
        return Response.json(impact);
      }
      return Response.json(catalogue);
    }) as typeof fetch;
    await act(async () => root.render(<AgentsTab />));
    await click('Delete agent…');
    expect(button('Delete agent').hasAttribute('disabled')).toBe(true);
    const recipient = nodes(dom.document.body).find(
      (n) =>
        n.tagName === 'OPTION' &&
        n.getAttribute('value') === 'owner@example.com',
    )?.parentNode;
    expect(recipient).toBeDefined();
    act(() =>
      props(recipient!).onChange({ target: { value: 'owner@example.com' } }),
    );
    await click('Reassign');
    expect(button('Delete agent').hasAttribute('disabled')).toBe(false);
    await click('Delete agent');
    expect(writes).toEqual(['handoff', 'delete']);
    expect(host.textContent).not.toContain('helper');
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = original;
    dom.restore();
  }
});

test('agent saves only customized subagent fields', async () => {
  const result = await edit(<AgentsTab />, (root) => {
    const field = (label: string) =>
      nodes(root).find((n) => n.getAttribute('aria-label') === label)!;
    const set = (label: string, value: string) =>
      act(() => props(field(label)).onChange({ target: { value } }));
    for (const role of [
      'Researcher',
      'Planner',
      'Implementer',
      'Reviewer',
      'Verifier',
    ]) {
      expect(props(field(`${role} model`)).value).toBe('');
      expect(field(`${role} max turns`).getAttribute('min')).toBe('1');
      expect(field(`${role} max turns`).getAttribute('max')).toBe('80');
    }
    expect(root.textContent).toContain('Check original sources.');
    expect(root.textContent).toContain('Prefers a fast model');
    set('Coordinator flow guidance', 'Plan first');
    const displayName = nodes(root).find((n) =>
      n.getAttribute('id')?.endsWith('-name'),
    )!;
    act(() =>
      props(displayName).onChange({ target: { value: 'Coordinator' } }),
    );
    set('Researcher additional instructions', 'Include citations');
    set('Researcher model', 'route:parent');
    expect(field('Researcher model').parentNode?.textContent).toContain(
      'Uses the same model',
    );
    set('Reviewer model', 'fast');
    expect(field('Reviewer model').parentNode?.textContent).toContain(
      'Otherwise follows Auto',
    );
    set('Reviewer model', 'route:cross-family');
    expect(field('Reviewer model').parentNode?.textContent).toContain(
      'Tries a different model family',
    );
    set('Planner model', 'route:fast');
    expect(field('Planner model').parentNode?.textContent).toContain(
      'Prefers a fast model',
    );
    set('Planner model', '');
    set('Researcher model', 'fast');
    set('Researcher thinking', 'off');
    set('Planner thinking', 'high');
    set('Planner thinking', '');
    set('Verifier max turns', '80');
  });
  expect(result).toHaveProperty('delegationFlow', 'Plan first');
  expect(result).toHaveProperty('displayName', 'Coordinator');
  expect(result).toHaveProperty('subagentDefaults', {
    researcher: {
      model: 'fast',
      thinking: 'off',
      instructions: 'Include citations',
    },
    reviewer: { routing: 'cross-family' },
    verifier: { maxTurns: 80 },
  });
});

test('resetting all roles omits subagent defaults from the agent save', async () => {
  const result = await edit(<AgentsTab />, (root) => {
    const model = nodes(root).find(
      (n) => n.getAttribute('aria-label') === 'Reviewer model',
    )!;
    act(() => props(model).onChange({ target: { value: 'fast' } }));
    act(() =>
      props(
        nodes(root).find(
          (n) => n.tagName === 'BUTTON' && n.textContent === 'Reset to Auto',
        )!,
      ).onClick(),
    );
    expect(props(model).value).toBe('');
  });
  expect(result).not.toHaveProperty('subagentDefaults');
});

test('workbench links open the coordinator with its Subagents row expanded', async () => {
  const dom = installDomShim();
  const container = dom.document.createElement('div');
  const root = createRoot(container as unknown as Element);
  const original = globalThis.fetch;
  const path = '/settings/mate/agents?agent=operator&section=subagents';
  const render = (path: string) =>
    root.render(<Screen path={path} onNavigate={render} />);
  const row = () =>
    nodes(container).find(
      (n) => n.tagName === 'SUMMARY' && n.textContent.startsWith('Subagents'),
    )?.parentNode;
  try {
    globalThis.fetch = (async (_input) =>
      String(_input).endsWith('/me')
        ? Response.json({
            person: { admin: true, id: 'me' },
            canManageAgents: true,
          })
        : Response.json({
            agents: ['helper', 'operator'].map((id) => ({
              id,
              mode: 'interactive',
              tools: [],
              definition: {
                prompt: '',
                setup: '',
                tools: null,
                skills: null,
                repositories: [],
                delegationFlow: `Guide ${id}`,
              },
            })),
            repositories: [],
            skills: [],
            customTools: [],
          })) as typeof fetch;
    await act(async () => render(path));
    expect(titleOf(path)).toContain('Agents');
    expect(container.textContent).toContain('Save agent');
    expect(container.textContent).toContain('Display name');
    expect(row()?.hasAttribute('open')).toBe(true);
    expect(
      nodes(container).some(
        (n) =>
          n.getAttribute('role') === 'tab' && n.textContent === 'Subagents',
      ),
    ).toBe(false);
    const flow = nodes(container).find(
      (n) => n.getAttribute('aria-label') === 'Coordinator flow guidance',
    )!;
    expect(props(flow).value).toBe('Guide operator');
    await act(async () => render('/agents'));
    expect(row()?.hasAttribute('open')).toBe(false);
    globalThis.fetch = (async (_input) =>
      Response.json({
        agents: [{ id: 'helper' }],
        repositories: [],
      })) as typeof fetch;
    await act(async () =>
      root.render(
        <AgentsTab key="stale" openSubagents initialAgent="operator" />,
      ),
    );
    expect(container.textContent).toContain('is unavailable');
    expect(container.textContent).not.toContain('Save agent');
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = original;
    dom.restore();
  }
});

test('disabling all roles preserves independent specialist settings through Reset', async () => {
  const result = await edit(<AgentsTab />, (root) => {
    const field = (label: string) =>
      nodes(root).find(
        (n) =>
          n.getAttribute('aria-label') === label ||
          (n.tagName === 'BUTTON' && n.textContent === label),
      )!;
    const set = (label: string, value: string | boolean) =>
      act(() =>
        props(field(label)).onChange({ target: { value, checked: value } }),
      );
    expect(root.textContent).toContain('5 enabled');
    for (const id of ['constructor', 'planner', 'Bad id', 'x'.repeat(32)]) {
      set('Specialist ID', id);
      expect(field('Add specialist').hasAttribute('disabled')).toBe(true);
    }
    set('Specialist ID', 'fact-checker');
    act(() => props(field('Add specialist')).onClick());
    set('fact-checker description', '  Check claims  ');
    set('fact-checker base role', 'reviewer');
    set('Reviewer model', 'fast');
    set('fact-checker model', 'fast');
    set('fact-checker model', 'route:parent');
    set('fact-checker additional instructions', 'Cite sources');
    expect(root.textContent).toContain('6 enabled');
    for (const name of [
      'Researcher',
      'Planner',
      'Implementer',
      'Reviewer',
      'Verifier',
      'fact-checker',
    ])
      set(`Enable ${name}`, false);
    act(() => props(field('Reset to Auto')).onClick());
    expect(root.textContent).toContain('0 enabled');
  });
  expect(result).not.toHaveProperty('subagentDefaults');
  expect(result).toHaveProperty('disabledSubagentRoles', [
    'researcher',
    'planner',
    'implementer',
    'reviewer',
    'verifier',
  ]);
  expect(result).toHaveProperty('specialists', {
    'fact-checker': {
      baseRole: 'reviewer',
      description: 'Check claims',
      instructions: 'Cite sources',
      routing: 'parent',
      disabled: true,
    },
  });
});

test('re-enabling omits opt-outs and deletion requires confirmation', async () => {
  const result = await edit(<AgentsTab />, (root) => {
    const field = (label: string) =>
      nodes(root).find(
        (n) =>
          n.getAttribute('aria-label') === label ||
          (n.tagName === 'BUTTON' && n.textContent === label),
      )!;
    for (const value of ['notes', 'temp']) {
      act(() => props(field('Specialist ID')).onChange({ target: { value } }));
      act(() => props(field('Add specialist')).onClick());
      act(() =>
        props(field(`${value} description`)).onChange({
          target: { value: 'Take notes' },
        }),
      );
    }
    for (const checked of [false, true]) {
      for (const label of ['Enable notes', 'Enable Planner'])
        act(() => props(field(label)).onChange({ target: { checked } }));
      window.confirm = () => checked;
      act(() => props(field('Delete temp')).onClick());
      expect(Boolean(field('Delete temp'))).toBe(!checked);
    }
  });
  expect(result).not.toHaveProperty('disabledSubagentRoles');
  expect(result).toHaveProperty('specialists', {
    notes: { baseRole: 'researcher', description: 'Take notes' },
  });
});

test('the picker stages a persona, tool and color without changing agent permissions', async () => {
  const result = await edit(<AgentsTab />, async (root, body) => {
    const click = async (label: string) => {
      const button = [...nodes(root), ...nodes(body)].find(
        (n) =>
          n.tagName === 'BUTTON' &&
          (n.getAttribute('aria-label') === label || n.textContent === label),
      );
      if (!button) throw Error(`Missing button: ${label}`);
      await act(async () =>
        props(button).onClick({ currentTarget: button, preventDefault() {} }),
      );
    };
    await click('Choose avatar');
    for (const name of ['Inky', 'Claws', 'Volt', 'Privateer', 'Rust', 'Bones'])
      await click(name);
    await click('wand');
    await click('Mint');
    await click('Use avatar');
    expect(root.textContent).toContain('Unsaved changes');
  });
  expect(result).toMatchObject({
    sprite: { role: 'Wizard', body: 'Bones', color: 'Mint', seed: 0 },
    tools: null,
    skills: null,
    repositories: [],
    siteAccess: { maxRole: 'viewer' },
    enginePolicy: { role: 'viewer', allowedCommands: ['listApps'] },
  });
});

test.each([
  { configured: false, granted: false },
  { configured: true, granted: false },
  { configured: false, granted: true },
])(
  'Disco feed access follows the reader and can be revoked while offline: %o',
  async ({ configured, granted }) => {
    const dom = installDomShim();
    const host = dom.document.createElement('div');
    const root = createRoot(host as unknown as Element);
    const original = globalThis.fetch;
    const confirm = window.confirm;
    const writes: unknown[] = [];
    const base = {
      prompt: '',
      setup: '',
      skills: [],
      repositories: [],
      tools: ['site_read_files', 'site_write_files'],
    };
    let live = { ...base, ...(granted ? { radioPublishing: true } : {}) };
    try {
      globalThis.fetch = (async (input, init) => {
        const path = String(input);
        if (path.endsWith('/admin/agents/disco-studio/versions')) {
          if (init?.method !== 'POST')
            return Response.json({
              revision: 7 + writes.length,
              live,
              history: [],
            });
          const body = JSON.parse(String(init.body));
          writes.push(body);
          live = body.definition;
        } else if (!path.endsWith('/admin/agents'))
          return Response.json({ rows: [], repositories: [], servers: [] });
        return Response.json({
          versioning: true,
          radioConfigured: configured,
          settings: {
            radioPublishing: {
              label: 'Station publishing',
              description: 'Publish to the radio feed.',
            },
          },
          agents: [
            {
              id: 'disco-studio',
              mode: 'interactive',
              tools: [...base.tools, 'site_create'],
              definition: live,
            },
          ],
          repositories: [],
          skills: [],
          customTools: [],
        });
      }) as typeof fetch;
      await act(async () => root.render(<AgentsTab />));
      const label = nodes(host).find(
        (n) =>
          n.tagName === 'LABEL' &&
          n.textContent === 'Publish and roll back the physical radio feed',
      )!;
      const toggle = nodes(label).find((n) => n.tagName === 'INPUT')!;
      expect(props(toggle)).toMatchObject({
        checked: granted,
        disabled: !configured && !granted,
      });
      expect(host.textContent).toContain('Station publishing');
      expect(host.textContent).toContain('including in shared chats');
      if (!configured)
        expect(host.textContent).toContain('Configure the radio reader first.');
      if (!configured && !granted) return;
      act(() => props(toggle).onChange({ target: { checked: !granted } }));
      window.confirm = () => true;
      await act(async () =>
        props(nodes(host).find((n) => n.tagName === 'FORM')!).onSubmit({
          preventDefault() {},
        }),
      );
      expect(writes).toEqual([
        {
          action: 'publish',
          expected: 7,
          definition: {
            ...base,
            ...(granted ? {} : { radioPublishing: true }),
          },
        },
      ]);
    } finally {
      await act(async () => root.unmount());
      window.confirm = confirm;
      globalThis.fetch = original;
      dom.restore();
    }
  },
);

test('host access starts off and saves only the selected mode and host', async () => {
  const result = await edit(<AgentsTab />, (root) => {
    const access = nodes(root).find(
      (node) => node.tagName === 'BUTTON' && node.textContent === 'Access',
    )!;
    act(() => props(access).onClick());
    expect(root.textContent).toContain('passwordless sudo');
    expect(root.textContent).not.toContain('Refresh display only');
    const picks = nodes(root).filter(
      (node) =>
        node.tagName === 'SELECT' && node.textContent.includes('Shell (root)'),
    );
    expect(picks).toHaveLength(2);
    act(() => props(picks[0]!).onChange({ target: { value: 'diagnostics' } }));
    act(() => props(picks[1]!).onChange({ target: { value: 'shell' } }));
    act(() => props(picks[1]!).onChange({ target: { value: 'off' } }));
  });
  expect(result).toMatchObject({
    terminalHosts: [{ host: 'forge.example.ts.net', access: 'diagnostics' }],
    tools: null,
  });
});

test('agent editor saves each communication preference without changing permissions', async () => {
  const result = await edit(<AgentsTab />, (root) => {
    const field = (label: string, tag: string) =>
      nodes(root).find(
        (node) =>
          node.tagName === tag &&
          node.parentNode?.textContent.startsWith(label),
      )!;
    for (const [label, value] of [
      ['Verbosity', 'concise'],
      ['Progress updates', 'milestones'],
      ['Label tool use in web chat', 'true'],
      ['Decision marker', 'false'],
      ['Completion summary', 'true'],
    ] as const) {
      act(() => props(field(label, 'SELECT')).onChange({ target: { value } }));
    }
    act(() =>
      props(field('Additional communication preferences', 'TEXTAREA')).onChange(
        { target: { value: 'Lead with the result.' } },
      ),
    );
  });
  expect(result).toMatchObject({
    communication: {
      verbosity: 'concise',
      progress: 'milestones',
      toolLabels: true,
      decisionMarker: false,
      completionSummary: true,
      instructions: 'Lead with the result.',
    },
    tools: null,
    enginePolicy: { role: 'viewer', allowedCommands: ['listApps'] },
    siteAccess: { maxRole: 'viewer' },
  });
});

test('studio keeps changes across sections and marks only the active view', async () => {
  const result = await edit(<AgentsTab />, (root) => {
    const open = (name: string) => {
      const button = nodes(root).find(
        (node) => node.tagName === 'BUTTON' && node.textContent === name,
      )!;
      act(() => props(button).onClick());
      expect(button.getAttribute('aria-current')).toBe('page');
    };
    open('Delegation');
    const model = nodes(root).find(
      (node) => node.getAttribute('aria-label') === 'Reviewer model',
    )!;
    act(() => props(model).onChange({ target: { value: 'route:fast' } }));
    open('Access');
    open('Review');
    expect(root.textContent).toContain('Changed: subagentDefaults');
    open('General');
    open('Delegation');
    expect(props(model).value).toBe('route:fast');
  });
  expect(result).toHaveProperty('subagentDefaults.reviewer.routing', 'fast');
});

test('saving a draft does not publish, and explicit publish uses the refreshed history revision', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const original = globalThis.fetch;
  const confirm = window.confirm;
  const writes: Array<{
    action: string;
    expected: number;
    definition: { displayName: string };
  }> = [];
  const retained = {
    teammates: ['reviewer'],
    links: { instructions: { source: 'reviewer', base: { prompt: 'Pinned' } } },
  };
  let live = {
    ...retained,
    displayName: 'Original',
    prompt: '',
    setup: '',
    tools: [],
    skills: [],
    repositories: [],
  };
  try {
    globalThis.fetch = (async (input, init) => {
      const path = String(input);
      if (path.endsWith('/versions')) {
        if (init?.method !== 'POST')
          return Response.json({
            revision: writes.length + 3,
            live,
            history: [],
          });
        const body = JSON.parse(String(init.body));
        writes.push(body);
        if (body.action === 'publish') live = body.definition;
      }
      if (path.endsWith('/versions') || path.endsWith('/admin/agents'))
        return Response.json({
          versioning: true,
          linksRevision: 'revision',
          playground: { models: ['fast'], maxMessages: 3, maxCharacters: 64 },
          settings: {
            teammates: {
              label: 'Team',
              description: 'Named assignments',
              max: 4,
            },
            links: {
              label: 'Linked blocks',
              description: 'Track a published roster block in Library.',
            },
          },
          agents: [
            { id: 'helper', mode: 'interactive', tools: [], definition: live },
          ],
          repositories: [],
          skills: [],
          customTools: [],
        });
      return Response.json({ rows: [], repositories: [], servers: [] });
    }) as typeof fetch;
    await act(async () => root.render(<AgentsTab />));
    const name = nodes(host).find((n) =>
      n.getAttribute('id')?.endsWith('-name'),
    )!;
    act(() => props(name).onChange({ target: { value: 'Candidate' } }));
    const click = (label: string) =>
      act(async () =>
        props(
          nodes(host).find(
            (n) => n.tagName === 'BUTTON' && n.textContent === label,
          )!,
        ).onClick(),
      );
    const checkSections = () => {
      const nav = nodes(host).find(
        (n) => n.getAttribute('aria-label') === 'Agent sections',
      )!;
      expect(
        nodes(nav)
          .filter((n) => n.tagName === 'BUTTON')
          .map((n) => n.textContent),
      ).toEqual(['General', 'Access', 'Delegation', 'Review']);
      expect(host.textContent).not.toMatch(
        /Library|Run suite|Playground|Peer allowlist/i,
      );
    };
    checkSections();
    const hasSearch = () =>
      nodes(host).some(
        (n) => n.getAttribute('aria-label') === 'Search agent settings',
      );
    expect(hasSearch()).toBe(false);
    await click('Setting help');
    expect(hasSearch()).toBe(true);
    await click('Delegation');
    const peers = nodes(host).find(
      (n) =>
        n.tagName === 'SUMMARY' && n.textContent.startsWith('Other agents'),
    )!;
    expect(peers.parentNode?.hasAttribute('open')).toBe(false);
    expect(peers.textContent).toContain('1 selected');
    await click('Review linked changes');
    expect(host.textContent).toContain('Source missing');
    expect(host.textContent).toContain('Unlink and keep values');
    checkSections();
    await click('General');
    await click('Save draft');
    expect(writes).toMatchObject([
      {
        action: 'draft',
        expected: 3,
        definition: retained,
        linksRevision: 'revision',
      },
    ]);
    expect(live.displayName).toBe('Original');
    expect(host.textContent).toContain('Draft saved · not live');
    expect(host.textContent).toContain('Version history');
    expect(host.textContent).toContain('Changed: displayName');
    const submit = () =>
      act(async () =>
        props(nodes(host).find((n) => n.tagName === 'FORM')!).onSubmit({
          preventDefault() {},
        }),
      );
    window.confirm = () => false;
    await submit();
    expect(writes).toHaveLength(1);
    window.confirm = () => true;
    await submit();
    expect(writes[1]).toMatchObject({
      action: 'publish',
      expected: 4,
      definition: retained,
      linksRevision: 'revision',
    });
    checkSections();
    expect(live.displayName).toBe('Candidate');
  } finally {
    await act(async () => root.unmount());
    window.confirm = confirm;
    globalThis.fetch = original;
    dom.restore();
  }
});

test('only superadmins start on Default and edit the starter identity without specialist actions', async () => {
  const dom = installDomShim();
  const container = dom.document.createElement('div');
  const root = createRoot(container as unknown as Element);
  const original = globalThis.fetch;
  const requests: unknown[] = [];
  const render = (superAdmin: boolean, path = '/agents') =>
    act(async () => {
      globalThis.fetch = (async (input, init) => {
        if (String(input).endsWith('/me'))
          return Response.json({
            person: { admin: true, superAdmin, id: 'me' },
            canManageAgents: true,
          });
        if (String(input).endsWith('/admin/new-user-template')) {
          requests.push(init?.body ? JSON.parse(String(init.body)) : 'load');
          return Response.json({
            name: 'Starter',
            soul: 'Hello',
            revision: 'r1',
          });
        }
        return Response.json({
          agents: [
            {
              id: 'helper',
              mode: 'interactive',
              tools: [],
              definition: {
                prompt: '',
                setup: '',
                tools: null,
                skills: null,
                repositories: [],
              },
            },
          ],
          repositories: [],
          skills: [],
          customTools: [],
        });
      }) as typeof fetch;
      root.render(
        <Screen
          key={String(superAdmin) + path}
          path={path}
          onNavigate={() => {}}
        />,
      );
    });
  try {
    await render(false);
    expect(container.textContent).not.toContain('Built-in template');
    expect(container.textContent).toContain('Save agent');
    await render(true, '/agents?agent=helper');
    expect(container.textContent).toContain('Save agent');
    expect(requests).toEqual([]);
    await render(true);
    const roster = nodes(container).find(
      (n) => n.getAttribute('aria-label') === 'Agent roster',
    )!;
    expect(roster.childNodes[0]?.textContent).toContain('Default');
    expect(roster.childNodes[0]?.getAttribute('aria-pressed')).toBe('true');
    expect(container.textContent).toContain('private copy');
    for (const label of [
      'Delete agent',
      'Schedule',
      'Save agent',
      'New User Template',
    ])
      expect(container.textContent).not.toContain(label);
    const soul = nodes(container).find(
      (n) => n.getAttribute('aria-label') === 'SOUL.md',
    )!;
    await act(async () =>
      props(soul).onChange({ target: { value: 'Changed' } }),
    );
    const click = (label: string) =>
      act(async () =>
        props(
          nodes(container).find(
            (n) => n.tagName === 'BUTTON' && n.textContent === label,
          )!,
        ).onClick(),
      );
    const confirm = window.confirm;
    try {
      window.confirm = () => false;
      await click('New agent');
      expect(props(soul).value).toBe('Changed');
      expect(container.textContent).toContain('Save template');
    } finally {
      window.confirm = confirm;
    }
    await click('Save template');
    expect(requests).toEqual([
      'load',
      { name: 'Starter', soul: 'Changed', revision: 'r1' },
    ]);
    await click('New agent');
    expect(container.textContent).toContain('Display name');
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = original;
    dom.restore();
  }
});

test('restoring inherited template access removes an explicit denial', async () => {
  const result = await edit(
    <AgentsTab />,
    (root) => {
      const restore = nodes(root).find(
        (n) =>
          n.tagName === 'BUTTON' &&
          n.textContent === 'Restore inherited access',
      )!;
      act(() => props(restore).onClick());
      const picker = nodes(root).find(
        (n) => n.getAttribute('aria-label') === 'GitHub access for lab/notes',
      )!;
      expect(props(picker).value).toBe('contribute');
    },
    true,
    true,
  );
  expect(result).not.toHaveProperty('githubPolicy');
});
