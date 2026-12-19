import { describe, expect, test } from 'bun:test';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  AppListItem,
  BuildListItem,
  DeployLedgerItem,
} from '../../src/commands/views.ts';
import { WORDMARK } from '../../src/web/brand.ts';
import type {
  AppDeletion,
  AppDeletionControls,
} from '../../src/web/components/delete-app.tsx';
import { ObjectExplorer } from '../../src/web/components/object-explorer.tsx';
import { AppShell } from '../../src/web/components/shell.tsx';
import { AppList } from '../../src/web/views/apps/list.tsx';
import { Overview } from '../../src/web/views/operations/overview.tsx';
import { SettingsScreen } from '../../src/web/views/settings/layout.tsx';
import { ArtifactLedger } from '../../src/web/views/supply-chain/artifacts.tsx';
import {
  SourceLedger,
  type SourceListItem,
} from '../../src/web/views/supply-chain/sources.tsx';

describe('the object-first shell', () => {
  test('keeps delivery and Settings in the primary rail', () => {
    const markup = renderToStaticMarkup(
      <AppShell
        path="/builds"
        principal={{ id: 'operator', displayName: 'Ada Operator' }}
        onNavigate={() => undefined}
        onSignOut={() => undefined}
        themeControl={<span>theme</span>}
      >
        <p>delivery</p>
      </AppShell>,
    );

    for (const label of ['Overview', 'Platform', 'Builds', 'Settings']) {
      expect(markup).toContain(label);
    }
    expect(markup).toContain(`${WORDMARK} /`);
    expect(markup).toContain('aria-current="page"');
  });

  test('renders a stable list beside the selected object inspector', () => {
    const markup = renderToStaticMarkup(
      <ObjectExplorer
        items={[
          {
            id: 'one',
            title: 'Morrow',
            detail: 'service · Folly',
            status: 'live',
            tone: 'success',
          },
          {
            id: 'two',
            title: 'Beacon',
            detail: 'website · Cloud',
            status: 'building',
            tone: 'accent',
            active: true,
          },
        ]}
        filterPlaceholder="Filter objects…"
        empty={<p>empty</p>}
        renderInspector={(item) => <h2>Inspecting {item.title}</h2>}
      />,
    );

    expect(markup).toContain('aria-label="Objects"');
    expect(markup).toContain('Filter objects');
    expect(markup).toContain('aria-pressed="true"');
    expect(markup).toContain('Inspecting Morrow');
    expect(markup).toContain('Morrow inspector');
  });

  test('groups settings around personal, chat and platform pages', () => {
    const markup = renderToStaticMarkup(
      <SettingsScreen path="/repos" onNavigate={() => undefined} />,
    );
    for (const label of [
      'Personal',
      'Chat administration',
      'Platform administration',
      'Repositories',
      'Connections &amp; channels',
      'Build infrastructure',
      'Deployment targets',
      'Agent tokens',
    ]) {
      expect(markup).toContain(label);
    }
    expect(markup).toContain('Git sources connected to this installation.');
    expect(markup).toContain('aria-label="Settings section"');
    for (const removed of [
      'Notifications',
      'Danger zone',
      'Owner passkeys',
      'Operator passkeys',
    ])
      expect(markup).not.toContain(removed);
  });
});

