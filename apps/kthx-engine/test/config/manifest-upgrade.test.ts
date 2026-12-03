import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  AuthoredManifest,
  InstallationManifest,
} from '../../src/config/manifest.schema.ts';
import { validateManifest } from '../../src/config/manifest.ts';
import { loadStoredManifest } from '../../src/config/manifest-store.ts';
import { upgradeManifestDocument } from '../../src/config/manifest-upgrade.ts';
import { installation } from '../../src/db/schema.ts';
import { withIsolatedDatabase } from '../harness/db.ts';

const CORPUS = join(import.meta.dir, '../fixtures/stored-manifests');
const SNAPSHOTS = readdirSync(CORPUS)
  .filter((name) => name.endsWith('.yaml'))
  .sort();

function snapshot(name: string): Record<string, unknown> {
  return Bun.YAML.parse(readFileSync(join(CORPUS, name), 'utf8')) as Record<
    string,
    unknown
  >;
}

const database = withIsolatedDatabase();

describe('every stored manifest this project has ever written', () => {
  test.each(SNAPSHOTS)('%s boots without re-seeding', async (name) => {
    const document = snapshot(name);
    await database()
      .db.insert(installation)
      .values({ manifest: document as unknown as AuthoredManifest });

    const original = console.warn;
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => {
      warnings.push(String(args[0]));
    };
    let loaded: InstallationManifest;
    try {
      loaded = await loadStoredManifest(database().db);
    } finally {
      console.warn = original;
    }

    expect(loaded.installation.name).toBe(
      typeof document.installation === 'string'
        ? document.installation
        : (document.installation as { name: string }).name,
    );
    expect(warnings.filter((message) => message.includes('re-seeded'))).toEqual(
      [],
    );

    const [row] = await database()
      .db.select({ manifest: installation.manifest })
      .from(installation);
    expect(() => validateManifest(row?.manifest, name)).not.toThrow();
    expect(upgradeManifestDocument(row?.manifest)).toEqual(
      row?.manifest as unknown,
    );
  });

  test('the newest snapshot is the shape this build writes, needing no upgrade', () => {
    const newest = SNAPSHOTS.at(-1);
    if (newest === undefined) throw new Error('the corpus is empty');
    const document = snapshot(newest);

    expect(upgradeManifestDocument(document)).toEqual(document);
    expect(() => validateManifest(document, newest)).not.toThrow();
  });

  test('the oldest snapshot is genuinely refused without the upgrade', () => {
    const oldest = SNAPSHOTS.at(0);
    if (oldest === undefined) throw new Error('the corpus is empty');
    expect(upgradeManifestDocument(snapshot(oldest))).not.toEqual(
      snapshot(oldest),
    );
  });
});

