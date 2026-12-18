import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Screen } from '../../src/web/app.tsx';
import type { AdminOverview, Me } from '../../src/web/views/mate/lib/types.ts';
import {
  workspaceGrants,
  workspacePatch,
} from '../../src/web/views/mate/repository-grants.tsx';
import { MateSettingsPanel } from '../../src/web/views/mate/settings.tsx';
import { type DomShim, installDomShim } from '../harness/dom.ts';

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
      opencodeGo: {
        configured: true,
        readable: true,
        models: ['opencode-go/deepseek-v4.1-flash'],
      },
    },
    settings: {
      voiceTranscripts: false,
      voicePrompt: 'Voice prompt',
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
          unlimited: true,
          defaultDailyTurns: 200,
          dailyTurns: null,
          turnsPerThread: null,
          turnsToday: 14,
          override: null,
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
          override: null,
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
      slack: { configured: true, connected: true, allowedChannels: 3 },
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

describe('MateSettingsPanel limits and super-admin UI', () => {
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

  test('renders Super-admin badge and Unlimited limits in General and updates session limits in Limits tab', async () => {
    let logins = 0;
    const patches: unknown[] = [];
    const changes: unknown[] = [];
    let currentOverview = makeOverview();
    const currentMe = makeMe({ canManageAgents: true });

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
      if (path === '/api/mate/me' && method === 'GET') {
        return Response.json(currentMe);
      }
      if (path === '/api/mate/instructions' && method === 'GET') {
        return Response.json({ text: '' });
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
              access: 'read-only',
              online: true,
              tools: ['weather_forecast'],
            },
            { name: 'kthx', online: true, tools: ['kthx_crewList'] },
            {
              name: 'custom0123456789abcdef',
              label: 'Notes',
              generatedSlug: true,
              access: 'owner',
              disconnected: true,
              online: false,
              tools: [],
            },
            {
              name: 'elevenlabs',
              online: false,
              connected: false,
              signInHost: 'console.example.com',
              enabled: [],
              tools: [],
            },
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

    await act(async () => {
      root.render(
        <MateSettingsPanel
          principal={{
            id: 'jonathan',
            displayName: 'Jonathan',
            kind: 'human',
            role: 'admin',
          }}
          onNavigate={() => {}}
        />,
      );
      await flush();
      await flush();
    });

    expect(container.textContent).toContain('Super-admin');
    expect(container.textContent).toContain('14 · Unlimited');
    expect(container.textContent).toContain('Unlimited');

    const findButtonsByText = (
      node: typeof container,
      label: string,
    ): (typeof container)[] => {
      const hits: (typeof container)[] = [];
      if (node.tagName === 'BUTTON' && node.textContent?.trim() === label) {
        hits.push(node);
      }
      for (const child of node.childNodes) {
        hits.push(...findButtonsByText(child as typeof container, label));
      }
      return hits;
    };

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

    await act(async () => {
      clickNode(findButtonsByText(container, 'Connections')[0]!);
      await flush();
    });
    await act(async () => await flush());
    for (const text of [
      '2 of 3 MCP servers online',
      'Add custom MCP',
      'Disconnect',
      'Connect ElevenLabs',
      'Sign in on console.example.com',
      'https://docs.example.com/mcp',
      'weather_forecast',
      'kthx_crewList',
      'GitHub App',
      'OpenAI Codex',
    ])
      expect(container.textContent).toContain(text);
    await act(async () => {
      clickNode(findButtonsByText(container, 'Disconnect')[0]!);
      await flush();
    });
    expect(changes).toEqual([]);
    await act(async () => {
      clickNode(findButtonsByText(container, 'Confirm disconnect')[0]!);
      await flush();
    });
    expect(changes).toEqual([{ name: 'weather', connected: false }]);
    await act(async () => {
      clickNode(findButtonsByText(container, 'Add custom MCP')[0]!);
      await flush();
    });
    expect(container.textContent).toContain('MCP endpoint');
    const descendants = (node: typeof container): (typeof container)[] => [
      node,
      ...node.childNodes.flatMap((child) =>
        descendants(child as typeof container),
      ),
    ];
    const props = (node: typeof container) =>
      Reflect.get(
        node,
        Object.keys(node).find((k) => k.startsWith('__reactProps$'))!,
      ) as {
        name?: string;
        onChange(event: unknown): void;
        onSubmit(event: unknown): void;
      };
    const form = descendants(container).find(
      (node) =>
        node.tagName === 'FORM' && node.textContent?.includes('MCP endpoint'),
    )!;
    const input = (name: string) =>
      props(
        descendants(form).find(
          (node) => node.tagName === 'INPUT' && props(node).name === name,
        )!,
      );
    const url = 'https://tides.example.com/mcp';
    await act(async () => {
      input('custom-mcp-label').onChange({ target: { value: 'Tides' } });
      input('custom-mcp-url').onChange({ target: { value: url } });
    });
    await act(async () => {
      expect(form.textContent).toContain('tides_search');
      input('custom-mcp-slug').onChange({ target: { value: 'sea' } });
    });
    await act(async () => {
      props(form).onSubmit({ preventDefault() {} });
      await flush();
    });
    expect(changes[1]).toEqual({ label: 'Tides', slug: 'sea', url });
    expect(
      descendants(container).find(
        (node) => node.getAttribute('aria-label') === 'MCP connections',
      )?.textContent,
    ).not.toContain('GitHub App');
    await act(async () =>
      clickNode(findButtonsByText(container, 'Choose tool slug')[0]!),
    );
    const rename = descendants(container).find(
      (node) =>
        node.tagName === 'FORM' && node.textContent.includes('notes_search'),
    )!;
    await act(async () => {
      props(rename).onSubmit({ preventDefault() {} });
      await flush();
    });
    expect(changes[2]).toEqual({
      name: 'custom0123456789abcdef',
      slug: 'notes',
    });
    await act(async () => {
      clickNode(findButtonsByText(container, 'Continue with a passkey')[0]!);
      await flush();
    });
    expect(logins).toBe(0);
    expect(destinations).toEqual([
      'https://console.example.com/#/settings/mate/connections/elevenlabs',
    ]);
    location.origin = 'https://console.example.com';
    await act(async () => {
      clickNode(findButtonsByText(container, 'General')[0]!);
      await flush();
    });
    await act(async () => {
      clickNode(findButtonsByText(container, 'Connections')[0]!);
      await flush();
    });
    await act(async () => {
      clickNode(findButtonsByText(container, 'Connect ElevenLabs')[0]!);
      await flush();
    });
    expect(logins).toBe(1);
    expect(destinations.at(-1)).toBe('https://provider.example.com/authorize');
    const limitsTab = findButtonsByText(container, 'Limits')[0];
    expect(limitsTab).toBeDefined();

    await act(async () => {
      clickNode(limitsTab!);
      await flush();
      await flush();
    });

    expect(container.textContent).toContain('Session defaults');
    expect(container.textContent).toContain('Principal limits');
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

    await act(async () => {
      clickNode(findButtonsByText(container, 'Controls')[0]!);
      await flush();
    });
    expect(container.textContent).toContain('Shared memory');
    expect(container.textContent).not.toContain('Run now');
    await act(async () => {
      clickNode(findButtonsByText(container, 'Spaces')[0]!);
      await flush();
    });
    expect(container.textContent).toContain('Private · default');
    expect(container.textContent).toContain('#ops');
    expect(container.textContent).toContain('#household');

    await act(async () => {
      root.unmount();
    });
    dom.document.body.removeChild(container);
  });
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
      case '/api/mate/admin/agents':
        return Response.json({
          agents: [],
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
    for (const label of [
      'New agent',
      'Agent ID',
      'Persona',
      'Additional instructions',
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
        ? Response.json(makeMe({ canManageAgents: false }))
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
