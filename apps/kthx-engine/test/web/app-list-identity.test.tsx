import { describe, expect, test } from 'bun:test';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { deleteApp } from '../../src/commands/apps/delete.ts';
import { listApps } from '../../src/commands/apps/list.ts';
import { getAppWorkspace } from '../../src/commands/apps/workspace.ts';
import { createComponent } from '../../src/commands/components/create.ts';
import { createApp } from '../../src/commands/create-app.ts';
import type {
  AdapterRegistry,
  Clock,
  CommandContext,
} from '../../src/commands/types.ts';
import type {
  AppListItem,
  AppRowsView,
  DeployPhase,
  SiteListItem,
} from '../../src/commands/views.ts';
import {
  builds,
  componentTargetDesired,
  deploys,
  targets,
} from '../../src/db/schema.ts';
import {
  type AppDeletion,
  type AppDeletionControls,
  DeleteAppButton,
} from '../../src/web/components/delete-app.tsx';
import {
  AppList,
  AppRow,
  appHref,
  SiteRow,
} from '../../src/web/views/apps/list.tsx';
import { withIsolatedDatabase } from '../harness/db.ts';
import {
  fixtureManifest,
  insertVessel,
  targetValues,
} from '../harness/installation.ts';
import { aDesiredDocument } from '../harness/release.ts';

const manifest = await fixtureManifest();
const database = withIsolatedDatabase();

const FROZEN = new Date('2026-08-01T00:00:00.000Z');
const clock: Clock = { now: () => FROZEN };

const noAdapters: AdapterRegistry = {
  deploy: () => null,
  build: () => null,
  store: () => {
    throw new Error('no store adapter is configured for this test');
  },
  repository: () => null,
  supplyChain: () => {
    throw new Error('the App list reached the supply chain');
  },
};

function context(): CommandContext {
  return {
    principal: { id: crypto.randomUUID(), displayName: 'Operator' },
    clock,
    db: database().db,
    adapters: noAdapters,
    manifest,
  };
}

async function seedTwins(ctx: CommandContext, name: string) {
  const made: { id: string; kind: 'service' | 'website' }[] = [];
  for (const kind of ['service', 'website'] as const) {
    const app = await createApp(
      {
        name,
        sourceKind: 'repo',
        repoUrl: 'https://vcs.example/acme/twins.git',
        subpath: kind,
      },
      ctx,
    );
    if (!app.ok) throw new Error(app.failure.message);

    const component = await createComponent(
      kind === 'website'
        ? {
            appId: app.value.appId,
            name: 'site',
            kind: 'website',
            reach: 'public',
            auth: 'none',
          }
        : {
            appId: app.value.appId,
            name: 'web',
            kind: 'service',
            expose: true,
            reach: 'private',
            auth: 'proxy',
          },
      ctx,
    );
    if (!component.ok) throw new Error(component.failure.message);

    made.push({ id: app.value.appId, kind });
  }
  return made;
}

async function seedSplitApp(ctx: CommandContext) {
  const name = `split-${crypto.randomUUID().slice(0, 8)}`;
  const app = await createApp(
    { name, sourceKind: 'repo', repoUrl: 'https://vcs.example/acme/split.git' },
    ctx,
  );
  if (!app.ok) throw new Error(app.failure.message);

  const released: { name: string; phase: DeployPhase; commit: string }[] = [];
  let redDeployId = 0;

  for (const [componentName, phase] of [
    ['web', 'LIVE'],
    ['worker', 'FAILED'],
  ] as const) {
    const component = await createComponent(
      {
        appId: app.value.appId,
        name: componentName,
        kind: 'service',
        expose: componentName === 'web',
        reach: componentName === 'web' ? 'private' : 'none',
        auth: componentName === 'web' ? 'proxy' : 'none',
      },
      ctx,
    );
    if (!component.ok) throw new Error(component.failure.message);

    const vessel = await insertVessel(ctx.db, 'kubernetes', {
      name: `cluster-${crypto.randomUUID()}`,
    });
    const [target] = await ctx.db
      .insert(targets)
      .values(targetValues({ adapter: 'kubernetes', vesselId: vessel.id }))
      .returning();
    await ctx.db.insert(componentTargetDesired).values({
      componentId: component.value.componentId,
      targetId: target!.id,
    });

    const commit = crypto.randomUUID().slice(0, 7);
    const [build] = await ctx.db
      .insert(builds)
      .values({
        componentId: component.value.componentId,
        commit,
        targetShape: 'image',
        artifactType: 'image',
        artifactDigest: `sha256:${'c'.repeat(64)}`,
        status: 'SUCCEEDED',
        runner: 'hosted runner',
      })
      .returning();

    const [deploy] = await ctx.db
      .insert(deploys)
      .values({
        componentId: component.value.componentId,
        desired: aDesiredDocument(),
        targetId: target!.id,
        buildId: build!.id,
        phase,
      })
      .returning();

    if (phase === 'FAILED') redDeployId = deploy!.id;
    released.push({ name: componentName, phase, commit });
  }

  return { appId: app.value.appId, name, released, redDeployId };
}

