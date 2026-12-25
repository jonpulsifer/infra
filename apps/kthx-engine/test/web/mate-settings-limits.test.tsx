import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Principal } from '../../src/commands/types.ts';
import { Screen } from '../../src/web/app.tsx';
import type {
  AdminOverview,
  Me,
  PersonalGithubSettings,
} from '../../src/web/views/mate/lib/types.ts';
import {
  workspaceGrants,
  workspacePatch,
} from '../../src/web/views/mate/repository-grants.tsx';
import { MateSettingsPanel } from '../../src/web/views/mate/settings.tsx';
import { type DomShim, type FakeNode, installDomShim } from '../harness/dom.ts';

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeMe(overrides: Partial<Me> = {}): Me {
  return {
    person: {
      id: 'jonathan',
      name: 'Jonathan',
      profile: 'operator',
      voice: true,
      admin: true,
      superAdmin: true,
      owner: true,
    },
    profiles: ['operator', 'investigator', 'default', 'builder'],
    turnsToday: 14,
    dailyTurns: null,
    turnsPerThread: null,
    unlimited: true,
    fallback: false,
    ...overrides,
  };
}

function makeOverview(
  overrides: Partial<AdminOverview['settings']> = {},
): AdminOverview {
  return {
    providers: {
      codex: {
        enabled: true,
        usesPrimary: true,
        model: 'openai-codex/gpt-6-sol',
        signIn: {
          state: 'good',
          expiresAt: '2027-01-01T00:00:00Z',
          expired: false,
        },
        route: null,
        pendingLogin: null,
        proof: null,
        lastError: null,
      },
    },
    settings: {
      voiceTranscripts: false,
      discordVoiceName: '',
      voiceTuning: {
        interruptions: true,
        eagerness: 'default',
        pace: 'default',
        replyLength: 'default',
      },
      voicePrompt: 'Voice prompt',
      voiceToolsDisabled: false,
      voiceDelegationDisabled: false,
      defaultVoicePrompt: 'Voice prompt',
      dreamMemory: '# Memory',
      maxTurnsPerThread: 30,
      maxTurnsPerDay: 400,
      defaultMaxTurnsPerThread: 30,
      defaultMaxTurnsPerDay: 400,
      sandboxShape: {
        runtime: 'runc',
        cpuRequest: '250m',
        cpuLimit: '2',
        memoryRequest: '512Mi',
        memoryLimit: '4Gi',
        scratchLimit: '20Gi',
      },
      defaultSandboxShape: {
        runtime: 'runc',
        cpuRequest: '250m',
        cpuLimit: '2',
        memoryRequest: '512Mi',
        memoryLimit: '4Gi',
        scratchLimit: '20Gi',
      },
      turnCap: null,
      sandboxCap: null,
      ...overrides,
    },
    sandboxes: {
      runtimes: ['runc', 'kata-clh'],
      mirror: null,
      spares: 1,
      meter: null,
    },
    limits: {
      principals: [
        {
          id: 'jonathan',
          name: 'Jonathan',
          logins: ['jonathan@pulsifer.ca'],
          profile: 'operator',
          admin: true,
          superAdmin: true,
          defaultSuperAdmin: true,
          owner: true,
          profileOverride: 'operator',
          unlimited: true,
          defaultDailyTurns: 200,
          dailyTurns: null,
          turnsPerThread: null,
          turnsToday: 14,
          override: {
            superAdmin: true,
            unlimited: false,
            dailyTurns: null,
            turnsPerThread: 8,
          },
        },
        {
          id: 'alex',
          name: 'Alex',
          logins: ['alex@example.com'],
          profile: 'operator',
          admin: false,
          superAdmin: false,
          defaultSuperAdmin: false,
          unlimited: false,
          defaultDailyTurns: 50,
          dailyTurns: 50,
          turnsPerThread: 30,
          turnsToday: 3,
          override: {
            superAdmin: false,
            unlimited: false,
            dailyTurns: 50,
            turnsPerThread: null,
          },
        },
      ],
      profiles: [
        {
          id: 'operator',
          mode: 'interactive',
          defaultTurnsPerThread: null,
          defaultTurnsPerDay: null,
          turnsPerThread: null,
          turnsPerDay: null,
          override: null,
        },
        {
          id: 'builder',
          mode: 'interactive',
          defaultTurnsPerThread: 30,
          defaultTurnsPerDay: null,
          turnsPerThread: 30,
          turnsPerDay: null,
          override: null,
        },
      ],
    },
    channels: {
      web: { enabled: true, peopleCount: 2, voiceEnabled: true },
      discord: {
        configured: true,
        allowedChannels: 2,
        voiceBridgeConnected: true,
        inCall: false,
      },
    },
    system: {
      storeUp: true,
      githubConfigured: true,
      mcpServers: ['kthx'],
      turnMinutes: 45,
      voiceModel: 'eleven_realtime_v1_max',
    },
  };
}