describe('the vessels a pre-declaration document is upgraded into', () => {
  const document = snapshot('01-suffix-paired-vessels.yaml');

  test('are the ones the seeding path used to derive on every boot', () => {
    const upgraded = upgradeManifestDocument(document) as {
      vessels: unknown[];
    };
    expect(upgraded.vessels).toEqual([
      {
        name: 'cluster',
        kind: 'cluster',
        location: { apiServer: 'https://cluster.example.test' },
        servedHosts: ['apps.example.test'],
        reachableRegistries: ['registry.example.test'],
      },
      {
        name: 'cloud',
        kind: 'gcp-project',
        location: { project: 'example-vessel' },
        servedHosts: ['hosting.example.test', 'run.example.test'],
        reachableRegistries: ['mirror.example.test'],
        shared: {
          sourceBucket: 'example-source-bucket',
          artifactsProject: 'example-artifacts',
          secretStoreContainer: 'example-secrets',
        },
      },
    ]);
  });

  test('leave the Targets in order, carrying only their own surface', () => {
    const upgraded = upgradeManifestDocument(document) as {
      targets: { vessel: string; adapter: string; connection?: object }[];
    };
    expect(
      upgraded.targets.map((target) => [target.vessel, target.adapter]),
    ).toEqual([
      ['cluster', 'kubernetes'],
      ['cloud', 'cloudrun'],
      ['cloud', 'static'],
    ]);
    for (const target of upgraded.targets) {
      expect(target).not.toHaveProperty('name');
      expect(Object.keys(target.connection ?? {})).not.toContain('apiServer');
      expect(Object.keys(target.connection ?? {})).not.toContain('project');
      expect(Object.keys(target.connection ?? {})).not.toContain('servedHosts');
      expect(Object.keys(target.connection ?? {})).not.toContain(
        'reachableRegistries',
      );
    }
  });

  test('take their kind from the address stated, not from the adapter', () => {
    const upgraded = upgradeManifestDocument({
      targets: [
        {
          name: 'inside-a-project',
          adapter: 'kubernetes',
          connection: { project: 'example-vessel', namespace: 'apps' },
        },
      ],
    }) as { vessels: unknown[] };
    expect(upgraded.vessels).toEqual([
      {
        name: 'inside-a-project',
        kind: 'gcp-project',
        location: { project: 'example-vessel' },
      },
    ]);
  });

  test('and a boundary no address was stated for keeps the row it has', () => {
    const upgraded = upgradeManifestDocument({
      targets: [{ name: 'nowhere', adapter: 'kubernetes' }],
    }) as { vessels: unknown[] };
    expect(upgraded.vessels).toEqual([{ name: 'nowhere', kind: 'cluster' }]);
  });

  test('and one address-less seed does not take the whole document down', () => {
    const seeded = snapshot('01-suffix-paired-vessels.yaml') as {
      targets: Record<string, unknown>[];
    };
    delete seeded.targets[0]?.connection;

    const upgraded = upgradeManifestDocument(seeded) as {
      vessels: { name: string; location?: unknown }[];
    };
    expect(upgraded.vessels.map((vessel) => vessel.name)).toEqual([
      'cluster',
      'cloud',
    ]);
    expect(upgraded.vessels[0]).not.toHaveProperty('location');
    expect(() => validateManifest(upgraded, 'test')).not.toThrow();
  });

  test('and a cluster keeps its whole name, suffix and all', () => {
    const upgraded = upgradeManifestDocument({
      targets: [
        {
          name: 'folly-kubernetes',
          adapter: 'kubernetes',
          connection: {
            apiServer: 'https://folly.example.test',
            namespace: 'apps',
          },
        },
      ],
    }) as { vessels: { name: string }[]; targets: { vessel: string }[] };
    expect(upgraded.vessels.map((vessel) => vessel.name)).toEqual([
      'folly-kubernetes',
    ]);
    expect(upgraded.targets.map((target) => target.vessel)).toEqual([
      'folly-kubernetes',
    ]);
  });

  test('is a no-op on a document that already declares them', () => {
    const current = snapshot('13-kthx-engine-build-workflow.yaml');
    expect(upgradeManifestDocument(current)).toEqual(current);
  });
});

describe('the two vessels an installation is built on, recovered once', () => {
  test('the home vessel is the boundary the old project id named', () => {
    const upgraded = upgradeManifestDocument(
      snapshot('03-target-is-vessel-and-surface.yaml'),
    ) as {
      installation: {
        name: string;
        controlPlaneVessel: string;
        homeVessel: string;
      };
      vessels: { name: string; shared?: unknown }[];
      sources: Record<string, unknown>;
      secretStore: Record<string, unknown>;
      cloud?: unknown;
    };

    expect(upgraded.installation).toEqual({
      name: 'stored-without-target-names',
      controlPlaneVessel: 'cluster',
      homeVessel: 'cloud',
    });
    expect(
      upgraded.vessels.find((vessel) => vessel.name === 'cloud')?.shared,
    ).toEqual({
      sourceBucket: 'example-source-bucket',
      artifactsProject: 'example-artifacts',
      secretStoreContainer: 'example-secrets',
    });
    expect(
      upgraded.vessels.filter((vessel) => vessel.shared !== undefined),
    ).toHaveLength(1);

    expect(upgraded.cloud).toBeUndefined();
    expect(upgraded.sources).not.toHaveProperty('defaultBucket');
    expect(upgraded.secretStore).not.toHaveProperty('container');
  });

  test('a document whose home project is a declared boundary keeps that one', () => {
    const document = snapshot('03-target-is-vessel-and-surface.yaml') as Record<
      string,
      unknown
    >;
    const cloud = document.cloud as Record<string, unknown>;
    const upgraded = upgradeManifestDocument({
      ...document,
      cloud: { ...cloud, homeVesselProject: 'example-vessel' },
    }) as { installation: { homeVessel: string } };
    expect(upgraded.installation.homeVessel).toBe('cloud');
  });

  test('a document with no staging default takes the first declared bucket', () => {
    const document = snapshot('03-target-is-vessel-and-surface.yaml') as Record<
      string,
      unknown
    >;
    const sources = document.sources as Record<string, unknown>;
    const { defaultBucket: _dropped, ...withoutDefault } = sources;
    const upgraded = upgradeManifestDocument({
      ...document,
      sources: withoutDefault,
    }) as { vessels: { name: string; shared?: { sourceBucket: string } }[] };
    expect(
      upgraded.vessels.find((vessel) => vessel.name === 'cloud')?.shared
        ?.sourceBucket,
    ).toBe('example-source-bucket');
  });
});