describe('an App is as healthy as its worst Component', () => {
  test('a green service in front of a red worker does not read as live', async () => {
    const ctx = context();
    const seeded = await seedSplitApp(ctx);

    const listed = await listApps({}, ctx);
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;

    const row = listed.value.apps.find((app) => app.id === seeded.appId);
    expect(row).toBeDefined();
    if (!row) return;

    expect(row.phase).toBe('FAILED');
    expect(row.componentCount).toBe(2);
    expect(row.failing).toBe(1);
  });

  test('and every other fact on the row belongs to that same Component', async () => {
    const ctx = context();
    const seeded = await seedSplitApp(ctx);
    const red = seeded.released.find((entry) => entry.phase === 'FAILED');

    const listed = await listApps({}, ctx);
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;

    const row = listed.value.apps.find((app) => app.id === seeded.appId);
    expect(row?.commit).toBe(red?.commit ?? '');
    expect(row?.deployId).toBe(seeded.redDeployId);
    expect(row?.at).toBeDefined();
    expect(row?.when).toBeDefined();
  });
});

describe('two Apps answer to one name', () => {
  test('the list carries an id for each, and the ids differ', async () => {
    const ctx = context();
    const name = `twins-${crypto.randomUUID().slice(0, 8)}`;
    const twins = await seedTwins(ctx, name);

    const listed = await listApps({}, ctx);
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;

    const rows = listed.value.apps.filter((app) => app.name === name);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.id)).size).toBe(2);
    expect(rows.map((row) => row.id).sort()).toEqual(
      twins.map((twin) => twin.id).sort(),
    );
  });

  test('each id opens its own workspace', async () => {
    const ctx = context();
    const name = `twins-${crypto.randomUUID().slice(0, 8)}`;
    await seedTwins(ctx, name);

    const listed = await listApps({}, ctx);
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    const rows = listed.value.apps.filter((app) => app.name === name);
    expect(rows).toHaveLength(2);

    for (const row of rows) {
      const workspace = await getAppWorkspace({ name: row.id }, ctx);
      expect(workspace.ok).toBe(true);
      if (!workspace.ok) continue;
      expect(workspace.value.workspace.appId).toBe(row.id);
      expect(workspace.value.workspace.components[0]?.kind).toBe(row.kind);
    }

    const byName = await getAppWorkspace({ name }, ctx);
    expect(byName.ok).toBe(true);
    if (!byName.ok) return;
    const resolved = byName.value.workspace.appId ?? '';
    expect(rows.map((row) => row.id)).toContain(resolved);
  });

  test('each can be reviewed for deletion independently', async () => {
    const ctx = context();
    const name = `twins-${crypto.randomUUID().slice(0, 8)}`;
    await seedTwins(ctx, name);

    const listed = await listApps({}, ctx);
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    const rows = listed.value.apps.filter((app) => app.name === name);
    expect(rows).toHaveLength(2);

    for (const row of rows) {
      const review = await deleteApp({ name: row.id, confirm: false }, ctx);
      expect(review.ok).toBe(true);
      if (!review.ok) continue;
      expect(review.value.deleted).toBe(false);
      expect(review.value.appId).toBe(row.id);
    }

    const ambiguous = await deleteApp({ name, confirm: false }, ctx);
    expect(ambiguous.ok).toBe(false);
    if (ambiguous.ok) return;
    expect(ambiguous.failure.code).toBe('INVALID_INPUT');
  });

  test('and deleting one by id leaves the other', async () => {
    const ctx = context();
    const name = `twins-${crypto.randomUUID().slice(0, 8)}`;
    await seedTwins(ctx, name);

    const listed = await listApps({}, ctx);
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    const rows = listed.value.apps.filter((app) => app.name === name);
    expect(rows).toHaveLength(2);

    const gone = rows[0]!;
    const kept = rows[1]!;
    const deleted = await deleteApp({ name: gone.id, confirm: true }, ctx);
    expect(deleted.ok).toBe(true);

    const after = await listApps({}, ctx);
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    const remaining = after.value.apps.filter((app) => app.name === name);
    expect(remaining.map((app) => app.id)).toEqual([kept.id]);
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

const TWIN_ROWS: readonly AppListItem[] = [
  {
    id: '00000000-0000-4000-8000-0000000000b1',
    name: 'twins',
    phase: 'PENDING',
    target: 'none',
    vessel: 'driftwood',
    url: '',
    urlLive: false,
    kind: 'service',
    source: 'acme/twins',
    artifact: 'none',
  },
  {
    id: '00000000-0000-4000-8000-0000000000b2',
    name: 'twins',
    phase: 'FAILED',
    target: 'Metal',
    vessel: 'driftwood',
    url: 'twins.apps.example',
    urlLive: false,
    kind: 'website',
    source: 'acme/twins',
    artifact: 'image · a1b2c3d4e5f6',
  },
];

const IDS = TWIN_ROWS.map((row) => row.id);
const failuresFirst = [IDS[1]!, IDS[0]!];

const TWIN_VIEW: AppRowsView = {
  rows: TWIN_ROWS.map((app) => ({ kind: 'app', key: app.id, app })),
  sites: { state: 'off' },
  next: null,
};

const TWIN_SITE: SiteListItem = {
  name: 'twins',
  provisioned: true,
  url: 'https://twins.sites.example',
  release: 2,
  held: false,
  createdAt: '2026-07-30T12:00:00.000Z',
};

const MIXED_VIEW: AppRowsView = {
  rows: [
    ...TWIN_VIEW.rows,
    { kind: 'site', key: 'site:twins', site: TWIN_SITE },
  ],
  sites: { state: 'ok', total: 1 },
  next: null,
};

const idleDeletion: AppDeletionControls = {
  state: { kind: 'idle' } as AppDeletion,
  review: () => undefined,
  confirm: () => undefined,
  dismiss: () => undefined,
};

function rowsOf(onNavigate: (path: string) => void = () => undefined) {
  const tree = AppList({
    view: TWIN_VIEW,
    onNavigate,
    deletion: idleDeletion,
  });
  const rows = [...elements(tree)].filter((element) => element.type === AppRow);
  if (rows.length === 0) throw new Error('the App list rendered no rows');
  return rows;
}

describe('the list renders two same-named rows as two Apps', () => {
  test('there are two rows, keyed by id rather than by name', () => {
    expect(rowsOf().map((row) => row.key)).toEqual(failuresFirst);
  });

  test('each row navigates to its own App', () => {
    const visited: string[] = [];
    for (const row of rowsOf((path) => visited.push(path))) {
      for (const inner of elements(
        AppRow(row.props as Parameters<typeof AppRow>[0]),
      )) {
        const control = inner.props as { onClick?: () => void };
        if (control.onClick) {
          control.onClick();
          break;
        }
      }
    }
    expect(visited).toEqual(failuresFirst.map((id) => `/apps/${id}`));
  });

  test('each overflow menu reviews its own id', () => {
    const reviewed: string[] = [];
    for (const row of rowsOf()) {
      const tree = AppRow({
        ...(row.props as Parameters<typeof AppRow>[0]),
        deletion: { ...idleDeletion, review: (app) => reviewed.push(app.id) },
      });
      for (const element of elements(tree)) {
        const item = element.props as {
          variant?: string;
          onSelect?: () => void;
        };
        if (item.variant === 'destructive') item.onSelect?.();
      }
    }
    expect(reviewed).toEqual(failuresFirst);
  });

  test('a filter that matches one twin leaves one row', () => {
    const filtered = AppList({
      view: TWIN_VIEW,
      onNavigate: () => undefined,
      deletion: idleDeletion,
      filter: 'twins.apps.example',
    });
    const rows = [...elements(filtered)].filter(
      (element) => element.type === AppRow,
    );
    expect(rows.map((row) => row.key)).toEqual([IDS[1]!]);
  });

  test('and the trash affordance reviews by that id', () => {
    const reviewed: { id: string; name: string }[] = [];
    const button = DeleteAppButton({
      appId: IDS[1]!,
      name: 'twins',
      deletion: { ...idleDeletion, review: (app) => reviewed.push(app) },
    });
    for (const element of elements(button)) {
      const props = element.props as {
        onClick?: (event: { stopPropagation(): void }) => void;
      };
      if (props.onClick) {
        props.onClick({ stopPropagation: () => undefined });
        break;
      }
    }
    expect(reviewed).toEqual([{ id: IDS[1]!, name: 'twins' }]);
  });
});

function clickOf(tree: ReactNode): () => void {
  for (const inner of elements(tree)) {
    const control = inner.props as { onClick?: () => void };
    if (control.onClick) return control.onClick;
  }
  throw new Error('the row has no button');
}

describe('a site is an App row of its own kind', () => {
  function mixedRows() {
    const tree = AppList({
      view: MIXED_VIEW,
      onNavigate: () => undefined,
      deletion: idleDeletion,
    });
    return [...elements(tree)].filter(
      (element) => element.type === AppRow || element.type === SiteRow,
    );
  }

  test('built Apps key by id and the site by its name, so none collide', () => {
    expect(mixedRows().map((row) => row.key)).toEqual([
      ...failuresFirst,
      'site:twins',
    ]);
  });

  test('the site row opens its own workspace, not an App named like it', () => {
    const visited: string[] = [];
    const site = mixedRows().find((row) => row.type === SiteRow);
    if (!site) throw new Error('no site row');
    clickOf(
      SiteRow({
        ...(site.props as Parameters<typeof SiteRow>[0]),
        onNavigate: (path) => visited.push(path),
      }),
    )();
    expect(visited).toEqual(['/sites/twins']);
  });

  test('and offers no delete', () => {
    const site = mixedRows().find((row) => row.type === SiteRow);
    if (!site) throw new Error('no site row');
    const tree = SiteRow(site.props as Parameters<typeof SiteRow>[0]);
    expect(
      [...elements(tree)].some((element) => element.type === DeleteAppButton),
    ).toBe(false);
  });

  test("each row's button names the App, its kind and its status", () => {
    const labels = mixedRows().map((row) => {
      const tree =
        row.type === AppRow
          ? AppRow(row.props as Parameters<typeof AppRow>[0])
          : SiteRow(row.props as Parameters<typeof SiteRow>[0]);
      for (const inner of elements(tree)) {
        const label = (inner.props as { 'aria-label'?: string })['aria-label'];
        if (inner.type === 'button' && label) return label;
      }
      throw new Error('a row has no labelled button');
    });
    expect(labels).toEqual([
      'twins, app, Never deployed',
      'twins, app, Never deployed',
      'twins, site, Live',
    ]);
  });
});

describe('App links preserve the stored URL contract', () => {
  test('keeps absolute HTTP URLs and prefixes hostnames only', () => {
    expect(appHref('https://already.example/path')).toBe(
      'https://already.example/path',
    );
    expect(appHref('http://local.example')).toBe('http://local.example');
    expect(appHref('app.example')).toBe('https://app.example');
  });

  test('does not turn an empty address into a live link', () => {
    expect(appHref('')).toBeNull();
    expect(appHref('   ')).toBeNull();
  });
});

describe('deleting one twin leaves the other on screen', () => {
  test('dropping the row by id keeps its same-named sibling', () => {
    const remaining = TWIN_ROWS.filter((app) => app.id !== IDS[0]);
    expect(remaining.map((app) => app.id)).toEqual([IDS[1]!]);
  });

  test('dropping the row by name would have taken both', () => {
    const byName = TWIN_ROWS[0]!.name;
    expect(TWIN_ROWS.every((app) => app.name === byName)).toBe(true);
    expect(TWIN_ROWS.filter((app) => app.name !== byName)).toEqual([]);
  });
});
