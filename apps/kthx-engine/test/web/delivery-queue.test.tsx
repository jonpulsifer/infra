import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  BuildListItem,
  DeployLedgerItem,
} from '../../src/commands/views.ts';
import {
  DeliveryQueue,
  type DeliveryRow,
} from '../../src/web/views/operations/delivery-queue.tsx';
import { DeploysScreen } from '../../src/web/views/operations/deploys.tsx';
import { BuildsScreen } from '../../src/web/views/supply-chain/builds.tsx';
import { type DomShim, type FakeNode, installDomShim } from '../harness/dom.ts';

const BUILD: BuildListItem = {
  id: 10,
  appId: 'app-morrow',
  app: 'morrow',
  componentId: 'component-web',
  component: 'web',
  commit: '5bc1000000000000000000000000000000000000',
  targetShape: 'image',
  artifactType: 'image',
  artifactDigest: null,
  status: 'FAILED',
  runner: 'Cloud Build',
  when: 'now',
  at: '2026-08-03T12:31:00.000Z',
  deployId: null,
  dispatchWaitingOn: null,
};
const DEPLOY: DeployLedgerItem = {
  id: 30,
  appId: BUILD.appId,
  app: BUILD.app,
  buildId: BUILD.id,
  componentId: BUILD.componentId,
  component: BUILD.component,
  targetId: 'target-folly',
  target: 'Folly',
  phase: 'FAILED',
  commit: BUILD.commit,
  configVersion: null,
  when: 'now',
  at: BUILD.at,
  current: false,
  rollbackable: false,
};

interface Page {
  readonly builds?: readonly BuildListItem[];
  readonly deploys?: readonly DeployLedgerItem[];
  readonly nextBefore: number | null;
}

let recent: Page;
let older: Page | null;
let reads: { name: string; before?: number }[];
let dom: DomShim;
let unmount: (() => void) | undefined;

beforeEach(() => {
  reads = [];
  recent = { nextBefore: null };
  older = null;
  dom = installDomShim({
    fetch: async (url: string, init?: { body?: string }) => {
      const name = url.split('/').at(-1)!;
      const { before } = JSON.parse(init?.body ?? '{}');
      reads.push({ name, before });
      const page = before === undefined ? recent : older;
      return {
        json: async () =>
          page === null
            ? {
                ok: false,
                failure: {
                  code: 'INTERNAL',
                  message: 'History temporarily unavailable',
                },
              }
            : { ok: true, value: page },
      };
    },
  });
});

afterEach(() => {
  unmount?.();
  unmount = undefined;
  dom.restore();
});

function nodes(node: FakeNode): FakeNode[] {
  return [node, ...node.childNodes.flatMap(nodes)];
}

function reactProps(node: FakeNode): {
  onClick?(): void;
  onKeyDown?(event: unknown): void;
  onChange?(event: unknown): void;
} {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))!;
  return (node as unknown as Record<string, ReturnType<typeof reactProps>>)[
    key
  ]!;
}

async function mount(view: ReactNode) {
  const container = dom.document.createElement('div');
  const root = createRoot(container as unknown as Element);
  unmount = () => act(() => root.unmount());
  await act(async () => root.render(view));
  return {
    text: () => container.textContent,
    sections: () =>
      nodes(container)
        .filter(
          (node) =>
            node.tagName === 'SECTION' && node.getAttribute('aria-labelledby'),
        )
        .map((node) => ({
          title: node.childNodes[0]?.textContent,
          links: nodes(node)
            .filter((child) => child.tagName === 'A')
            .map((link) => [link.textContent, link.getAttribute('href')]),
        })),
    async move(key: string) {
      const button = nodes(container).find(
        (node) =>
          node.tagName === 'BUTTON' &&
          node.getAttribute('aria-keyshortcuts') &&
          node.getAttribute('aria-pressed') === 'true',
      );
      if (!button) throw new Error('No selected attempt');
      await act(async () =>
        reactProps(button).onKeyDown?.({
          key,
          currentTarget: button,
          preventDefault() {},
        }),
      );
    },
    async press(label: string) {
      const button = nodes(container).find(
        (node) =>
          node.tagName === 'BUTTON' &&
          (node.textContent === label ||
            node.getAttribute('aria-label') === label),
      );
      if (!button) throw new Error(`No button labeled ${label}`);
      await act(async () => reactProps(button).onClick?.());
    },
    async filter(value: string) {
      const field = nodes(container).find(
        (node) =>
          node.tagName === 'INPUT' &&
          node.getAttribute('aria-label')?.startsWith('Filter '),
      );
      if (!field) throw new Error('No search field');
      await act(async () =>
        reactProps(field).onChange?.({ currentTarget: { value } }),
      );
    },
  };
}

