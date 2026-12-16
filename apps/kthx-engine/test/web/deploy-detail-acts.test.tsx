import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { DeployView } from '../../src/commands/views.ts';
import {
  BuildScreen,
  DeployScreen,
} from '../../src/web/views/apps/deploy-detail.tsx';
import { DEPLOY_SCENARIOS } from '../fixtures/scenarios.ts';
import {
  type DomShim,
  ELEMENT_NODE,
  type FakeNode,
  installDomShim,
} from '../harness/dom.ts';

const SECOND: DeployView = {
  ...DEPLOY_SCENARIOS.live,
  id: 92,
  buildId: 91,
  componentId: '00000000-0000-4000-8000-0000000000b2',
  component: 'offsite',
  targetId: '00000000-0000-4000-8000-0000000000c2',
  target: 'offsite/kubernetes',
};

let answers: Record<string, unknown> = {};
let calls: { name: string; input: unknown }[] = [];
let dom: DomShim;

beforeAll(() => {
  dom = installDomShim({
    WebSocket: class {
      onmessage: unknown = null;
      onclose: unknown = null;
      onerror: unknown = null;
      close(): void {}
    },
    fetch: async (url: string, init?: { body?: string }) => {
      const name = url.split('/').at(-1) ?? '';
      calls.push({ name, input: JSON.parse(init?.body ?? '{}') });
      if (!(name in answers)) throw new Error(`nothing answers ${name}`);
      return { json: async () => ({ ok: true, value: answers[name] }) };
    },
  });
});

afterAll(() => dom.restore());

beforeEach(() => {
  calls = [];
  answers = { deployApp: { deployId: 93, buildId: 91, phase: 'PENDING' } };
});

function findButton(root: FakeNode, label: string): FakeNode | null {
  if (root.nodeType === ELEMENT_NODE && root.tagName === 'BUTTON') {
    return root.textContent.includes(label) ? root : null;
  }
  for (const child of root.childNodes) {
    const found = findButton(child, label);
    if (found) return found;
  }
  return null;
}

async function press(container: FakeNode, label: string): Promise<void> {
  const button = findButton(container, label);
  if (!button) throw new Error(`no button reads ${label}`);
  const key = Object.keys(button).find((k) => k.startsWith('__reactProps$'));
  const props = (button as unknown as Record<string, { onClick?: () => void }>)[
    key ?? ''
  ];
  if (!props?.onClick) throw new Error(`${label} has no click handler`);
  await act(async () => {
    props.onClick?.();
  });
}

async function mount(screen: ReactNode): Promise<{
  container: FakeNode;
  unmount: () => void;
}> {
  const container = dom.document.createElement('div');
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(screen);
  });
  return { container, unmount: () => act(() => root.unmount()) };
}

const deployRequests = () =>
  calls.filter((call) => call.name === 'deployApp').map((call) => call.input);

describe('a detail page deploys the Component it shows', () => {
  test('Deploy this build names the Build, its Component and Target', async () => {
    answers.getBuildDetail = {
      attempt: { ...SECOND, id: null },
      deployId: null,
    };
    const screen = await mount(
      <BuildScreen buildId="91" onNavigate={() => undefined} />,
    );

    await press(screen.container, 'Deploy this build');

    expect(deployRequests()).toEqual([
      {
        name: SECOND.appId,
        component: SECOND.componentId,
        target: SECOND.targetId,
        buildId: SECOND.buildId,
      },
    ]);
    screen.unmount();
  });

  test('a Build of an unplaced Component names no Target', async () => {
    answers.getBuildDetail = {
      attempt: { ...SECOND, id: null, targetId: '' },
      deployId: null,
    };
    const screen = await mount(
      <BuildScreen buildId="91" onNavigate={() => undefined} />,
    );

    await press(screen.container, 'Redeploy');

    expect(deployRequests()).toEqual([
      { name: SECOND.appId, component: SECOND.componentId },
    ]);
    screen.unmount();
  });

  test('Redeploy names the Deploy’s Component and Target', async () => {
    answers.getDeployDetail = { deploy: SECOND };
    const screen = await mount(
      <DeployScreen deployId="92" onNavigate={() => undefined} />,
    );

    await press(screen.container, 'Redeploy');

    expect(deployRequests()).toEqual([
      {
        name: SECOND.appId,
        component: SECOND.componentId,
        target: SECOND.targetId,
      },
    ]);
    screen.unmount();
  });
});

