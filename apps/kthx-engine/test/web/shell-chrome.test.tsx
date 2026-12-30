import { describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AppListItem } from '../../src/commands/views.ts';
import { Screen, titleOf } from '../../src/web/app.tsx';
import { WORDMARK } from '../../src/web/brand.ts';
import { crumbsFor } from '../../src/web/components/breadcrumbs.tsx';
import {
  filterPalette,
  type PaletteCatalogue,
  paletteItems,
} from '../../src/web/components/command-palette.tsx';
import {
  AppShell,
  activeKey,
  FOOTER_SETTINGS,
  WORKSPACE,
} from '../../src/web/components/shell.tsx';
import type { UsageLight } from '../../src/web/components/status.tsx';
import { nextRunDay } from '../../src/web/views/mate/lib/automations.ts';
import {
  publishMateMe,
  publishMateThreads,
  resetSessionsStore,
} from '../../src/web/views/mate/lib/sessions-store.ts';
import type { Thread } from '../../src/web/views/mate/lib/types.ts';
import { APP_LIST, TARGET_LIST } from '../fixtures/scenarios.ts';
import { type FakeNode, installDomShim } from '../harness/dom.ts';
import { chooseMenuOption } from '../harness/picker.ts';

const OPERATOR = { id: 'operator', displayName: 'Ada Operator' };
const MEMBER = {
  id: 'member',
  displayName: 'Sam Member',
  role: 'member' as const,
};