describe('delivery queues', () => {
  test('split inspection follows the selected ID and falls back to the first filtered row', async () => {
    const rows: DeliveryRow[] = ['api', 'web'].map((name, id) => ({
      id: id + 1,
      name,
      status: 'live',
      context: 'Folly',
      summary: 'release',
      note: null,
      tone: 'success',
      when: 'now',
      at: DEPLOY.at,
      action: 'Open',
      path: `/deploys/${id + 1}`,
      search: '',
    }));
    const screen = await mount(
      <DeliveryQueue
        title="Deploys"
        description="Current"
        noun="deploys"
        groups={[{ label: 'Live', rows }]}
        history={rows}
        historyControl={{
          loading: false,
          hasMore: false,
          loadMore: () => {},
          error: null,
        }}
        inspect={(id) => <p>Inspecting {id}</p>}
      />,
    );
    expect(screen.text()).not.toContain('Inspecting');
    await screen.press('Split view');
    expect(screen.text()).toContain('Inspecting 1');
    await screen.move('j');
    expect(screen.text()).toContain('Inspecting 2');
    await screen.move('k');
    expect(screen.text()).toContain('Inspecting 1');
    await screen.filter('web');
    expect(screen.text()).toContain('Inspecting 2');
    await screen.filter('missing');
    expect(screen.text()).not.toContain('Inspecting');
    await screen.press('List view');
    await screen.filter('');
    expect(screen.sections()[0]?.links).toHaveLength(2);
  });
  test('a healthy build queue traces real output, selection and filtering without additional reads', async () => {
    const built = {
      ...BUILD,
      status: 'SUCCEEDED',
      artifactDigest: 'sha256:ff1133',
      deployId: 41,
      evidence: {
        sourceDigest: 'sha256:123abc',
        signed: true,
        provenanceLevel: 3,
        supplied: false,
      },
    } as const;
    recent = {
      nextBefore: null,
      builds: [
        built,
        {
          ...built,
          id: 9,
          app: 'other',
          componentId: 'other-web',
          deployId: 40,
          artifactDigest: 'sha256:ab1234',
          evidence: {
            sourceDigest: 'sha256:987def',
            supplied: true,
            provenanceLevel: null,
            signed: false,
          },
          runner: null,
        },
      ],
    };
    const screen = await mount(<BuildsScreen onNavigate={() => undefined} />);
    expect(screen.text()).toContain('Signed · SLSA L3');
    expect(screen.text()).toContain('sha256:ff1133');
    await screen.press('Trace build #9');
    expect(screen.text()).toContain('Uploaded output');
    expect(screen.text()).toContain('Unsigned');
    expect(screen.text()).not.toContain('SLSA L3');
    expect(screen.text()).toContain('sha256:ab1234');
    await screen.filter('123abc');
    expect(screen.text()).toContain('Signed · SLSA L3');
    expect(screen.text()).not.toContain('Uploaded output');
    expect(reads.map((r) => r.name)).toEqual(['listBuilds']);
  });
  test('Builds surfaces blockers, active work and undeployed output with direct links', async () => {
    recent = {
      nextBefore: null,
      builds: [
        {
          ...BUILD,
          id: 15,
          status: 'PENDING',
          targetShape: 'static',
          dispatchWaitingOn: 'No builder can fetch this source',
        },
        {
          ...BUILD,
          id: 14,
          status: 'SUCCEEDED',
          artifactDigest: 'sha256:abc',
          commitMessage: 'Renders a simpler header',
        },
        {
          ...BUILD,
          id: 13,
          status: 'RUNNING',
          componentId: 'worker',
          component: 'worker',
        },
        { ...BUILD, id: 12, componentId: 'api', component: 'api' },
        {
          ...BUILD,
          id: 11,
          status: 'SUCCEEDED',
          artifactDigest: 'sha256:def',
          deployId: 30,
        },
        BUILD,
      ],
    };
    const screen = await mount(<BuildsScreen onNavigate={() => undefined} />);

    expect(screen.sections()).toEqual([
      {
        title: 'Needs attention',
        links: [
          ['Inspect blocker', '#/builds/15'],
          ['Inspect failure', '#/builds/12'],
        ],
      },
      { title: 'In progress', links: [['Watch build', '#/builds/13']] },
      {
        title: 'Artifacts not yet deployed',
        links: [['Review artifact', '#/builds/14']],
      },
    ]);
    expect(screen.text()).toContain('No builder can fetch this source');
    expect(reads.map((read) => read.name)).toEqual(['listBuilds']);

    await screen.filter('simpler header');
    expect(screen.sections()).toEqual([
      {
        title: 'Artifacts not yet deployed',
        links: [['Review artifact', '#/builds/14']],
      },
    ]);
    await screen.filter('sha256:def');
    expect(screen.sections()).toEqual([
      { title: 'History', links: [['Open build', '#/builds/11']] },
    ]);
    await screen.filter('no matching change');
    expect(screen.text()).toContain('No builds match this filter');
    await screen.press('Clear filter');
    await screen.press('Show history');
    expect(screen.sections()[0]?.links.map(([, href]) => href)).toContain(
      '#/builds/10',
    );
    expect(screen.sections()[0]?.links.map(([, href]) => href)).toContain(
      '#/builds/11',
    );
  });

  test('Deploys separates newer failures, rollouts and healthy current releases per target', async () => {
    recent = {
      nextBefore: 30,
      deploys: [
        {
          ...DEPLOY,
          id: 35,
          phase: 'APPLYING',
          targetId: 'cloud',
          target: 'Cloud',
        },
        {
          ...DEPLOY,
          id: 34,
          phase: 'LIVE',
          targetId: 'cloud',
          target: 'Cloud',
          current: true,
          faulty: true,
        },
        { ...DEPLOY, id: 33, targetId: 'preview', target: 'Preview' },
        { ...DEPLOY, id: 32, phase: 'LIVE', current: true },
        { ...DEPLOY, id: 31, phase: 'LIVE' },
        DEPLOY,
      ],
    };
    const screen = await mount(<DeploysScreen />);
    expect(screen.sections()).toEqual([
      {
        title: 'Needs attention',
        links: [
          ['Inspect failure', '#/deploys/34'],
          ['Inspect failure', '#/deploys/33'],
        ],
      },
      { title: 'Rolling out', links: [['Watch rollout', '#/deploys/35']] },
      { title: 'Current releases', links: [['Open release', '#/deploys/32']] },
    ]);
    expect(screen.text()).not.toContain('Load older deploys');
    expect(reads.map((read) => read.name)).toEqual(['listAllDeploys']);

    await screen.press('Show history');
    expect(screen.sections()[0]?.title).toBe('History');
    expect(screen.sections()[0]?.links.map(([, href]) => href)).toContain(
      '#/deploys/30',
    );
    await screen.press('Load older deploys');
    expect(screen.text()).toContain('History temporarily unavailable');
    older = {
      deploys: [{ ...DEPLOY, id: 29, target: 'Old target' }],
      nextBefore: null,
    };
    await screen.press('Load older deploys');
    expect(reads.map((read) => read.before)).toEqual([undefined, 30, 30]);
    expect(screen.sections()[0]?.links.map(([, href]) => href)).toContain(
      '#/deploys/29',
    );
    expect(screen.text()).not.toContain('Load older deploys');

    await screen.press('Back to queue');
    expect(screen.text()).not.toContain('Old target');
  });
});
