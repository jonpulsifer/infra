import { expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  TargetListItem,
  WorkspaceView,
} from '../../src/commands/views.ts';
import { Screen } from '../../src/web/app.tsx';
import { WorkspaceScreen } from '../../src/web/views/apps/workspace.tsx';
import { TargetsScreen } from '../../src/web/views/targets/list.tsx';
import { TARGET_LIST, WORKSPACE_SCENARIOS } from '../fixtures/scenarios.ts';
import { type FakeNode, installDomShim } from '../harness/dom.ts';

const run = {
  ...TARGET_LIST[1]!,
  id: 'east/run #1%',
  vessel: 'east',
} satisfies TargetListItem;
const site = {
  ...TARGET_LIST[2]!,
  id: 'east/static',
  vessel: run.vessel,
  health: 'unhealthy',
  prerequisiteFailures: ['Static hosting needs setup'],
  prerequisites: [
    { name: 'PLATFORM_API', met: false, detail: 'Static hosting needs setup' },
  ],
} satisfies TargetListItem;
const waiting = {
  ...site,
  id: 'waiting',
  vessel: 'west',
  configured: false,
  status: 'disconnected',
} satisfies TargetListItem;
const workspace: WorkspaceView = {
  ...WORKSPACE_SCENARIOS.service,
  target: site.adapter,
  targetId: site.id,
  vessel: site.vessel,
  runtime: { kind: 'none', because: 'No logs' },
  prerequisitesMet: false,
  unmetPrerequisites: site.prerequisites,
};

function find(
  root: FakeNode,
  match: (node: FakeNode) => boolean,
): FakeNode | undefined {
  if (match(root)) return root;
  for (const child of root.children) {
    const found = find(child, match);
    if (found) return found;
  }
}

function mount() {
  const responses: Record<string, unknown> = {
    listAppRows: { rows: [], sites: { state: 'ok', total: 0 } },
    listDatastores: { datastores: [] },
    listBuilds: { builds: [], nextBefore: null },
    listAllDeploys: { deploys: [], nextBefore: null },
    listTargets: {
      targets: [run, site, waiting],
      vessels: [],
      pending: [
        {
          kind: 'gcp-project',
          vessel: 'west',
          surfaces: ['static'],
          proposal: { carriedFrom: null },
        },
      ],
    },
    getAppWorkspace: { workspace },
  };
  const dom = installDomShim({
    fetch: async (url: string) => {
      if (url === '/api/mate/admin/capacity')
        return Response.json({
          turns: [
            { lane: 'interactive', running: 0, used: 4, cap: 5, queued: 0 },
          ],
          workers: [],
        });
      const name = url.split('/').at(-1) ?? '';
      return Object.hasOwn(responses, name)
        ? Response.json({ ok: true, value: responses[name] })
        : Response.json([]);
    },
  });
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const button = (title: string) =>
    find(
      host,
      (node) => node.tagName === 'BUTTON' && node.textContent.startsWith(title),
    );
  const paths: string[] = [];
  return {
    host,
    paths,
    onNavigate: (path: string) => paths.push(path),
    render: (view: ReactNode) => act(async () => root.render(view)),
    button,
    click: async (title: string) => {
      const node = button(title);
      expect(node).toBeDefined();
      const propsKey = Object.keys(node!).find((key) =>
        key.startsWith('__reactProps$'),
      )!;
      const { onClick } = (
        node as unknown as Record<string, { onClick: (event: Event) => void }>
      )[propsKey]!;
      await act(async () => onClick(new Event('click')));
    },
    unmount: () => {
      act(() => root.unmount());
      dom.restore();
    },
  };
}

test('Overview opens capacity directly without the operations switcher', async () => {
  const screen = mount();
  try {
    await screen.render(
      <Screen path="/overview" onNavigate={screen.onNavigate} />,
    );
    expect(screen.host.textContent).toContain('Approaching capacity');
    expect(screen.button('Crew capacity')).toBeUndefined();
    expect(screen.button('Operations')).toBeUndefined();
    expect(screen.button('Target Settings')).toBeUndefined();
    await screen.render(
      <Screen
        path="/overview"
        principal={{ id: 'resident', displayName: 'Resident', role: 'member' }}
        onNavigate={screen.onNavigate}
      />,
    );
    expect(screen.host.textContent).not.toContain('Approaching capacity');
    expect(screen.host.textContent).toContain('Apps');
  } finally {
    screen.unmount();
  }
});

test('App workspace links the target and prerequisite to the same settings surface only for owners', async () => {
  const screen = mount();
  const app = (settingsOwner: boolean) => (
    <WorkspaceScreen
      appName={workspace.app}
      isAdmin={false}
      settingsOwner={settingsOwner}
      onNavigate={screen.onNavigate}
    />
  );
  try {
    await screen.render(app(true));
    await screen.click('staticon east');
    await screen.click('1 prerequisite unmet');
    await screen.click('Open the Target');
    expect(screen.paths).toEqual([
      '/settings/targets/east%2Fstatic',
      '/settings/targets/east%2Fstatic',
    ]);

    await screen.render(app(false));
    expect(screen.button('staticon east')).toBeUndefined();
    expect(screen.button('Open the Target')).toBeUndefined();
    expect(
      screen.button('1 prerequisite unmet')?.getAttribute('aria-expanded'),
    ).toBe('true');
    expect(screen.host.textContent).toContain('Static hosting needs setup');
  } finally {
    screen.unmount();
  }
});

test('embedded Targets opens checks on deep link, updates mounted selection, and reports a stale ID', async () => {
  const screen = mount();
  const targets = (targetId?: string) => (
    <TargetsScreen
      embedded
      onNavigate={screen.onNavigate}
      targetId={targetId}
    />
  );
  const selected = () =>
    find(screen.host, (node) => node.getAttribute('aria-current') === 'true');
  try {
    await screen.render(targets(run.id));
    expect(selected()?.textContent).toContain('easthealthycloudrun');
    expect(selected()?.textContent).toContain('OIDC_FEDERATION');
    expect(
      screen.button('eastunhealthystatic')?.getAttribute('aria-expanded'),
    ).toBe('false');
    for (const text of [
      'Google Cloud',
      'Vercel',
      'Cloudflare',
      'Kubernetes',
      'Target suggestion order',
    ]) {
      expect(screen.host.textContent).toContain(text);
    }
    expect(find(screen.host, (node) => node.tagName === 'H1')).toBeUndefined();

    await screen.render(targets(site.id));
    expect(selected()?.textContent).toContain('eastunhealthystatic');
    expect(selected()?.textContent).toContain('Static hosting needs setup');
    expect(
      screen.button('easthealthycloudrun')?.getAttribute('aria-expanded'),
    ).toBe('false');

    await screen.render(targets(waiting.id));
    expect(selected()?.textContent).toContain('disconnected');
    expect(selected()?.textContent).toContain('Static hosting needs setup');
    expect(screen.host.textContent).not.toContain('Target not found');

    await screen.render(targets('missing'));
    expect(selected()).toBeUndefined();
    expect(screen.host.textContent).toContain('Target not found');
    await screen.click('All Targets');
    expect(screen.paths).toEqual(['/settings/targets']);
  } finally {
    screen.unmount();
  }
});
