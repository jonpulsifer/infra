import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AppListItem } from '../../src/commands/views.ts';
import { PRODUCT_NAME, WORDMARK } from '../../src/web/brand.ts';
import { crumbsFor } from '../../src/web/components/breadcrumbs.tsx';
import {
  filterPalette,
  type PaletteCatalogue,
  paletteItems,
} from '../../src/web/components/command-palette.tsx';
import {
  AppShell,
  activeKey,
  DEVELOPER,
  FOOTER_SETTINGS,
  PHONE_NAV,
  WORKSPACE,
} from '../../src/web/components/shell.tsx';
import type { UsageLight } from '../../src/web/components/status.tsx';
import type { Thread } from '../../src/web/views/mate/lib/types.ts';
import { APP_LIST, TARGET_LIST } from '../fixtures/scenarios.ts';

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

    for (const label of [
      'Overview',
      'Apps',
      'All sessions',
      'Supply chain',
      'Deploys',
    ]) {
      expect(markup).toContain(`>${label}</span>`);
    }
  });

  test("each group's eyebrow names the list beneath it", () => {
    const markup = shell('/');

    for (const [id, label] of [
      ['sessions', 'Sessions'],
      ['workspace', 'Workspace'],
      ['developer', 'Developer'],
    ] as const) {
      expect(markup).toContain(`id="rail-group-${id}"`);
      expect(markup).toContain(`aria-labelledby="rail-group-${id}"`);
      expect(markup).toContain(`>${label}</h2>`);
    }
  });

  test('the two navigations are two landmarks with two names', () => {
    const markup = shell('/');

    expect(occurrences(markup, 'aria-label="Primary navigation"')).toBe(1);
    expect(
      occurrences(markup, 'aria-label="Primary navigation (compact)"'),
    ).toBe(1);
  });

  test('the operator is a control, not a title attribute', () => {
    const markup = shell('/');

    expect(markup).toContain('aria-label="Account: Ada Operator"');
    expect(markup).toContain('Identity and passkeys');
    expect(markup).toContain('Sign out');
  });

  test('results have somewhere to land on every screen', () => {
    expect(shell('/')).toContain('aria-label="Recent results"');
  });
});

describe('the active-entry rule: the most specific matching root wins', () => {
  const ALL = [...WORKSPACE, ...DEVELOPER, FOOTER_SETTINGS];

  test('/targets lights Targets, not Settings', () => {
    expect(activeKey('/targets', ALL)).toBe('targets');
  });

  test('/repos and /storage light Targets too — the same alias', () => {
    expect(activeKey('/repos', ALL)).toBe('targets');
    expect(activeKey('/storage', ALL)).toBe('targets');
  });

  test('the Developer pages light their own entries', () => {
    expect(activeKey('/cli', ALL)).toBe('cli');
    expect(activeKey('/sdk', ALL)).toBe('sdk');
    expect(activeKey('/mcp', ALL)).toBe('mcp');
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
    for (const entry of [...WORKSPACE, ...DEVELOPER]) {
      expect(activeKey(entry.path, ALL)).toBe(entry.key);
    }
  });
});

describe('the phone bar answers for every workspace destination', () => {
  test('every WORKSPACE root lights some phone-bar entry', () => {
    for (const entry of WORKSPACE) {
      for (const root of entry.roots) {
        expect(activeKey(root, PHONE_NAV)).toBeDefined();
      }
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
    '/deploys/1187',
    '/apps/some-app',
    '/sites/acme',
    '/cli',
    '/mcp',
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

  test('its workspace lights Apps in the rail', () => {
    const aside = withinAside(shell('/sites/acme'));
    const lit = aside.slice(
      aside.lastIndexOf('<button', aside.indexOf('aria-current="page"')),
    );
    expect(lit.slice(0, lit.indexOf('</button>'))).toContain('Apps');
  });

  test('and Apps on the phone bar', () => {
    expect(activeKey('/sites/acme', PHONE_NAV)).toBe('apps');
  });

  test('the crumbs go through Apps to the site', () => {
    expect(crumbsFor('/sites/acme')).toEqual([
      { label: 'Apps', path: '/apps' },
      { label: 'acme' },
    ]);
  });

  test('the phone bar keeps eight entries including Chat', () => {
    expect(PHONE_NAV).toHaveLength(8);
    expect(PHONE_NAV.some((item) => item.key === 'mate')).toBe(true);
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
      updatedAt: new Date().toISOString(),
    },
    {
      id: 's-live',
      title: 'Quick site widget',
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

  test('renders session lights, turn counts, usage light, and summarized Apps status', () => {
    const markup = shell('/mate/s-run', rows, OPERATOR, sessions, {
      turnsToday: 12,
      dailyTurns: 400,
      fallback: false,
    });

    for (const s of sessions) expect(markup).toContain(s.title);
    expect(markup).toContain('12/400');
    expect(markup).toContain('4t');
    expect(markup).toContain('text-status-building');
    expect(markup).toContain('text-status-live');
    expect(markup).toContain('text-status-idle');
    expect(markup).toContain('text-status-failed');
    expect(markup).toContain('1 err');
  });

  test('caps sessions at 8 and prioritizes running sessions first', () => {
    const many: Thread[] = Array.from({ length: 10 }, (_, index) => ({
      id: `id-${index}`,
      title: `session-${index}`,
      profile: 'operator',
      state: index === 9 ? 'running' : 'idle',
      updatedAt: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
    }));
    const markup = shell('/mate', undefined, OPERATOR, many);

    expect(markup).toContain('session-9');
    expect(markup).not.toContain('session-0');
    expect(markup).not.toContain('session-1');
  });

  test('an absent sessions list renders the rail without breaking', () => {
    expect(() => shell('/')).not.toThrow();
    expect(shell('/')).toContain('All sessions');
  });
});

describe('the footer says what is running', () => {
  test('the version the deployment states, verbatim', () => {
    const markup = renderToStaticMarkup(
      <AppShell
        path="/"
        principal={OPERATOR}
        version="sha256:57fa33c28109"
        onNavigate={() => undefined}
        onSignOut={() => undefined}
        themeControl={<span>theme</span>}
      >
        <p>screen</p>
      </AppShell>,
    );

    expect(markup).toContain('<footer');
    expect(markup).toContain(`${PRODUCT_NAME} sha256:57fa33c28109`);
  });

  test('and nothing where the deployment states none', () => {
    expect(shell('/')).not.toContain('<footer');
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
      { label: 'Settings', path: '/settings/connections' },
      { label: 'Connections' },
    ]);
  });
});

describe('the palette searches what the installation has', () => {
  const catalogue: PaletteCatalogue = {
    apps: APP_LIST,
    builds: [],
    deploys: [],
    targets: TARGET_LIST,
  };

  test('with nothing read yet it still navigates', () => {
    const items = paletteItems(null);

    expect(items.length).toBeGreaterThan(0);
    expect(items.every((item) => item.group === 'Go to')).toBe(true);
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

  test('the list is capped, because nobody reads the thirteenth row', () => {
    expect(filterPalette(paletteItems(catalogue), '').length).toBeLessThan(13);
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
    expect(markup).not.toContain('chat-desk');
    expect(markup).toContain('<aside');
    expect(markup).toContain('Primary navigation (compact)');
    expect(markup).toContain('aria-current="page"');
  },
);