const settingsOwner: Principal = {
  id: 'jonathan',
  displayName: 'Jonathan',
  kind: 'human',
  role: 'admin',
  installationOwner: true,
};

function visibleText(node: FakeNode): string {
  if (node.hasAttribute('hidden')) return '';
  if (node.nodeType === 3) return node.textContent;
  return node.childNodes.map(visibleText).join('');
}

function visibleNodes(node: FakeNode): FakeNode[] {
  return node.hasAttribute('hidden')
    ? []
    : [node, ...node.childNodes.flatMap(visibleNodes)];
}

describe('MateSettingsPanel routed pages', () => {
  let dom: DomShim;
  const realFetch = globalThis.fetch;

  const destinations: string[] = [];
  const location = {
    origin: 'https://tailnet.example.com',
    assign: (url: string) => destinations.push(url),
  };
  beforeAll(() => {
    dom = installDomShim({ location });
  });

  afterAll(() => {
    globalThis.fetch = realFetch;
    dom.restore();
  });

  test('renders one page at a time, retains drafts, and saves without replacing hidden overrides', async () => {
    let logins = 0;
    const patches: unknown[] = [];
    const requests: string[] = [];
    const savedPrompts: unknown[] = [];
    const avatars: unknown[] = [];
    const changes: unknown[] = [];
    let currentOverview = makeOverview();
    const currentMe = makeMe({
      personalProfile: { id: 'personal', personalChat: true, name: 'Inky' },
      canManageAgents: true,
      rexRegistry: {
        approved: ['rex.example.com'],
        rows: [
          {
            name: 'Example Rex',
            host: 'rex.example.com',
            platform: 'Linux',
            enabled: true,
            isDefault: true,
          },
        ],
      },
    });

    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const path = new URL(url, 'http://kthx.test').pathname;
      const method = init?.method ?? 'GET';
      requests.push(`${method} ${path}`);
      if (path === '/api/mate/me' && method === 'GET') {
        return Response.json(currentMe);
      }
      if (path === '/api/mate/me/sprite' && method === 'PUT') {
        const body = JSON.parse(String(init?.body));
        avatars.push(body);
        return Response.json({ defaultSprite: body.sprite });
      }
      if (path === '/api/mate/chat-identity' && method === 'GET') {
        return Response.json({ name: 'Inky', soul: 'Existing prompt' });
      }
      if (path === '/api/mate/chat-identity' && method === 'PUT') {
        savedPrompts.push(JSON.parse(String(init?.body)));
        return Response.json({ name: 'Inky', soul: 'Keep replies short' });
      }
      if (
        path === '/api/mate/memory' &&
        new URL(url, 'http://kthx.test').search === '?inspect=1'
      ) {
        return Response.json({
          text: 'Private note',
          revision: 'r1',
          updatedAt: null,
          updatedBy: null,
          maxLength: 2_000,
        });
      }
      if (path === '/api/mate/admin/overview' && method === 'GET') {
        return Response.json(currentOverview);
      }
      if (
        path === '/api/mate/admin/connectors/elevenlabs/login' &&
        method === 'POST'
      ) {
        logins++;
        return Response.json({ url: 'https://provider.example.com/authorize' });
      }
      if (path === '/api/mate/admin/connectors/custom') {
        changes.push(JSON.parse(String(init?.body)));
        return Response.json({ ok: true });
      }
      if (path === '/api/mate/admin/settings/guardrails') {
        return Response.json({
          text: null,
          defaultText: 'Standing policy',
          policyDefaults: { core: 'Core policy', vault: 'Vault policy' },
          revision: 0,
          history: [],
        });
      }
      if (path === '/api/mate/admin/connectors')
        return Response.json({
          canAddMcp: true,
          canManageMcp: true,
          endpoints: [
            {
              title: 'Team wiki',
              access: 'Read only',
              url: 'https://docs.example.com/mcp',
            },
          ],
          servers: [
            {
              name: 'weather',
              label: 'Weather',
              online: true,
              tools: ['weather_forecast'],
            },
            { name: 'kthx', online: true, tools: ['kthx_crewList'] },
          ],
        });
      if (path === '/api/mate/admin/settings' && method === 'PATCH') {
        const patch = JSON.parse(String(init?.body ?? '{}')) as Record<
          string,
          unknown
        >;
        patches.push(patch);
        currentOverview = makeOverview({
          maxTurnsPerThread:
            'maxTurnsPerThread' in patch
              ? (patch.maxTurnsPerThread as number | null)
              : currentOverview.settings.maxTurnsPerThread,
          maxTurnsPerDay:
            'maxTurnsPerDay' in patch
              ? (patch.maxTurnsPerDay as number | null)
              : currentOverview.settings.maxTurnsPerDay,
        });
        return Response.json(currentOverview);
      }
      return Response.json(
        { error: `unexpected ${method} ${path}` },
        { status: 404 },
      );
    }) as typeof fetch;

    const container = dom.document.createElement('div');
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);

    const draw = (path: string) =>
      act(async () => {
        root.render(
          <MateSettingsPanel
            principal={settingsOwner}
            path={path}
            onNavigate={() => {}}
          />,
        );
        await flush();
        await flush();
      });
    const findButtonsByText = (node: FakeNode, label: string) =>
      visibleNodes(node).filter(
        (entry) =>
          entry.tagName === 'BUTTON' && entry.textContent.trim() === label,
      );

    await draw('/settings/account');
    expect(visibleText(container)).toContain('Owner');
    expect(visibleText(container)).toContain('Passkey');
    expect(visibleText(container)).toContain('14 · Unlimited');
    expect(visibleText(container)).not.toContain('Personal instructions');
    expect(
      visibleNodes(container)
        .filter((node) => node.tagName === 'A')
        .map((node) => node.getAttribute('href')),
    ).toEqual(['/settings/mate', '/settings/memory', '/settings/limits']);
    expect(requests).toEqual(['GET /api/mate/me']);

    const clickNode = (node: typeof container) => {
      const propKey = Object.keys(node).find((k) =>
        k.startsWith('__reactProps$'),
      );
      const onClick = propKey
        ? (node as unknown as Record<string, { onClick?: () => void }>)[propKey]
            ?.onClick
        : undefined;
      expect(onClick).toBeDefined();
      onClick?.();
    };

    await draw('/settings/channels');
    expect(visibleText(container)).toContain('Interfaces and channels');
    expect(visibleText(container)).not.toContain('Personal instructions');
    expect(
      visibleNodes(container).some(
        (node) => node.getAttribute('role') === 'tablist',
      ),
    ).toBe(false);
    for (const text of [
      '2 of 2 MCP servers online',
      'https://docs.example.com/mcp',
      'weather_forecast',
      'kthx_crewList',
      'GitHub App',
      'OpenAI Codex',
    ])
      expect(container.textContent).toContain(text);
    expect(container.textContent).not.toContain('Personal chat repositories');
    expect(requests.filter((path) => path.includes('/admin/github/'))).toEqual(
      [],
    );
    expect(container.textContent).not.toContain('Add custom MCP');
    expect(container.textContent).not.toContain('Connect ElevenLabs');
    expect(
      visibleNodes(container).find(
        (node) => node.getAttribute('aria-label') === 'MCP connections',
      )?.textContent,
    ).not.toContain('GitHub App');
    location.origin = 'https://console.example.com';
    await draw('/settings/mate');
    const descendants = visibleNodes;
    const props = (node: typeof container) =>
      Reflect.get(
        node,
        Object.keys(node).find((k) => k.startsWith('__reactProps$'))!,
      ) as {
        checked?: boolean;
        name?: string;
        value?: string;
        onChange(event: unknown): void;
        onToggle(event: unknown): void;
        onSubmit(event: unknown): void;
      };
    const selectAvatar = async (label: string) => {
      for (const text of ['Choose avatar', label, 'Use avatar']) {
        const button = descendants(dom.document.body).find(
          (n) =>
            n.tagName === 'BUTTON' &&
            (n.getAttribute('aria-label') === text || n.textContent === text),
        );
        if (!button) throw Error(`Missing ${text}`);
        const action = Reflect.get(
          button,
          Object.keys(button).find((k) => k.startsWith('__reactProps'))!,
        );
        await act(async () => {
          action.onClick({ currentTarget: button, preventDefault() {} });
          await flush();
        });
      }
    };
    await selectAvatar('Claws');
    expect(visibleText(container)).toContain('Avatar saved.');
    await selectAvatar('Automatic');
    expect(avatars).toEqual([
      { sprite: { role: 'Gardener', body: 'Claws', color: 'Coral', seed: 0 } },
      { sprite: null },
    ]);
    expect(visibleText(container)).not.toContain('Personal instructions');
    const editor = visibleNodes(container).find(
      (node) =>
        node.tagName === 'DETAILS' &&
        node.textContent.includes('My personal agent'),
    )!;
    await act(async () => {
      props(editor).onToggle({ currentTarget: { open: true } });
      await flush();
    });
    const prompt = visibleNodes(container).find(
      (node) => node.getAttribute('aria-label') === 'SOUL.md',
    )!;
    expect(props(prompt).value).toBe('Existing prompt');
    expect(visibleText(container)).toContain(
      'instructions don’t apply to named agents',
    );
    await act(async () =>
      props(prompt).onChange({ target: { value: 'Keep replies short' } }),
    );
    await draw('/settings/mate');
    expect(visibleText(container)).not.toContain('Interfaces and channels');
    expect(props(prompt).value).toBe('Keep replies short');
    await act(async () => {
      clickNode(findButtonsByText(container, 'Save personal agent')[0]!);
      await flush();
    });
    expect(savedPrompts).toEqual([
      { name: 'Inky', soul: 'Keep replies short' },
    ]);
    expect(
      requests.filter((path) => path === 'GET /api/mate/chat-identity'),
    ).toHaveLength(1);

    await draw('/settings/memory');
    const note = visibleNodes(container).find(
      (node) => node.tagName === 'TEXTAREA',
    )!;
    expect(props(note).value).toBe('Private note');
    await act(async () =>
      props(note).onChange({ target: { value: 'Updated private note' } }),
    );
    await draw('/settings/account');
    expect(visibleText(container)).not.toContain('My private memory');
    await draw('/settings/memory');
    expect(props(note).value).toBe('Updated private note');
    expect(
      requests.filter((path) => path === 'GET /api/mate/memory'),
    ).toHaveLength(1);

    await draw('/settings/limits');
    expect(visibleText(container)).toContain('People & Access');
    expect(visibleText(container)).toContain('Owner');
    expect(visibleText(container)).toContain('User');
    expect(visibleText(container)).toContain('Superadmin');
    const role = visibleNodes(container).find(
      (n) => n.getAttribute('aria-label') === 'Alex: superadmin',
    )!;
    expect(props(role).checked).toBe(false);
    expect(visibleText(container)).not.toContain('Assigned profile');
    expect(container.textContent).toContain('Session defaults');
    expect(container.textContent).toContain('People & Access');
    expect(container.textContent).toContain('Agent budgets');
    expect(container.textContent).toContain('jonathan@pulsifer.ca');
    expect(container.textContent).toContain('14 turns today (unlimited)');

    const unlimitedButtons = findButtonsByText(container, 'Unlimited');
    expect(unlimitedButtons.length).toBeGreaterThanOrEqual(1);

    await act(async () => {
      clickNode(unlimitedButtons[0]!);
      await flush();
    });

    const saveSessionBtn = findButtonsByText(
      container,
      'Save session limits',
    )[0];
    expect(saveSessionBtn).toBeDefined();

    await act(async () => {
      clickNode(saveSessionBtn!);
      await flush();
      await flush();
    });

    expect(patches).toEqual([{ maxTurnsPerThread: null, maxTurnsPerDay: 400 }]);
    expect(container.textContent).toContain('Session limits saved.');

    const daily = visibleNodes(container).find(
      (node) => node.getAttribute('aria-label') === 'Alex daily turns',
    )!;
    await act(async () => props(daily).onChange({ target: { value: '19' } }));
    await draw('/settings/controls');
    expect(visibleText(container)).toContain('Shared memory');
    expect(visibleText(container)).not.toContain(
      'Copy Discord voice transcripts',
    );
    expect(visibleText(container)).toContain('Global agent guardrails');
    expect(visibleText(container)).toContain('1Password guidance');
    expect(visibleText(container)).not.toContain('Run now');
    await draw('/settings/spaces');
    expect(visibleText(container)).toContain('Private · default');
    expect(visibleText(container)).toContain('#ops');
    expect(visibleText(container)).toContain('#household');
    await draw('/settings/workers');
    expect(visibleText(container)).toContain('Workers & Rex hosts');
    expect(visibleText(container)).toContain('Worker shape');
    expect(visibleText(container)).toContain('Example Rex');
    expect(visibleText(container)).not.toContain('Shared memory');
    await draw('/settings/limits');
    expect(props(daily).value).toBe('19');
    await act(async () => {
      clickNode(findButtonsByText(container, 'Save access and limits')[0]!);
      await flush();
    });
    expect(patches[1]).toEqual({
      principalLimits: {
        alex: {
          superAdmin: false,
          unlimited: false,
          dailyTurns: 19,
          turnsPerThread: null,
        },
        jonathan: {
          superAdmin: true,
          unlimited: false,
          dailyTurns: null,
          turnsPerThread: 8,
        },
      },
    });
    const agent = visibleNodes(container).find(
      (node) => node.getAttribute('aria-label') === 'Alex: builder',
    )!;
    await act(async () => props(agent).onChange({ target: { checked: true } }));
    await act(async () => {
      clickNode(findButtonsByText(container, 'Save access and limits')[0]!);
      await flush();
    });
    expect(patches[2]).toEqual({
      agentGrants: { alex: ['builder'], jonathan: [] },
    });
    expect(
      requests.filter((path) => path === 'GET /api/mate/admin/overview'),
    ).toHaveLength(1);

    await act(async () => {
      root.unmount();
    });
    dom.document.body.removeChild(container);
  });

  describe('Personal chat repository grants', () => {
    const empty: PersonalGithubSettings = {
      revision: 3,
      checkout: 'Lab/Home',
      repos: [],
      actionsWriteAllowed: true,
      checkoutActionsWrite: false,
    };
    let root: ReturnType<typeof createRoot>;
    let container: FakeNode;
    let writes: unknown[];

    async function open(...responses: (PersonalGithubSettings | number)[]) {
      writes = [];
      container = dom.document.createElement('div');
      root = createRoot(container as unknown as Element);
      globalThis.fetch = (async (input, init) => {
        switch (String(input)) {
          case '/api/mate/me':
            return Response.json(makeMe({ canManagePersonalGithub: true }));
          case '/api/mate/admin/overview':
            return Response.json(makeOverview());
          case '/api/mate/admin/connectors':
            return Response.json({ servers: [] });
          case '/api/mate/admin/github/repositories':
            return Response.json({
              configured: true,
              repositories: ['lab/home', 'lab/notes'].map((fullName) => ({
                fullName,
                private: true,
                defaultBranch: 'main',
              })),
            });
          case '/api/mate/admin/github/personal': {
            if (init?.method === 'PUT')
              writes.push(JSON.parse(String(init.body)));
            const next = responses.shift();
            return typeof next === 'number'
              ? new Response(null, { status: next })
              : Response.json(next);
          }
          default:
            return new Response(null, { status: 404 });
        }
      }) as typeof fetch;
      await act(async () => {
        root.render(
          <MateSettingsPanel path="/settings/channels" onNavigate={() => {}} />,
        );
      });
    }

    afterEach(async () => {
      await act(async () => root.unmount());
      globalThis.fetch = realFetch;
    });

    function props(node: FakeNode) {
      const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))!;
      return Reflect.get(node, key) as {
        checked?: boolean;
        disabled?: boolean;
        value?: string;
        onClick(): void;
        onChange(event: unknown): void;
      };
    }
    const access = (name: string) =>
      visibleNodes(container).find(
        (node) =>
          node.getAttribute('aria-label') === `GitHub access for ${name}`,
      )!;
    const select = (name: string, value: string) =>
      act(() => props(access(name)).onChange({ target: { value } }));
    const actions = () =>
      props(
        visibleNodes(container).find(
          (node) =>
            node.tagName === 'INPUT' &&
            node.parentNode?.textContent.startsWith(
              'Allow GitHub Actions writes',
            ),
        )!,
      );
    const button = (label: string) =>
      props(
        visibleNodes(container).find(
          (node) => node.tagName === 'BUTTON' && node.textContent === label,
        )!,
      );
    const click = (label: string) => act(async () => button(label).onClick());

    test('shows only current grants and saves only allowed fields, with a separate checkout Actions opt-in', async () => {
      const notes = { repo: 'lab/notes', preset: 'contribute' as const };
      const home = { repo: 'lab/home', preset: 'contribute' as const };
      await open(
        { ...empty, repos: [{ ...notes, permissions: { contents: 'write' } }] },
        {
          ...empty,
          revision: 4,
          repos: [notes, home],
          checkoutActionsWrite: true,
        },
        { ...empty, revision: 5, repos: [notes, home] },
      );
      expect(visibleText(container)).toContain('Personal chat repositories');
      expect(visibleText(container)).toContain('1 of 100 selected');
      expect(visibleText(container)).not.toContain('Maintain');
      expect(access('lab/home').childNodes.map((n) => n.textContent)).toEqual([
        'No access',
        'Read',
        'Triage',
        'Contribute',
      ]);
      expect(props(access('lab/home')).value).toBe('');
      expect(props(access('lab/notes')).value).toBe('contribute');
      expect(actions().disabled).toBe(true);
      expect(writes).toEqual([]);
      select('lab/home', 'contribute');
      expect(actions().disabled).toBe(false);
      expect(actions().checked).toBe(false);
      act(() => actions().onChange({ target: { checked: true } }));
      await click('Save repository grants');
      expect(actions().checked).toBe(true);
      select('lab/home', 'triage');
      expect(actions().disabled).toBe(true);
      expect(actions().checked).toBe(false);
      select('lab/home', 'contribute');
      expect(actions().checked).toBe(false);
      await click('Save repository grants');
      expect(writes).toEqual([
        {
          expectedRevision: 3,
          repos: [notes, home],
          checkoutActionsWrite: true,
        },
        {
          expectedRevision: 4,
          repos: [notes, home],
          checkoutActionsWrite: false,
        },
      ]);
    });

    test('a stale save blocks further writes until reload, then accepts an empty list', async () => {
      await open(
        empty,
        409,
        503,
        {
          ...empty,
          revision: 7,
          repos: [{ repo: 'lab/home', preset: 'contribute' }],
          actionsWriteAllowed: false,
        },
        { ...empty, revision: 8 },
      );
      select('lab/notes', 'read');
      await click('Save repository grants');
      expect(visibleText(container)).toContain('changed elsewhere');
      expect(button('Save repository grants').disabled).toBe(true);
      expect(props(access('lab/notes')).value).toBe('read');
      await click('Reload and discard draft');
      expect(visibleText(container)).toContain('503');
      expect(button('Save repository grants').disabled).toBe(true);
      expect(props(access('lab/notes')).value).toBe('read');
      await click('Reload and discard draft');
      expect(props(access('lab/notes')).value).toBe('');
      expect(props(access('lab/home')).value).toBe('contribute');
      expect(actions().disabled).toBe(true);
      select('lab/home', '');
      await click('Save repository grants');
      expect(writes).toEqual([
        {
          expectedRevision: 3,
          repos: [{ repo: 'lab/notes', preset: 'read' }],
          checkoutActionsWrite: false,
        },
        { expectedRevision: 7, repos: [], checkoutActionsWrite: false },
      ]);
      expect(visibleText(container)).toContain('Repository grants saved.');
    });

    test('100 grants prevent additions but still allow removal of unavailable repositories', async () => {
      await open({
        ...empty,
        repos: Array.from({ length: 100 }, (_, i) => ({
          repo: `lab/repo-${i}`,
          preset: 'read',
        })),
      });
      expect(props(access('lab/notes')).disabled).toBe(true);
      expect(props(access('lab/repo-0')).disabled).toBe(false);
      select('lab/repo-0', '');
      expect(props(access('lab/notes')).disabled).toBe(false);
    });
  });

  test.each([
    [false, false, 200],
    [true, false, 200],
    [true, false, 403],
  ])(
    'denies privileged pages without Crew access: settings ownership (%s) and Crew admin (%s / %i)',
    async (owner, admin, status) => {
      const container = dom.document.createElement('div');
      const root = createRoot(container as unknown as Element);
      const requests: string[] = [];
      globalThis.fetch = (async (input) => {
        requests.push(String(input));
        if (String(input) !== '/api/mate/me')
          return new Response(null, { status: 404 });
        return status === 403
          ? new Response(null, { status })
          : Response.json(makeMe({ person: { ...makeMe().person, admin } }));
      }) as typeof fetch;
      try {
        await act(async () => {
          root.render(
            <MateSettingsPanel
              principal={{ ...settingsOwner, installationOwner: owner }}
              path="/settings/limits"
              onNavigate={() => {}}
            />,
          );
          await flush();
        });
        expect(visibleText(container)).toContain('People & Access');
        expect(visibleText(container)).toContain('No access');
        expect(visibleText(container)).not.toContain('Personal instructions');
        expect(visibleText(container)).not.toContain('Session defaults');
        if (!owner) {
          await act(async () => {
            root.render(
              <MateSettingsPanel
                principal={{
                  ...settingsOwner,
                  installationOwner: owner,
                  personId: 'alex',
                }}
                path="/settings/account"
                onNavigate={() => {}}
              />,
            );
          });
          expect(visibleText(container)).toContain('User');
          expect(visibleText(container)).toContain('Tailscale');
          expect(visibleText(container)).not.toContain('People & Access');
        }
        expect(requests).toEqual(['/api/mate/me']);
      } finally {
        await act(async () => root.unmount());
        globalThis.fetch = realFetch;
      }
    },
  );
});