const released = {
  id: 90,
  buildId: 89,
  phase: 'LIVE',
  at: SECOND.at,
  commit: 'abcde98',
  message: 'Release still online',
  url: SECOND.url,
  configVersion: SECOND.configVersion,
  artifactDigest: SECOND.artifactDigest,
  observedDigest: SECOND.artifactDigest,
  faulty: false,
  drifted: false,
  orphaned: false,
  rollbackable: true,
} as const;
const failed = {
  ...released,
  id: 92,
  buildId: 91,
  phase: 'FAILED',
  message: 'Unsuccessful attempt',
  rollbackable: false,
} as const;
const withFailure: DeployView = {
  ...SECOND,
  phase: 'FAILED',
  phaseWord: 'Deploy failed',
  headline: 'Readiness failed',
  previousReleaseServing: true,
  urlLive: false,
  revisions: [failed, released],
  resources: [],
};

test('a failed rollout leaves the hosted build successful and its output searchable', async () => {
  answers.getBuildDetail = {
    attempt: {
      ...withFailure,
      id: null,
      build: {
        ...DEPLOY_SCENARIOS.live.build,
        runner: 'hosted',
        duration: '122s',
      },
    },
    deployId: 92,
  };
  const { container, unmount } = await mount(
    <BuildScreen buildId="91" onNavigate={() => undefined} isAdmin={false} />,
  );
  try {
    expect(container.textContent).toContain('GitHub Actions (Hosted)');
    expect(container.textContent).toContain('Succeeded');
    expect(container.textContent).toContain('2m 2s');
    expect(container.textContent).toContain('Deploy #92');
    expect(container.textContent).not.toContain('Deploy this build');
    await press(container, 'Logs');
    expect(container.textContent).toContain('compiled successfully');
    expect(container.textContent).toContain('last 10 of 812 lines');
    function search(node: FakeNode): FakeNode | undefined {
      if (
        node.tagName === 'INPUT' &&
        node.getAttribute('aria-label') === 'Filter log lines'
      )
        return node;
      for (const child of node.childNodes) {
        const found = search(child);
        if (found) return found;
      }
    }
    const input = search(container)!;
    const key = Object.keys(input).find((k) => k.startsWith('__reactProps$'))!;
    const props = (
      input as unknown as Record<
        string,
        { onChange: (event: { target: { value: string } }) => void }
      >
    )[key]!;
    act(() => props.onChange({ target: { value: 'COMPILED' } }));
    expect(container.textContent).toContain('compiled successfully');
    expect(container.textContent).not.toContain('exporting to image');
  } finally {
    unmount();
  }
});

test('the release page separates attempts and releases without implying probe health', async () => {
  answers.getDeployDetail = { deploy: withFailure };
  const { container, unmount } = await mount(
    <DeployScreen
      deployId="92"
      release
      isAdmin={false}
      onNavigate={() => undefined}
    />,
  );
  try {
    expect(container.textContent).toContain('Deploy #90');
    expect(container.textContent).toContain('Release still online');
    expect(container.textContent).not.toContain('Unsuccessful attempt');
    expect(container.textContent).toContain('Observed image');
    expect(container.textContent).not.toContain('Healthy');
    await press(container, 'All attempts');
    expect(container.textContent).toContain('Unsuccessful attempt');
    expect(container.textContent).not.toContain('Redeploy');
    await press(container, 'Releases');
    expect(container.textContent).not.toContain('Unsuccessful attempt');
  } finally {
    unmount();
  }
});

test('resource inspection distinguishes an empty report from a healthy service', async () => {
  answers.getDeployDetail = { deploy: withFailure };
  const { container, unmount } = await mount(
    <DeployScreen deployId="92" onNavigate={() => undefined} />,
  );
  try {
    expect(container.textContent).toContain('Kubernetes on offsite');
    expect(container.textContent).toContain(
      'Deploy #90 is the last release to reach live',
    );
    await press(container, 'Resources');
    expect(container.textContent).toContain('has not reported any resources');
    await press(container, 'Events');
    expect(container.textContent).toContain('controller accepted the deploy');
  } finally {
    unmount();
  }
});

test('a settled rollout distinguishes missing evidence from checks still waiting', async () => {
  answers.getDeployDetail = {
    deploy: {
      ...withFailure,
      resources: [
        { name: 'web', status: 'done' },
        { name: 'worker', status: 'unconfirmed' },
      ],
    },
  };
  const { container, unmount } = await mount(
    <DeployScreen deployId="92" onNavigate={() => undefined} />,
  );
  try {
    await press(container, 'Resources');
    expect(container.textContent).toContain('1 passed');
    expect(container.textContent).toContain('1 unconfirmed');
    expect(container.textContent).toContain('No final status');
    expect(container.textContent).not.toContain('waiting');
  } finally {
    unmount();
  }
});