describe('the zones a reach-keyed document is upgraded into', () => {
  const zonesOf = (document: unknown): unknown =>
    (upgradeManifestDocument(document) as { dns: { zones: unknown } }).dns
      .zones;

  test('one zone at both reaches becomes one entry serving both', () => {
    expect(
      zonesOf({
        dns: {
          zones: { private: 'one.example.test', public: 'one.example.test' },
        },
      }),
    ).toEqual([{ name: 'one.example.test', reaches: ['private', 'public'] }]);
  });

  test('two zones become two entries of one reach each', () => {
    expect(
      zonesOf({
        dns: {
          zones: { private: 'lan.example.test', public: 'www.example.test' },
        },
      }),
    ).toEqual([
      { name: 'lan.example.test', reaches: ['private'] },
      { name: 'www.example.test', reaches: ['public'] },
    ]);
  });

  test('a document already holding the list is left exactly as it arrived', () => {
    const current = {
      dns: {
        zones: [
          { name: 'one.example.test', reaches: ['private', 'public'] },
          { name: 'shop.example.test', reaches: ['public'] },
        ],
      },
    };
    expect(upgradeManifestDocument(current)).toEqual(current);
  });
});

describe('the App chart rename', () => {
  test('moves charts.app to the new name under any registry or path', () => {
    for (const [from, to] of [
      [
        'oci://registry.example.test/charts/spindrift-app',
        'oci://registry.example.test/charts/kthx-app',
      ],
      ['example/spindrift-app', 'example/kthx-app'],
    ] as const) {
      const upgraded = upgradeManifestDocument(
        snapshotWith({ charts: { app: from } }),
      ) as { charts: { app: string } };
      expect(upgraded.charts.app).toBe(to);
    }
  });

  test('leaves any other chart alone', () => {
    const document = snapshotWith({
      charts: { app: 'oci://registry.example.test/charts/somebody-else' },
    });
    expect(upgradeManifestDocument(document)).toEqual(document);
  });
});

function snapshotWith(patch: Record<string, unknown>): Record<string, unknown> {
  const newest = SNAPSHOTS.at(-1);
  if (newest === undefined) throw new Error('the corpus is empty');
  return { ...snapshot(newest), ...patch };
}

describe('the reusable build workflow file', () => {
  const upgradeWorkflow = (buildWorkflow: string) =>
    (
      upgradeManifestDocument({ github: { buildWorkflow } }) as {
        github: { buildWorkflow: string };
      }
    ).github.buildWorkflow;

  test('keeps its repository and ref under the new file name', () => {
    expect(
      upgradeWorkflow(
        'jonpulsifer/infra/.github/workflows/spindrift-build.yml@main',
      ),
    ).toBe('jonpulsifer/infra/.github/workflows/kthx-engine-build.yml@main');
    expect(
      upgradeWorkflow(
        'acme/platform/.github/workflows/spindrift-build.yml@refs/heads/release',
      ),
    ).toBe(
      'acme/platform/.github/workflows/kthx-engine-build.yml@refs/heads/release',
    );
  });

  test('leaves an unrelated workflow untouched', () => {
    const other = 'acme/platform/.github/workflows/build.yml@main';
    expect(upgradeWorkflow(other)).toBe(other);
  });
});