test('the Workspace Agents link opens the standalone agent editor', async () => {
  const dom = installDomShim();
  const realFetch = globalThis.fetch;
  const container = dom.document.createElement('div');
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  globalThis.fetch = (async (input) => {
    switch (String(input)) {
      case '/api/mate/me':
        return Response.json(makeMe({ canManageAgents: true }));
      case '/api/mate/admin/new-user-template':
        return Response.json({ name: 'Starter', soul: 'Hello' });
      case '/api/mate/admin/agents':
        return Response.json({
          agents: [
            {
              id: 'internal-chat',
              personalChat: true,
              definition: { displayName: 'Legacy name' },
            },
          ],
          skills: ['reviewer'],
          repositories: ['owner/repo'],
          customTools: ['read'],
        });
      default:
        return new Response(null, { status: 404 });
    }
  }) as typeof fetch;
  try {
    await act(async () => {
      root.render(<Screen path="/agents" onNavigate={() => {}} />);
      await flush();
    });
    await act(async () => {
      await flush();
    });
    expect(container.textContent).toContain('Starting name');
    expect(container.textContent).toContain('Built-in calls');
    expect(container.textContent).not.toContain('Legacy name');
    expect(container.textContent).not.toContain('Agent ID');
    const add = visibleNodes(container).find(
      (node) => node.tagName === 'BUTTON' && node.textContent === 'New agent',
    )!;
    const key = Object.keys(add).find((name) =>
      name.startsWith('__reactProps$'),
    )!;
    const { onClick } = (
      add as unknown as Record<string, { onClick: () => void }>
    )[key]!;
    await act(async () => onClick());
    for (const label of [
      'New agent',
      'Agent ID',
      'Inherit default persona',
      'Instructions',
      'owner/repo',
      'GitHub access for owner/repo',
      'No access',
      'Engine role',
      'Site role ceiling',
      'Tools',
      'Skills',
      'reviewer',
      'Setup script',
    ]) {
      expect(container.textContent).toContain(label);
    }
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = realFetch;
    dom.restore();
  }
});