describe('the global operations views', () => {
  const build: BuildListItem = {
    id: 1837,
    appId: 'app-morrow',
    app: 'morrow',
    componentId: 'component-web',
    component: 'web',
    commit: '5bc1000000000000000000000000000000000000',
    targetShape: 'image',
    artifactType: 'image',
    artifactDigest: 'sha256:abc',
    status: 'SUCCEEDED',
    runner: 'Cloud Build',
    when: '13m ago',
    at: '2026-08-03T12:31:00.000Z',
    deployId: 993,
    dispatchWaitingOn: null,
  };
  const deploy: DeployLedgerItem = {
    id: 993,
    appId: 'app-morrow',
    app: 'morrow',
    buildId: build.id,
    componentId: build.componentId,
    component: build.component,
    targetId: 'target-folly',
    target: 'Folly',
    phase: 'APPLYING',
    commit: build.commit,
    configVersion: '9e2bc1',
    when: 'active',
    at: '2026-08-03T12:44:00.000Z',
    current: true,
    rollbackable: false,
  };

  test('a Source reads as staged bytes, not as the Build that used them', () => {
    const markup = renderToStaticMarkup(
      <SourceLedger
        limit={50}
        sources={[
          {
            digest: `sha256:${'a'.repeat(64)}`,
            origin: 'upload',
            repository: null,
            commit: null,
            commitMessage: null,
            commitAuthor: null,
            commitAuthoredAt: null,
            location: `upload://${'a'.repeat(64)}`,
            fetchable: false,
            retention: 'durable',
            appId: 'app-morrow',
            app: 'morrow',
            component: 'web',
            builds: 2,
            latestBuildId: 1837,
            supplied: true,
            at: '2026-08-03T12:31:00.000Z',
          },
        ]}
        onNavigate={() => undefined}
      />,
    );
    expect(markup).toContain('Recent sources');
    expect(markup).toContain('durable');
    expect(markup).toContain('Unfetchable');
    expect(markup).toContain('supplied artifact');
    expect(markup).not.toContain('Source cannot be fetched');
  });

  test('an Artifact reads as what is placed, including when nothing is', () => {
    const markup = renderToStaticMarkup(
      <ArtifactLedger
        limit={50}
        artifacts={[
          {
            digest: `sha256:${'b'.repeat(64)}`,
            type: 'image',
            refs: ['ghcr.io/an-owner/morrow'],
            appId: 'app-morrow',
            app: 'morrow',
            component: 'web',
            buildId: 1837,
            sourceDigest: `sha256:${'a'.repeat(64)}`,
            commit: '5bc1000000000000000000000000000000000000',
            provenanceLevel: 3,
            signed: true,
            supplied: false,
            deploys: 0,
            at: '2026-08-03T12:31:00.000Z',
          },
        ]}
        onNavigate={() => undefined}
      />,
    );
    expect(markup).toContain('Recent artifacts');
    expect(markup).toContain('never placed');
    expect(markup).toContain('SLSA L3');
    expect(markup).toContain('ghcr.io/an-owner/morrow');
  });

  test('the landing screen scopes a page count instead of presenting it as a total', () => {
    const markup = renderToStaticMarkup(
      <Overview
        apps={[]}
        builds={[build]}
        deploys={[deploy]}
        targets={[]}
        buildsHasMore
        deploysHasMore
        onNavigate={() => undefined}
      />,
    );
    expect(markup).not.toContain('Object explorer');
    expect(markup).toContain('aria-label="Serving"');
    expect(markup).toContain('aria-label="Standing state"');
    expect(markup).toContain('aria-label="Activity"');
    expect(markup).toContain('1+');
    expect(markup).toContain('not a fleet total');
  });

  test('a landing screen with a whole ledger loaded claims the whole ledger', () => {
    const markup = renderToStaticMarkup(
      <Overview
        apps={[]}
        builds={[build]}
        deploys={[deploy]}
        targets={[]}
        onNavigate={() => undefined}
      />,
    );
    expect(markup).not.toContain('1+');
    expect(markup).not.toContain('not a fleet total');
  });
});

function* elements(node: ReactNode): Generator<ReactElement> {
  if (Array.isArray(node)) {
    for (const child of node) yield* elements(child as ReactNode);
    return;
  }
  if (!isValidElement(node)) return;
  yield node;
  yield* elements((node.props as { children?: ReactNode }).children);
}

function rowSearchOf<T>(tree: ReactNode): (row: T) => string {
  for (const element of elements(tree)) {
    const { rowSearch } = element.props as { rowSearch?: (row: T) => string };
    if (rowSearch) return rowSearch;
  }
  throw new Error('the ledger rendered no explorer');
}

describe('a ledger filter matches the headline it shows', () => {
  const HEADLINE = 'feat(web): stop the header wrapping';
  const commit = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

  test('Sources hand the headline to their explorer', () => {
    const source: SourceListItem = {
      appId: 'app-morrow',
      digest: `sha256:${'a'.repeat(64)}`,
      origin: 'repo',
      repository: 'jonpulsifer/morrow',
      commit,
      commitMessage: HEADLINE,
      commitAuthor: 'octocat',
      commitAuthoredAt: '2026-07-27T09:30:00.000Z',
      location: `gs://bucket/ephemeral/${'a'.repeat(64)}.tgz`,
      fetchable: true,
      retention: 'ephemeral',
      app: 'morrow',
      component: 'web',
      builds: 1,
      latestBuildId: 1837,
      supplied: false,
      at: '2026-08-03T12:31:00.000Z',
    };
    const noop = () => undefined;
    expect(
      rowSearchOf<SourceListItem>(
        SourceLedger({ sources: [source], limit: 50, onNavigate: noop }),
      )(source),
    ).toContain(HEADLINE);
  });

  test('the App list keeps the row whose headline is typed', () => {
    const app: AppListItem = {
      id: '00000000-0000-4000-8000-0000000000a1',
      name: 'morrow',
      phase: 'LIVE',
      target: 'Folly',
      vessel: 'driftwood',
      url: 'morrow.apps.example',
      urlLive: true,
      kind: 'service',
      source: 'jonpulsifer/morrow',
      artifact: 'image · a1b2c3d4e5f6',
      commit,
      commitMessage: HEADLINE,
    };
    const deletion: AppDeletionControls = {
      state: { kind: 'idle' } as AppDeletion,
      review: () => undefined,
      confirm: () => undefined,
      dismiss: () => undefined,
    };
    const markup = renderToStaticMarkup(
      <AppList
        view={{
          rows: [{ kind: 'app', key: app.id, app }],
          sites: { state: 'off' },
          next: null,
        }}
        filter="header wrapping"
        deletion={deletion}
        onNavigate={() => undefined}
      />,
    );
    expect(markup).not.toContain('No loaded App matches');
    expect(markup).toContain('aria-label="morrow, app, ');
  });
});