function shell(
  path: string,
  apps?: readonly AppListItem[],
  principal = OPERATOR,
  sessions?: readonly Thread[],
  mateUsage?: UsageLight | null,
): string {
  return renderToStaticMarkup(
    <AppShell
      path={path}
      principal={principal}
      apps={apps}
      sessions={sessions}
      mateUsage={mateUsage}
      onNavigate={() => undefined}
      onSignOut={() => undefined}
      themeControl={<span>theme</span>}
    >
      <p>screen</p>
    </AppShell>,
  );
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

function app(
  overrides: Partial<AppListItem> & Pick<AppListItem, 'id' | 'name' | 'phase'>,
): AppListItem {
  return {
    target: 'Primary',
    vessel: 'vessel-a',
    url: '',
    urlLive: false,
    kind: 'service',
    source: 'example-org/infra',
    artifact: 'image · a1b2c3d4e5f6',
    ...overrides,
  };
}

describe('the shell names where it goes', () => {
  test('every rail destination is a word, not only a glyph', () => {
    const markup = shell('/builds');

    for (const label of ['Operations', 'Platform', 'New chat']) {
      expect(markup).toContain(`>${label}</span>`);
    }
  });

  test("each group's eyebrow names the list beneath it", () => {
    const markup = shell('/');

    for (const [id, label] of [
      ['sessions', 'All sessions'],
      ['crew', 'Crew'],
    ] as const) {
      expect(markup).toContain(`id="rail-group-${id}"`);
      expect(markup).toContain(`aria-labelledby="rail-group-${id}"`);
      expect(markup).toContain(`>${label}</`);
    }
  });

  test('renders a Sidebar landmark and responsive rail triggers without a bottom bar', () => {
    const markup = shell('/');

    expect(occurrences(markup, 'aria-label="Primary navigation"')).toBe(1);
    expect(occurrences(markup, 'aria-label="Toggle Sidebar"')).toBe(2);
    expect(markup).not.toContain('Primary navigation (compact)');
  });

  test('Settings is beside the account, with theme and version in its menu', async () => {
    const markup = shell('/');
    const footer = markup
      .split('data-slot="sidebar-footer"')[1]
      ?.split('</aside>')[0];
    expect(footer).toMatch(
      /aria-label="Account: Ada Operator".*aria-label="Settings"/s,
    );
    expect(footer).not.toContain('>theme<');

    const dom = installDomShim();
    const host = dom.document.createElement('div');
    const root = createRoot(host as unknown as Element);
    const navigated: string[] = [];
    let signedOut = 0;
    try {
      await act(async () => {
        root.render(
          <AppShell
            path="/"
            principal={OPERATOR}
            version="sha256:57fa33c28109"
            apps={[]}
            sessions={[]}
            mateUsage={null}
            onNavigate={(path) => navigated.push(path)}
            onSignOut={() => {
              signedOut += 1;
            }}
            themeControl={<span>theme</span>}
          >
            <p>screen</p>
          </AppShell>,
        );
      });

      const trigger = findNodes(
        host,
        (n) => n.getAttribute('aria-label') === 'Account: Ada Operator',
      )[0];
      expect(trigger).toBeDefined();
      expect(dom.document.body.textContent).not.toContain(
        'sha256:57fa33c28109',
      );

      await act(async () => {
        const props = reactProps(trigger!);
        (props.onPointerDown as ((ev: unknown) => void) | undefined)?.({
          button: 0,
          ctrlKey: false,
          pointerType: 'mouse',
          preventDefault() {},
        });
      });

      const content = dom.document.body.textContent;
      expect(content).toContain('theme');
      expect(content).toContain('sha256:57fa33c28109');
      expect(content).toContain('Agent tokens');
      expect(content).toContain('Sign out');
      expect(navigated).toEqual([]);
      expect(signedOut).toBe(0);
    } finally {
      await act(async () => root.unmount());
      dom.restore();
    }
  });

  test('results have somewhere to land on every screen', () => {
    expect(shell('/')).toContain('aria-label="Recent results"');
  });
});

test.each([
  '/apps',
  '/mate/automations',
  '/mate/automations/new',
  '/mate/analytics',
  '/mate/sessions',
])('%s keeps the page scroll', (path) =>
  expect(shell(path)).not.toContain('h-dvh overflow-hidden'),
);

describe('the active-entry rule: the most specific matching root wins', () => {
  const ALL = [...WORKSPACE, FOOTER_SETTINGS];

  test('Platform no longer lists Targets; the gear owns all settings bookmarks', () => {
    expect(WORKSPACE.some((item) => item.key === 'targets')).toBe(false);
    for (const path of [
      '/targets',
      '/repos',
      '/storage',
      '/settings/build/buckets',
    ]) {
      expect(activeKey(path, ALL)).toBe('settings');
    }
    for (const principal of [MEMBER, OPERATOR]) {
      const markup = shell('/targets', [], principal);
      expect(markup).not.toContain('href="/targets"');
      expect(markup).toContain(
        'aria-label="Settings" href="/settings/account"',
      );
    }
  });

  test('Agents owns its roster and automation routes', () => {
    expect(activeKey('/agents', ALL)).toBe('agents');
    expect(activeKey('/mate/automations/new', ALL)).toBe('agents');
    expect(crumbsFor('/agents')).toEqual([{ label: 'Agents' }]);
    expect(crumbsFor('/mate/automations/new')).toEqual([
      { label: 'Agents', path: '/agents' },
      { label: 'Automations', path: '/mate/automations' },
      { label: 'New Automation' },
    ]);
    expect(
      paletteItems(null, false, true).some(({ path }) => path === '/agents'),
    ).toBe(true);
    expect(
      paletteItems(null, true, false).some(({ path }) => path === '/agents'),
    ).toBe(false);
  });

  test('every /settings section lights Settings, identity included', () => {
    for (const path of [
      '/settings/identity',
      '/settings/connections',
      '/settings/installation',
      '/settings/notifications',
      '/settings/danger',
    ]) {
      expect(activeKey(path, ALL)).toBe('settings');
    }
  });

  test('a path nothing claims lights nothing', () => {
    expect(activeKey('/nowhere', ALL)).toBeUndefined();
  });

  test('every entry lights itself: navigating to its own path lands on its own key', () => {
    for (const entry of WORKSPACE) {
      expect(activeKey(entry.path, ALL)).toBe(entry.key);
    }
  });
});

describe('exactly one row lights, in the desktop rail, for a sample of paths', () => {
  function withinAside(markup: string): string {
    const start = markup.indexOf('<aside');
    return markup.slice(start, markup.indexOf('</aside>', start));
  }

  for (const path of [
    '/',
    '/overview',
    '/targets',
    '/settings/identity',
    '/settings/connections',
    '/builds',
    '/deploys/1187',
    '/apps/some-app',
    '/sites/acme',
  ]) {
    test(path, () => {
      const aside = withinAside(shell(path));
      expect(occurrences(aside, 'aria-current="page"')).toBe(1);
    });
  }
});

describe('a kthx site is under Apps', () => {
  function withinAside(markup: string): string {
    const start = markup.indexOf('<aside');
    return markup.slice(start, markup.indexOf('</aside>', start));
  }

  test('its workspace lights Platform in the rail', () => {
    const aside = withinAside(shell('/sites/acme'));
    const lit = aside.slice(
      aside.lastIndexOf('<button', aside.indexOf('aria-current="page"')),
    );
    expect(lit.slice(0, lit.indexOf('</button>'))).toContain('Platform');
  });

  test('the crumbs go through Apps to the site', () => {
    expect(crumbsFor('/sites/acme')).toEqual([
      { label: 'Apps', path: '/apps' },
      { label: 'acme' },
    ]);
  });

  test('both admin and member principals see New chat at the top of the rail', () => {
    expect(shell('/', undefined, OPERATOR)).toContain('New chat');
    expect(shell('/', undefined, MEMBER)).toContain('New chat');
    expect(shell('/', undefined, OPERATOR)).not.toContain('New App');
  });
});

describe('the Sessions group and Apps summary lights in the rail', () => {
  const sessions: readonly Thread[] = [
    {
      id: 's-run',
      title: 'Deploy triage',
      profile: 'operator',
      state: 'running',
      turns: 4,
      pullLinks: [
        'https://github.com/example/demo/pull/42',
        'https://github.com/example/demo/pull/43',
      ],
      updatedAt: new Date().toISOString(),
    },
    {
      id: 's-live',
      title: 'Site widget',
      profile: 'builder',
      state: 'idle',
      turns: 2,
      updatedAt: new Date().toISOString(),
    },
    {
      id: 's-quiet',
      title: 'Old archive',
      profile: 'investigator',
      state: 'idle',
      turns: 1,
      updatedAt: '2025-01-01T00:00:00Z',
    },
  ];

  const rows: readonly AppListItem[] = [
    app({ id: 'a1', name: 'hub', phase: 'LIVE', deployId: 1 }),
    app({ id: 'a2', name: 'api', phase: 'APPLYING', deployId: 2 }),
    app({ id: 'a3', name: 'wiki', phase: 'FAILED', deployId: 3 }),
  ];

  test('distinguishes live apps from pending and deploying apps', () => {
    expect(shell('/', [rows[0]!])).toContain('1 app live');
    expect(shell('/', rows.slice(0, 2))).toContain('1 deploying');
    expect(
      shell('/', [rows[0]!, app({ id: 'new', name: 'new', phase: 'PENDING' })]),
    ).toContain('1/2 live');
  });
  test('renders session lights, compact PR counts, usage light, and summarized Apps status', () => {
    const markup = shell('/mate/s-run', rows, OPERATOR, sessions, {
      turnsToday: 12,
      fallback: false,
    });

    for (const s of sessions) expect(markup).toContain(s.title);
    expect(markup).toContain('aria-label="Actions for Deploy triage"');
    expect(markup).toContain('12 turns today');
    expect(markup).not.toContain('4t');
    expect(markup).toContain('2 linked pull requests');
    expect(markup).toContain('+1');
    expect(markup).toContain('text-status-building');
    expect(markup).toContain('text-status-live');
    expect(markup).toContain('text-status-idle');
    expect(markup).toContain('text-status-failed');
    expect(markup).toContain('1 failed');
    for (const status of ['Running', 'Active', 'Idle'])
      expect(markup).toContain(`title="${status}"`);
    expect(markup).not.toContain('data-slot="tooltip-content"');
    expect(markup).not.toContain('max-h-[70dvh]');
  });

  test('renders the newest batch and gives the full list its own destination', () => {
    const many: Thread[] = Array.from({ length: 30 }, (_, index) => ({
      id: `id-${index}`,
      title: `session-${index}`,
      profile: 'operator',
      state: index === 9 ? 'running' : 'idle',
      updatedAt: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
    }));
    const markup = shell('/mate', undefined, OPERATOR, many);

    expect(markup).toContain('session-9');
    expect(markup).not.toContain('session-0');
    expect(markup).not.toContain('session-5');
    expect(markup).toContain('session-6');
    expect(markup).toContain('aria-label="All sessions"');
    expect(markup).not.toContain('aria-label="Search sessions"');
    expect(markup).toMatch(
      /aria-label="Search".*aria-label="New chat".*id="rail-group-crew".*id="rail-group-sessions"/s,
    );
  });

  test('keeps favourites ahead of live and idle sessions', () => {
    const markup = shell(
      '/mate',
      [],
      OPERATOR,
      sessions.map((session) => ({
        ...session,
        favourite: session.id === 's-quiet',
      })),
    );
    expect(markup).toContain('Old archive, Idle · investigator, favourite');
    expect(markup.indexOf('Old archive')).toBeLessThan(
      markup.indexOf('Deploy triage'),
    );
    expect(markup.indexOf('Old archive')).toBeLessThan(
      markup.indexOf('Site widget'),
    );
  });

  test('an absent sessions list renders the rail without breaking', () => {
    expect(() => shell('/')).not.toThrow();
    expect(shell('/')).toContain('New chat');
    expect(shell('/')).toContain('aria-labelledby="rail-group-sessions"');
  });

  test('shows activity without a quota warning', () => {
    const markup = shell('/mate', [], OPERATOR, sessions, {
      turnsToday: 380,
      fallback: false,
    });
    expect(markup).toContain('380 turns today');
    expect(markup).not.toContain('text-status-failed');
  });
});

describe('the crumb carries the object', () => {
  test('a detail route says which one, under the product name', () => {
    const markup = shell('/deploys/1187');

    expect(markup).toContain(`${WORDMARK} /`);
    expect(markup).toContain('#1187');
  });

  test('an App is named, where the header used to say only "Apps"', () => {
    expect(crumbsFor('/apps/morrow')).toEqual([
      { label: 'Apps', path: '/apps' },
      { label: 'morrow' },
    ]);
  });

  test('the last crumb is never a link to the page already open', () => {
    for (const path of ['/', '/builds', '/builds/42', '/settings/identity']) {
      expect(crumbsFor(path).at(-1)?.path).toBeUndefined();
    }
  });

  test('the three roots that became Settings sections say so', () => {
    expect(crumbsFor('/repos')).toEqual([
      { label: 'Settings', path: '/settings/account' },
      { label: 'Repositories' },
    ]);
    expect(crumbsFor('/storage').at(-1)?.label).toBe('Build infrastructure');
    expect(crumbsFor('/targets').at(-1)?.label).toBe('Deployment targets');
    expect(crumbsFor('/targets', false).at(-1)?.label).toBe('Access required');
    expect(crumbsFor('/settings/danger').at(-1)?.label).toBe('Not found');
  });
});

describe('the palette searches what the installation has', () => {
  const catalogue: PaletteCatalogue = {
    apps: APP_LIST.map((app) => ({ kind: 'app', key: app.id, app })),
    builds: [],
    deploys: [],
    targets: TARGET_LIST,
  };

  test('with nothing read yet it still navigates', () => {
    const items = paletteItems(null);

    expect(items.length).toBeGreaterThan(0);
    expect(
      items.every(
        (item) => item.group === 'Go to' || item.group === 'Settings',
      ),
    ).toBe(true);
  });

  test('offers Agent tokens only to the owner', () => {
    expect(
      paletteItems(null).some((item) => item.path === '/settings/identity'),
    ).toBe(true);
    expect(
      paletteItems(null, false).some(
        (item) => item.path === '/settings/identity',
      ),
    ).toBe(false);
  });

  test('search filters settings independently of App and Crew permissions', () => {
    const all = {
      ...catalogue,
      buckets: ['source-one'],
      registries: ['ghcr.io/team/project'],
    };
    const user = paletteItems(all, true, true, false);
    expect(
      user.filter((item) => item.group === 'Settings').map((item) => item.path),
    ).toEqual([
      '/settings/account',
      '/settings/mate',
      '/settings/appearance',
      '/settings/memory',
    ]);
    expect(user.some((item) => item.group === 'Targets')).toBe(false);
    expect(user.some((item) => item.path === '/apps/new')).toBe(true);
    expect(user.some((item) => item.path === '/agents')).toBe(true);
    const owner = paletteItems(all).filter((i) => i.group === 'Settings');
    for (const [term, path] of [
      ['voice', 'channels'],
      ['agent access', 'people'],
      ['avatar', 'appearance'],
      ['instructions', 'mate'],
      ['guardrails', 'policies'],
      ['remember', 'memory'],
    ] as const)
      expect(filterPalette(owner, term)[0]?.path).toBe(`/settings/${path}`);
    expect(filterPalette(owner, 'budget')).toHaveLength(0);
    const admin = paletteItems(all, false, true, false, true, false);
    expect(admin.some((i) => i.path === '/settings/policies')).toBe(false);
    expect(admin.some((i) => i.path === '/settings/people')).toBe(true);
    expect(admin.some((i) => i.path === '/settings/knowledge')).toBe(true);
    const limited = paletteItems(all, true, false, true, false);
    expect(limited.some((item) => item.path === '/settings/people')).toBe(
      false,
    );
    expect(filterPalette(limited, 'ghcr.io/team')[0]?.path).toBe(
      '/settings/build/registries/ghcr.io%2Fteam%2Fproject',
    );
    expect(filterPalette(limited, 'source-one')[0]?.path).toBe(
      '/settings/build/buckets/source-one',
    );
    expect(filterPalette(limited, 'registry')[0]?.path).toBe(
      '/settings/build/registries',
    );
    expect(filterPalette(limited, 'builders')[0]?.path).toBe(
      '/settings/build/builders',
    );
  });

  test('loaded rows become entries', () => {
    const labels = paletteItems(catalogue).map((item) => item.label);

    for (const app of APP_LIST) expect(labels).toContain(app.name);
  });

  test('a Target is vessel/adapter, because neither names it alone', () => {
    const targets = paletteItems(catalogue).filter(
      (item) => item.group === 'Targets',
    );

    expect(targets.length).toBe(TARGET_LIST.length);
    for (const target of TARGET_LIST) {
      expect(
        targets.find((item) => item.id === `target:${target.id}`)?.path,
      ).toBe(`/settings/targets/${encodeURIComponent(target.id)}`);
      expect(targets.map((item) => item.label)).toContain(
        `${target.vessel}/${target.adapter}`,
      );
    }
  });

  test('a literal hit outranks a subsequence one', () => {
    const items = paletteItems(catalogue);
    const [first] = filterPalette(items, 'wiki');

    expect(first?.label).toBe('wiki');
  });

  test.each(['janitor', 'janitor.kthx.dev', 'https://janitor.kthx.dev'])(
    'finds a site ahead of a session for %s',
    (query) => {
      const items = paletteItems({
        ...catalogue,
        apps: [
          ...catalogue.apps,
          {
            kind: 'site',
            key: 'site:janitor',
            site: {
              name: 'janitor',
              url: 'https://janitor.kthx.dev',
              provisioned: true,
              release: 1,
              held: false,
              createdAt: '',
            },
          },
        ],
        threads: [
          {
            id: 'janitor-session',
            title: query,
            profile: 'operator',
            state: 'idle',
            updatedAt: '',
          },
        ],
      });
      expect(filterPalette(items, query).slice(0, 2)).toMatchObject([
        { label: 'janitor', group: 'Apps', path: '/sites/janitor' },
        { group: 'Chat', path: '/mate/janitor-session' },
      ]);
    },
  );

  test('the list is capped, because nobody reads the thirteenth row', () => {
    expect(filterPalette(paletteItems(catalogue), '').length).toBeLessThan(13);
  });

  test('finds older sessions by summary', () => {
    const threads: Thread[] = Array.from({ length: 10 }, (_, index) => ({
      id: `id-${index}`,
      title: `Session ${index}`,
      summary: index === 9 ? 'certificate renewal' : undefined,
      profile: 'operator',
      state: 'idle',
      updatedAt: '',
    }));
    const [match] = filterPalette(
      paletteItems({ ...catalogue, threads }),
      'certificate renewal',
    );
    expect(match?.path).toBe('/mate/id-9');
  });

  test('a query that matches nothing matches nothing', () => {
    expect(filterPalette(paletteItems(catalogue), 'zzzzzz')).toEqual([]);
  });
});

test.each(['/mate', '/mate/thread-1'])(
  'chat uses the unified kthx shell and keeps the rail at %s',
  (path) => {
    const markup = shell(path, undefined, OPERATOR, [
      {
        id: 'thread-1',
        title: 'Cluster check',
        profile: 'operator',
        state: 'idle',
        updatedAt: new Date().toISOString(),
      },
    ]);
    expect(markup).toContain('min-h-0 overflow-hidden');
    expect(markup).not.toContain('chat-desk');
    expect(markup).toContain('data-slot="sidebar"');
    expect(markup).toContain('Toggle Sidebar');
    expect(markup).not.toContain('Primary navigation (compact)');
    expect(markup).toContain('aria-current="page"');
  },
);

function findNodes(
  root: FakeNode,
  pred: (node: FakeNode) => boolean,
  out: FakeNode[] = [],
): FakeNode[] {
  if (pred(root)) out.push(root);
  for (const child of root.childNodes) findNodes(child, pred, out);
  return out;
}

function reactProps(node: FakeNode): Record<string, unknown> {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'));
  return key
    ? ((node as unknown as Record<string, Record<string, unknown>>)[key] ?? {})
    : {};
}

test('fades only the bottom two intersecting session rows until scrolling ends', async () => {
  const dom = installDomShim({
    IntersectionObserver: class {
      observe() {}
      disconnect() {}
    },
  });
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const sessions = Array.from(
    { length: 30 },
    (_, i): Thread => ({
      id: `fade-${i}`,
      title: `Session ${i}`,
      profile: 'operator',
      state: 'idle',
      updatedAt: new Date(Date.UTC(2025, 0, 30 - i)).toISOString(),
      ...(i === 1
        ? { pullLinks: ['https://github.com/example/demo/pull/42'] }
        : {}),
    }),
  );

  try {
    await act(async () => {
      root.render(
        <AppShell
          path="/mate"
          principal={OPERATOR}
          apps={[]}
          sessions={sessions}
          onNavigate={() => undefined}
          onSignOut={() => undefined}
          themeControl={null}
        >
          <p>screen</p>
        </AppShell>,
      );
    });
    const list = findNodes(host, (node) =>
      node.classList.contains('rail-session-list'),
    )[0]!;
    let scrollHeight = 780;
    Object.defineProperties(list, {
      clientHeight: { value: 100 },
      clientTop: { value: 0 },
      scrollHeight: { get: () => scrollHeight },
    });
    const rows = list.children.filter((node) =>
      node.hasAttribute('data-session-row'),
    );
    const tops = [0, 28, 97, 125];
    const rect = list.getBoundingClientRect();
    for (const [i, row] of rows.entries()) {
      row.getBoundingClientRect = () => {
        const top = (tops[i] ?? 153 + (i - 4) * 28) - list.scrollTop;
        const height = i === 1 ? 42 : 28;
        return { ...rect, top, bottom: top + height, height };
      };
    }
    const faded = () =>
      list.children.flatMap((node) => {
        const weight = node.getAttribute('data-session-fade');
        return weight ? [[node.getAttribute('data-session-row'), weight]] : [];
      });
    const scrollTo = async (top: number) => {
      list.scrollTop = top;
      await act(async () => {
        list.dispatchEvent(new Event('scroll'));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };

    expect(
      list.children.some((node) => node.getAttribute('aria-hidden') === 'true'),
    ).toBe(true);
    await scrollTo(0);
    expect(faded()).toEqual([
      ['fade-1', 'previous'],
      ['fade-2', 'last'],
    ]);
    await scrollTo(30);
    expect(faded()).toEqual([
      ['fade-2', 'previous'],
      ['fade-3', 'last'],
    ]);
    await scrollTo(679.5);
    expect(faded()).toEqual([]);
    scrollHeight = 100;
    await scrollTo(0);
    expect(faded()).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    dom.restore();
  }
});

test('finds attached pull requests in All sessions and opens Automations through Agents', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const realFetch = globalThis.fetch;
  const pull = 'https://github.com/example/demo/pull/42';
  const otherPull = 'https://github.com/example/demo/pull/81';
  const web = {
    id: 'old',
    title: 'Old automation',
    pullLinks: [pull, otherPull],
    pullStates: { [pull]: 'merged' },
    state: 'closed',
    profile: 'custodian',
    updatedAt: '2025-01-01T00:00:00Z',
  };
  const slack = {
    ...web,
    pullLinks: [],
    id: 'slack:C123:1234567890.123456',
    title: 'Slack deploy',
    updatedAt: '2025-02-01T00:00:00Z',
    source: 'slack',
    state: 'running',
    profile: 'operator',
  };
  const navigated: string[] = [];
  const writes: unknown[] = [];
  let automationReads = 0;
  const automation = {
    id: 'schedule-id',
    title: 'Weekly summary',
    prompt: 'Summarize the notes.',
    profile: 'investigator',
    enabled: true,
    schedule: { time: '18:00', timezone: 'America/Halifax', weekday: 1 },
  };
  let admin = true;
  globalThis.fetch = (async (input, init) => {
    switch (String(input)) {
      case '/api/mate/me':
        return Response.json({
          person: { id: 'member', admin, superAdmin: admin },
          canManageAgents: admin,
          rexHost: 'rex.example.ts.net',
        });
      case '/api/mate/threads?scope=web':
        return Response.json({
          threads: [
            web,
            {
              ...web,
              id: 'starred',
              title: 'Pinned investigation',
              pullLinks: [],
              favourite: true,
            },
            {
              ...web,
              id: 'archived',
              title: 'Archived rollout',
              archived: true,
              favourite: true,
            },
          ],
        });
      case '/api/mate/threads?scope=external':
        return Response.json({ threads: [slack] });
      case '/api/mate/admin/automations':
        automationReads++;
        return admin
          ? Response.json({
              automations: [automation],
              profiles: ['investigator'],
            })
          : Response.json({ error: 'forbidden' }, { status: 403 });
      case '/api/mate/admin/automations/schedule-id/run':
        writes.push(init?.method);
        return Response.json({ started: true, threadId: 'scheduled:id' });
      default:
        return Response.json({}, { status: 404 });
    }
  }) as typeof fetch;
  const go = (path: string) => navigated.push(path);
  const render = (path: string, principal = OPERATOR) =>
    root.render(
      <AppShell
        path={path}
        principal={principal}
        apps={[]}
        onNavigate={go}
        onSignOut={() => {}}
        themeControl={null}
      >
        <Screen path={path} principal={principal} onNavigate={go} />
      </AppShell>,
    );
  const find = (label: string) =>
    findNodes(host, (node) => node.getAttribute('aria-label') === label)[0];
  const click = (node: FakeNode, ctrlKey = false) =>
    (reactProps(node).onClick as (event: unknown) => void)({
      button: 0,
      ctrlKey,
      currentTarget: node,
      preventDefault() {},
    });
  resetSessionsStore();
  try {
    await act(async () => render('/mate/sessions'));
    expect(find('All sessions')?.getAttribute('aria-current')).toBe('page');
    expect(host.textContent).toContain('Old automation');
    expect(host.textContent).toContain('Slack · operator · Running');
    expect(host.textContent).not.toContain('Archived rollout');
    const titles = find('Crew sessions')?.textContent ?? '';
    expect(titles).toContain('Pinned investigation');
    expect(titles).toContain('Slack deploy');
    expect(titles.indexOf('Pinned investigation')).toBeLessThan(
      titles.indexOf('Slack deploy'),
    );
    const archiveToggle = findNodes(
      host,
      (node) =>
        node.tagName === 'BUTTON' && node.textContent === 'Archived sessions',
    )[0]!;
    await act(async () => click(archiveToggle));
    expect(find('Crew sessions')?.textContent).toContain('Archived rollout');
    expect(find('Crew sessions')?.textContent).not.toContain('Old automation');
    await act(async () => click(archiveToggle));
    const favouriteToggle = findNodes(
      host,
      (node) => node.tagName === 'BUTTON' && node.textContent === 'Favourites',
    )[0]!;
    await act(async () => click(favouriteToggle));
    expect(find('Crew sessions')?.textContent).toContain('Archived rollout');
    expect(find('Crew sessions')?.textContent).not.toContain('Old automation');
    await act(async () => click(favouriteToggle));
    const search = find('Search sessions');
    expect(search).toBeDefined();
    await act(async () => {
      (reactProps(search!).onChange as (event: unknown) => void)({
        target: { value: 'Slack' },
      });
    });
    expect(host.textContent).not.toContain('Old automation');
    await act(async () => {
      (reactProps(search!).onChange as (event: unknown) => void)({
        target: { value: '#42' },
      });
    });
    const sessions = find('Crew sessions')!;
    const links = findNodes(sessions, (node) => node.tagName === 'A');
    expect(links.map((node) => node.getAttribute('href'))).toEqual([
      pull,
      otherPull,
    ]);
    expect(links[0]?.textContent).toContain('merged pull request');
    expect(links[0]?.textContent).toContain('example/demo#42');
    expect(sessions.textContent).not.toContain('Slack deploy');
    expect(find('Workers')).toBeUndefined();
    await act(async () =>
      click(findNodes(sessions, (node) => node.tagName === 'BUTTON')[0]!),
    );
    expect(navigated.at(-1)).toBe('/mate/old');

    expect(find('Automations')).toBeUndefined();
    expect(find('Terminal')?.getAttribute('href')).toBe('/terminal');
    expect(find('Overview')?.getAttribute('href')).toBe('/overview');
    await act(async () => click(find('Operations')!));
    expect(find('Supply chain')?.getAttribute('href')).toBe('/builds');
    expect(find('Analytics')?.getAttribute('href')).toBe('/mate/analytics');
    expect(titleOf('/mate/analytics')).toContain('Analytics');
    expect(crumbsFor('/mate/analytics').at(-1)?.label).toBe('Analytics');
    expect(titleOf('/terminal')).toContain('Terminal');
    expect(crumbsFor('/terminal').at(-1)?.label).toBe('Terminal');
    const agents = find('Agents')!;
    expect(agents.tagName).toBe('A');
    expect(agents.getAttribute('href')).toBe('/agents');
    click(agents, true);
    expect(navigated.at(-1)).toBe('/mate/old');
    await act(async () => click(agents));
    expect(navigated.at(-1)).toBe('/agents');
    await act(async () => render('/agents'));
    const automationTab = () =>
      findNodes(
        find('Agent surfaces')!,
        (node) =>
          node.getAttribute('role') === 'tab' &&
          node.textContent === 'Automations',
      )[0]!;
    await act(async () => click(automationTab()));
    expect(navigated.at(-1)).toBe('/mate/automations');
    await act(async () => render('/mate/automations'));
    expect(find('Agents')?.getAttribute('aria-current')).toBe('page');
    expect(automationTab().getAttribute('aria-selected')).toBe('true');
    expect(titleOf('/mate/automations')).toContain('Automations');
    expect(crumbsFor('/mate/automations').at(-1)?.label).toBe('Automations');
    expect(host.textContent).toContain('Every Monday at 18:00 America/Halifax');
    expect(host.textContent).not.toContain('Built-in schedules');
    const runs = find('Recent automation runs')!;
    expect(runs.textContent).toContain('Old automation');
    expect(runs.textContent).not.toContain('Slack deploy');
    await act(async () =>
      click(findNodes(runs, (node) => node.tagName === 'BUTTON')[0]!),
    );
    expect(navigated.at(-1)).toBe('/mate/old');
    const run = {
      id: 'live',
      automationId: automation.id,
      title: 'First result',
      profile: automation.profile,
      updatedAt: '2026-03-01T13:00:00Z',
      state: 'queued' as const,
    };
    const other = {
      ...run,
      id: 'other',
      automationId: 'other',
      title: 'Other schedule',
    };
    await act(async () => publishMateThreads([other, run]));
    await act(async () => click(find('Show runs for Weekly summary')!));
    const history = () => find('Recent automation runs')?.textContent;
    expect(history()).toContain('First result');
    expect(history()).not.toContain('Other schedule');
    await act(async () => click(find('In progress')!));
    expect(history()).toContain('Queued');
    await act(async () =>
      publishMateThreads([other, { ...run, state: 'running' }]),
    );
    expect(history()).toContain('Running');
    await act(async () =>
      publishMateThreads([other, { ...run, state: 'closed' }]),
    );
    expect(host.textContent).toContain('Nothing in progress');
    await act(async () => click(find('Show all schedules')!));
    expect(history()).toContain('Other schedule');
    expect(history()).toContain('Closed');
    await act(async () => click(find('Run Weekly summary now')!));
    expect(writes.at(-1)).toBe('POST');
    expect(navigated.at(-1)).toBe('/mate/scheduled%3Aid');

    const beforeMember = automationReads;
    await act(async () => render('/mate/automations', MEMBER));
    if (find('Operations')?.getAttribute('aria-expanded') !== 'true')
      await act(async () => click(find('Operations')!));
    expect(find('Supply chain')).toBeDefined();
    expect(find('Analytics')).toBeUndefined();
    expect(find('Automations')).toBeUndefined();
    expect(find('Terminal')).toBeUndefined();
    expect(find('Agent surfaces')).toBeUndefined();
    expect(host.textContent).toContain('Crew admin access required');
    expect(automationReads).toBe(beforeMember);

    admin = false;
    await act(async () => root.render(null));
    resetSessionsStore();
    await act(async () => render('/mate/automations'));
    expect(find('Automations')).toBeUndefined();
    expect(find('Run Weekly summary now')).toBeUndefined();
    expect(find('Terminal')).toBeUndefined();
    expect(find('Agent surfaces')).toBeUndefined();
    expect(host.textContent).toContain('Crew admin access required');
  } finally {
    await act(async () => root.unmount());
    resetSessionsStore();
    globalThis.fetch = realFetch;
    dom.restore();
  }
});

test('the schedule preview uses the selected zone’s day and skips elapsed slots', () => {
  const now = new Date('2026-01-05T03:30:00Z');
  const schedule = { time: '23:45', timezone: 'America/Halifax', weekday: 0 };
  expect(nextRunDay(schedule, now)).toBe('Today');
  expect(nextRunDay({ ...schedule, weekday: 1 }, now)).toBe('Tomorrow');
  expect(nextRunDay({ ...schedule, weekday: null, time: '23:30' }, now)).toBe(
    'Tomorrow',
  );
  expect(nextRunDay({ ...schedule, timezone: 'not-a-zone' }, now)).toBeNull();
});

test('creates an automation with the chosen profile, model, prompt, and local schedule', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const realFetch = globalThis.fetch;
  const requests: unknown[] = [];
  const navigated: string[] = [];
  const onNavigate = (path: string) => navigated.push(path);
  globalThis.fetch = (async (input, init) => {
    if (String(input) === '/api/mate/admin/automations') {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        requests.push(body);
        return Response.json({ ...body, id: 'abc' }, { status: 201 });
      }
      return Response.json({
        automations: [],
        profiles: ['operator', 'investigator'],
        models: ['aperture/gpt-6-luna'],
      });
    }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  const change = (node: FakeNode, value: string) =>
    (reactProps(node).onChange as (event: unknown) => void)({
      target: { value },
    });
  const byId = (id: string) =>
    findNodes(host, (node) => node.getAttribute('id') === id)[0]!;
  try {
    await act(async () => {
      root.render(
        <Screen
          path="/mate/automations/new"
          principal={OPERATOR}
          onNavigate={onNavigate}
        />,
      );
    });
    expect(host.textContent).toContain('New Automation');
    const [model, repeat] = findNodes(
      host,
      (node) => node.tagName === 'SELECT',
    );
    await act(async () => {
      change(byId('automation-name'), 'Weekly notes');
      change(
        findNodes(host, (node) => node.tagName === 'TEXTAREA')[0]!,
        'Summarize the notes.',
      );
      expect(model?.textContent).toContain('Use agent default');
      change(model!, 'aperture/gpt-6-luna');
      change(repeat!, '1');
      change(byId('automation-time'), '09:30');
      change(byId('automation-zone'), 'America/Halifax');
    });
    const agentPicker = findNodes(
      host,
      (node) => node.getAttribute('aria-label') === 'Agent',
    )[0]!;
    await chooseMenuOption(agentPicker, dom.document.body, 'investigator');
    const form = findNodes(host, (node) => node.tagName === 'FORM')[0]!;
    await act(async () => {
      (reactProps(form).onSubmit as (event: unknown) => void)({
        preventDefault() {},
      });
    });
    expect(requests).toEqual([
      {
        title: 'Weekly notes',
        prompt: 'Summarize the notes.',
        profile: 'investigator',
        model: 'aperture/gpt-6-luna',
        enabled: true,
        schedule: { time: '09:30', timezone: 'America/Halifax', weekday: 1 },
      },
    ]);
    expect(navigated).toEqual(['/mate/automations']);
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = realFetch;
    dom.restore();
  }
});

describe('SidebarTrigger collapses desktop rail and opens mobile Sheet with the same sidebar', () => {
  test('toggles desktop sidebar and opens mobile sheet on narrow viewports', async () => {
    let mobile = false;
    let reachEnd: (() => void) | undefined;
    const originalObserver = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        reachEnd = () => callback([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
    const dom = installDomShim({
      matchMedia: () => ({ matches: mobile }),
    });
    const host = dom.document.createElement('div');
    const root = createRoot(host as unknown as Element);

    try {
      await act(async () => {
        root.render(
          <AppShell
            path="/mate/s-1"
            principal={OPERATOR}
            apps={[]}
            sessions={[
              {
                id: 's-1',
                title: 'Deploy triage',
                profile: 'operator',
                state: 'running',
                updatedAt: new Date().toISOString(),
              },
              {
                id: 'discord:call',
                title: 'Voice history',
                source: 'discord',
                canDrive: false,
                profile: 'operator',
                state: 'idle',
                updatedAt: new Date().toISOString(),
              },
              {
                id: 's-2',
                title: 'Archived rollout',
                profile: 'operator',
                state: 'idle',
                archived: true,
                updatedAt: new Date().toISOString(),
              },
              {
                id: 'scheduled',
                title: 'Scheduled report',
                profile: 'operator',
                automationId: 'daily',
                state: 'idle',
                updatedAt: new Date().toISOString(),
              },
              ...Array.from(
                { length: 25 },
                (_, index): Thread => ({
                  id: `older-${index}`,
                  title: `Older session ${index}`,
                  ...(index === 0
                    ? {
                        spaceId: 'garden',
                        summary: 'Plant tomatoes',
                        favourite: false,
                      }
                    : {}),
                  profile: 'operator',
                  state: 'idle',
                  updatedAt: new Date(
                    Date.UTC(2026, 0, index + 1),
                  ).toISOString(),
                }),
              ),
            ]}
            mateUsage={{ turnsToday: 3, fallback: false }}
            onNavigate={() => undefined}
            onSignOut={() => undefined}
            themeControl={<span>theme</span>}
          >
            <p>screen</p>
          </AppShell>,
        );
      });

      const aside = () =>
        findNodes(host, (n) => n.getAttribute('data-slot') === 'sidebar')[0];
      const trigger = () =>
        findNodes(
          host,
          (n) => n.getAttribute('aria-label') === 'Toggle Sidebar',
        )[0];

      expect(aside()?.getAttribute('data-state')).toBe('expanded');
      const platform = findNodes(
        host,
        (n) => n.getAttribute('aria-label') === 'Platform',
      )[0]!;
      const togglePlatform = () =>
        act(async () => {
          (reactProps(platform).onClick as (event: unknown) => void)({
            defaultPrevented: false,
          });
        });
      expect(platform.getAttribute('aria-expanded')).toBe('false');
      await togglePlatform();
      expect(platform.getAttribute('aria-expanded')).toBe('true');
      for (const path of ['/apps', '/deploys', '/datastores', '/functions'])
        expect(
          findNodes(aside()!, (n) => n.getAttribute('href') === path),
        ).toHaveLength(1);
      await togglePlatform();
      expect(platform.getAttribute('aria-expanded')).toBe('false');
      const oldestSession = () =>
        findNodes(
          host,
          (node) => node.getAttribute('href') === '/mate/older-0',
        )[0];
      expect(oldestSession()).toBeUndefined();
      expect(reachEnd).toBeDefined();
      await act(async () => reachEnd?.());
      expect(oldestSession()).toBeDefined();

      const filter = findNodes(
        host,
        (n) => n.getAttribute('aria-label') === 'Filter sessions',
      )[0]!;
      expect(aside()?.textContent).not.toContain('Archived rollout');
      const openFilter = () => {
        (reactProps(filter).onPointerDown as (event: unknown) => void)({
          button: 0,
          ctrlKey: false,
          pointerType: 'mouse',
          preventDefault() {},
        });
      };
      expect(aside()?.textContent).not.toContain('Scheduled report');
      await act(async () => openFilter());
      const toggleFilter = async (label: string) => {
        const option = findNodes(
          dom.document.body,
          (node) =>
            node.getAttribute('role') === 'menuitemcheckbox' &&
            node.textContent === label,
        )[0]!;
        await act(async () => {
          (reactProps(option).onClick as (event: unknown) => void)({
            currentTarget: option,
            preventDefault() {},
          });
        });
      };
      const byLabel = (label: string) =>
        findNodes(host, (n) => n.getAttribute('aria-label') === label)[0];
      const press = async (label: string) => {
        await act(async () => {
          (reactProps(byLabel(label)!).onClick as () => void)();
        });
      };
      expect(aside()?.textContent).not.toContain('Voice history');
      await toggleFilter('Discord');
      expect(aside()?.textContent).toContain('Voice history');
      await press('Reset session filters');
      expect(aside()?.textContent).not.toContain('Voice history');
      await toggleFilter('Group by space');
      expect(byLabel('Show only Private')).toBeDefined();
      await act(async () => reachEnd?.());
      await press('Show only #garden');
      expect(oldestSession()).toBeDefined();
      expect(aside()?.textContent).not.toContain('Deploy triage');
      await press('Clear #garden filter');
      await toggleFilter('Live only');
      expect(aside()?.textContent).toContain('Deploy triage');
      expect(aside()?.textContent).not.toContain('Older session');
      await press('Reset session filters');
      await press('Find in sessions');
      await act(async () => {
        (
          reactProps(byLabel('Search sessions')!).onChange as (
            e: unknown,
          ) => void
        )({ target: { value: 'TOMATOES' } });
      });
      expect(oldestSession()).toBeDefined();
      expect(aside()?.textContent).not.toContain('Deploy triage');
      await press('Reset session filters');
      await toggleFilter('Archived');
      expect(aside()?.textContent).toContain('Archived rollout');
      expect(aside()?.textContent).toContain('Deploy triage');
      expect(oldestSession()).toBeUndefined();
      await toggleFilter('Unarchived');
      expect(aside()?.textContent).not.toContain('Deploy triage');
      await toggleFilter('Unarchived');
      await toggleFilter('Automations');
      expect(aside()?.textContent).toContain('Scheduled report');
      expect(aside()?.textContent).toContain('Deploy triage');
      await toggleFilter('Conversations');
      expect(aside()?.textContent).toContain('Scheduled report');
      expect(aside()?.textContent).not.toContain('Deploy triage');
      expect(aside()?.textContent).not.toContain('Archived rollout');
      await act(async () =>
        publishMateMe({
          person: { id: 'ada', name: 'Ada', profile: 'operator', voice: false },
          profiles: ['operator'],
          personalProfile: {
            id: 'operator',
            personalChat: true,
            name: 'Skipper',
          },
        }),
      );
      expect(
        findNodes(
          host,
          (n) => n.getAttribute('data-slot') === 'sidebar-footer',
        )[0]?.textContent,
      ).not.toContain('Skipper');
      const header = findNodes(
        host,
        (n) => n.getAttribute('data-slot') === 'sidebar-header',
      )[0];
      const brandRow = header?.childNodes.find(
        (child) => findNodes(child, (n) => n === trigger()).length > 0,
      );
      expect(brandRow?.textContent).not.toContain('kthx');
      expect(brandRow?.childNodes.at(-1)).toBe(trigger());
      expect(brandRow?.textContent).not.toContain('New chat');
      function checkLogo(root: FakeNode) {
        const menus = findNodes(
          root,
          (n) => n.getAttribute('aria-label') === 'Default agent: Skipper',
        );
        const fleet = (n: FakeNode) =>
          n.getAttribute('viewBox') === '0 0 64 64' &&
          n.getAttribute('class') === 'size-8 shrink-0';
        expect(menus).toHaveLength(0);
        expect(findNodes(root, fleet)[0]?.getAttribute('aria-hidden')).toBe(
          'true',
        );
        const footer = findNodes(
          root,
          (n) => n.getAttribute('data-slot') === 'sidebar-footer',
        );
        expect(footer).toHaveLength(1);
        expect(findNodes(footer[0]!, fleet)).toHaveLength(0);
        expect(findNodes(root, fleet)).toHaveLength(1);
        expect(root.textContent.includes('CREW_')).toBe(
          root !== host || aside()?.getAttribute('data-state') !== 'collapsed',
        );
      }
      checkLogo(host);

      await act(async () => {
        (reactProps(trigger()!).onClick as () => void)?.();
      });
      expect(aside()?.getAttribute('data-state')).toBe('collapsed');

      checkLogo(host);
      mobile = true;
      await act(async () => {
        (reactProps(trigger()!).onClick as () => void)?.();
      });

      const mobileDrawer = findNodes(
        dom.document.body,
        (n) => n.getAttribute('data-slot') === 'sidebar-mobile',
      )[0];
      expect(mobileDrawer).toBeDefined();
      checkLogo(mobileDrawer!);
      expect(mobileDrawer?.textContent).toContain('Deploy triage');
      expect(mobileDrawer?.textContent).toContain('All sessions');
      expect(mobileDrawer?.textContent).toContain('Crew');
      expect(mobileDrawer?.textContent).toContain('Platform');
    } finally {
      await act(async () => root.unmount());
      resetSessionsStore();
      globalThis.IntersectionObserver = originalObserver;
      dom.restore();
    }
  });
});

test('Terminal falls back when Direct is blocked and keeps Server on the selected host', async () => {
  const attempts: string[] = [];
  class Socket extends EventTarget {
    constructor(url: string) {
      super();
      attempts.push(url);
      if (url.endsWith('/api/control')) throw new Error('Direct blocked');
      queueMicrotask(() => {
        this.dispatchEvent(new CloseEvent('close', { code: 4403 }));
      });
    }
    close() {}
  }
  const dom = installDomShim({
    location: new URL('https://console.example/'),
    WebSocket: Socket,
  });
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const click = async (label: string) => {
    const button = findNodes(
      host,
      (node) => node.tagName === 'BUTTON' && node.textContent === label,
    )[0]!;
    await act(async () => (reactProps(button).onClick as () => void)());
    await act(async () => {
      await Bun.sleep(5);
    });
  };
  try {
    publishMateMe({
      person: {
        id: 'owner',
        name: 'Owner',
        profile: 'operator',
        voice: false,
        superAdmin: true,
      },
      profiles: [],
      canManageAgents: true,
      rexHost: 'rex.example.ts.net',
      rexTallboyHost: 'tallboy-rex.example.ts.net',
      rexRegistry: {
        approved: [
          'rex.example.ts.net',
          'tallboy-rex.example.ts.net',
          'spore.example.ts.net',
        ],
        rows: [
          {
            name: 'Workstation',
            host: 'tallboy-rex.example.ts.net',
            platform: 'Windows',
            enabled: true,
            isDefault: false,
          },
          {
            name: 'Rex',
            host: 'rex.example.ts.net',
            platform: 'Linux',
            enabled: true,
            isDefault: true,
          },
          {
            name: 'spore',
            host: 'spore.example.ts.net',
            platform: 'Linux',
            enabled: true,
            isDefault: false,
          },
        ],
      },
      rexTargets: [
        { id: 'rex', label: 'Rex', host: 'rex.example.ts.net', direct: true },
        {
          id: 'tallboy',
          label: 'Tallboy',
          host: 'tallboy-rex.example.ts.net',
          direct: true,
        },
        {
          id: 'spore',
          label: 'spore',
          host: 'spore.example.ts.net',
          directPort: 7297,
          direct: false,
        },
      ],
    });
    await act(async () =>
      root.render(
        <Screen path="/terminal" principal={OPERATOR} onNavigate={() => {}} />,
      ),
    );
    await act(async () => {
      await Bun.sleep(5);
    });
    expect(host.textContent).toContain('Rex refused the kthx connection');
    await click('Server');
    await click('Workstation');
    expect(host.textContent).toContain(
      'Workstation refused the kthx connection',
    );
    await click('Auto');
    await click('spore');
    expect(host.textContent).toContain('spore refused the kthx connection');
    expect(attempts).toEqual([
      'wss://rex.example.ts.net/api/control',
      'wss://console.example/api/mate/rex',
      'wss://console.example/api/mate/rex',
      'wss://console.example/api/mate/rex/tallboy',
      'wss://tallboy-rex.example.ts.net/api/control',
      'wss://console.example/api/mate/rex/tallboy',
      'wss://console.example/api/mate/rex/spore',
    ]);
  } finally {
    await act(async () => root.unmount());
    resetSessionsStore();
    dom.restore();
  }
});