test('selecting another repository preserves custom permissions and removing the last grant denies access', () => {
  const draft = {
    prompt: '',
    tools: null,
    skills: null,
    setup: '',
    repositories: [{ name: 'owner/app', access: 'read' as const }],
  };
  const grants = workspaceGrants(draft);
  expect(grants).toEqual([{ repo: 'owner/app', preset: 'read' }]);
  const custom = {
    repo: 'owner/app',
    preset: 'custom' as const,
    permissions: { metadata: 'read' as const },
  };
  const next = workspacePatch(draft, [
    custom,
    { repo: 'owner/more', preset: 'contribute' },
  ]);
  expect(next.githubPolicy?.repos[0]).toEqual(custom);
  expect(next.repositories).toEqual([
    ...draft.repositories,
    { name: 'owner/more', access: 'read-write' },
  ]);
  expect(workspacePatch(draft, [])).toEqual({
    githubPolicy: { mode: 'none', repos: [] },
    repositories: [],
  });
});

test.each([200, 403])(
  'Agents does not load the editor when membership denies access (%i)',
  async (status) => {
    const dom = installDomShim();
    const realFetch = globalThis.fetch;
    const container = dom.document.createElement('div');
    const root = createRoot(container as unknown as Element);
    const requests: string[] = [];
    globalThis.fetch = (async (input) => {
      requests.push(String(input));
      return status === 200
        ? Response.json(
            makeMe({
              person: {
                ...makeMe().person,
                admin: false,
                superAdmin: false,
                owner: false,
              },
              canManageAgents: false,
            }),
          )
        : new Response(null, { status });
    }) as typeof fetch;
    try {
      await act(async () => {
        root.render(<Screen path="/agents" onNavigate={() => {}} />);
        await flush();
      });
      expect(requests).toEqual(['/api/mate/me']);
      expect(container.textContent).toContain(
        status === 200
          ? 'Agent management access required'
          : 'You are not on mate’s household list.',
      );
      expect(container.textContent).not.toContain('New agent');
      expect(container.textContent).not.toContain('Automations');
    } finally {
      await act(async () => root.unmount());
      globalThis.fetch = realFetch;
      dom.restore();
    }
  },
);

test.each([true, false])(
  'regular admin edits Voice with agent management=%s',
  async (canManageAgents) => {
    const dom = installDomShim();
    const realFetch = globalThis.fetch;
    const container = dom.document.createElement('div');
    const root = createRoot(container as unknown as Element);
    const requests: string[] = [];
    const patches: unknown[] = [];
    globalThis.fetch = (async (input, init) => {
      requests.push(String(input));
      switch (String(input)) {
        case '/api/mate/me':
          return Response.json(
            makeMe({
              person: {
                ...makeMe().person,
                owner: false,
                superAdmin: false,
                voicePreview: true,
              },
              canManageAgents,
            }),
          );
        case '/api/mate/admin/agents':
          return Response.json({ agents: [] });
        case '/api/mate/admin/overview':
          return Response.json(makeOverview());
        case '/api/mate/admin/settings':
          patches.push(JSON.parse(String(init?.body)));
          return Response.json(makeOverview({ voicePrompt: 'Short answers' }));
        default:
          return new Response(null, { status: 404 });
      }
    }) as typeof fetch;
    function props(node: FakeNode) {
      const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))!;
      return (
        node as unknown as Record<
          string,
          {
            onClick(): void;
            onChange(event: {
              target: { value?: string; checked?: boolean };
            }): void;
          }
        >
      )[key]!;
    }
    try {
      await act(async () => {
        root.render(<Screen path="/agents" onNavigate={() => {}} />);
        await flush();
      });
      expect(requests.includes('/api/mate/admin/agents')).toBe(canManageAgents);
      expect(container.textContent.includes('New agent')).toBe(canManageAgents);
      expect(container.textContent).not.toContain('Built-in template');
      const persona = visibleNodes(container).find(
        (n) => n.getAttribute('aria-label') === 'Realtime voice persona',
      )!;
      act(() =>
        props(persona).onChange({ target: { value: 'Short answers' } }),
      );
      const pace = visibleNodes(container).find(
        (n) => n.getAttribute('aria-label') === 'Speaking pace',
      )!;
      act(() => props(pace).onChange({ target: { value: 'faster' } }));
      const preview = visibleNodes(container).find(
        (n) => n.tagName === 'BUTTON' && n.textContent === 'Test voice',
      )!;
      act(() => props(preview).onClick());
      expect(container.textContent).toContain('Could not start browser audio.');
      expect(patches).toEqual([]);
      if (canManageAgents) {
        const confirm = window.confirm;
        let prompted = false;
        try {
          window.confirm = () => {
            prompted = true;
            return false;
          };
          const add = visibleNodes(container).find(
            (n) => n.tagName === 'BUTTON' && n.textContent === 'New agent',
          )!;
          act(() => props(add).onClick());
          expect(prompted).toBe(true);
        } finally {
          window.confirm = confirm;
        }
      }
      const save = visibleNodes(container).find(
        (n) => n.tagName === 'BUTTON' && n.textContent === 'Save voice persona',
      )!;
      await act(async () => {
        props(save).onClick();
        await flush();
      });
      expect(patches).toEqual([{ voicePrompt: 'Short answers' }]);
      expect(container.textContent).toContain('Voice persona saved.');
      const saveTuning = visibleNodes(container).find(
        (n) => n.tagName === 'BUTTON' && n.textContent === 'Save tuning',
      )!;
      await act(async () => {
        props(saveTuning).onClick();
        await flush();
      });
      expect(patches.at(-1)).toEqual({
        voiceTuning: {
          interruptions: true,
          eagerness: 'default',
          replyLength: 'default',
          pace: 'faster',
        },
      });
      expect(container.textContent).toContain('Discord · shared');
      const limit = visibleNodes(container).find(
        (n) =>
          n.getAttribute('aria-label') === 'Disable task delegation and status',
      )!;
      await act(async () => {
        props(limit).onChange({ target: { checked: true } });
        await flush();
      });
      expect(patches.at(-1)).toEqual({ voiceDelegationDisabled: true });
    } finally {
      await act(async () => root.unmount());
      globalThis.fetch = realFetch;
      dom.restore();
    }
  },
);
