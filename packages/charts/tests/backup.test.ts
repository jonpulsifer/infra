import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const CHARTS = dirname(import.meta.dir);
const ENDPOINT = 'http://garage.example.test:3900';

interface Rendered {
  kind: string;
  metadata: {
    name: string;
    namespace?: string;
    labels?: Record<string, string>;
  };
  spec?: any;
}

interface Case {
  chart: string;
  namespace: string;
  database: string;
  values: Record<string, unknown>;
  nestedUnder?: 'engine';
}

const CASES: Case[] = [
  {
    chart: 'kthx',
    namespace: 'kthx',
    database: 'kthx-db',
    values: {
      image: 'registry.example.test/kthx@sha256:feed',
      bucket: 'example-bucket',
      sitesBucket: 'example-sites',
      envFromSecret: 'kthx-env',
    },
  },
  {
    chart: 'crew',
    namespace: 'spindrift',
    database: 'spindrift-db',
    values: {
      engine: {
        enabled: true,
        image: 'registry.example.test/spindrift@sha256:feed',
        database: { enabled: true },
      },
    },
    nestedUnder: 'engine',
  },
  {
    chart: 'prowler',
    namespace: 'prowler',
    database: 'prowler-db',
    values: {
      fullnameOverride: 'prowler',
      hostname: 'prowler.example.test',
      envFromSecret: 'prowler-env',
    },
  },
  {
    chart: 'app',
    namespace: 'hub',
    database: 'hub-db',
    values: {
      fullnameOverride: 'hub',
      image: 'registry.example.test/hub@sha256:feed',
      database: { enabled: true },
    },
  },
];

async function render(
  chart: string,
  namespace: string,
  values: Record<string, unknown>,
): Promise<Rendered[]> {
  const file = join(tmpdir(), `${chart}-backup-${crypto.randomUUID()}.json`);
  await Bun.write(file, JSON.stringify(values));
  try {
    const helm = Bun.spawn(
      [
        'helm',
        'template',
        namespace,
        join(CHARTS, chart),
        '--namespace',
        namespace,
        '--values',
        file,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    const [stdout, stderr, code] = await Promise.all([
      new Response(helm.stdout).text(),
      new Response(helm.stderr).text(),
      helm.exited,
    ]);
    if (code !== 0)
      throw new Error(`helm template failed (${code}): ${stderr}`);
    const documents = Bun.YAML.parse(stdout) as unknown;
    return (Array.isArray(documents) ? documents : [documents]).filter(
      (d): d is Rendered =>
        typeof d === 'object' &&
        d !== null &&
        typeof (d as any).kind === 'string',
    );
  } finally {
    await Bun.file(file)
      .delete()
      .catch(() => {});
  }
}

const backup = (extra: Record<string, unknown> = {}) => ({
  endpointURL: ENDPOINT,
  item: 'garage-offsite',
  ...extra,
});

describe.each(CASES)('the $chart database backup', (c) => {
  const withValues = (b: Record<string, unknown>) =>
    c.nestedUnder === 'engine'
      ? {
          ...c.values,
          engine: {
            ...(c.values.engine as Record<string, unknown>),
            backup: b,
          },
        }
      : { ...c.values, backup: b };
  const withBackup = (extra: Record<string, unknown> = {}) =>
    render(c.chart, c.namespace, withValues(backup(extra)));
  const kinds = (objects: Rendered[]) => objects.map((o) => o.kind);

  test('renders nothing without an endpoint', async () => {
    const objects = await render(c.chart, c.namespace, c.values);
    expect(kinds(objects)).not.toContain('ExternalSecret');
    expect(kinds(objects)).not.toContain('ObjectStore');
    expect(kinds(objects)).not.toContain('ScheduledBackup');
    const cluster = objects.find((o) => o.kind === 'Cluster') as Rendered;
    expect(cluster.spec.plugins).toBeUndefined();
  });

  test('archives WAL through the barman-cloud plugin on the Cluster', async () => {
    const cluster = (await withBackup()).find(
      (o) => o.kind === 'Cluster' && o.metadata.name === c.database,
    ) as Rendered;
    expect(cluster.spec.plugins).toEqual([
      {
        name: 'barman-cloud.cloudnative-pg.io',
        isWALArchiver: true,
        parameters: { barmanObjectName: 'garage' },
      },
    ]);
  });

  test('stores backups in the namespace prefix of the Garage bucket', async () => {
    const store = (await withBackup()).find(
      (o) => o.kind === 'ObjectStore',
    ) as Rendered;
    expect(store.metadata.name).toBe('garage');
    expect(store.metadata.namespace).toBe(c.namespace);
    expect(store.spec.retentionPolicy).toBe('30d');
    expect(store.spec.configuration).toEqual({
      destinationPath: `s3://cnpg/${c.namespace}/`,
      endpointURL: ENDPOINT,
      s3Credentials: {
        accessKeyId: { name: 'garage-cnpg', key: 'ACCESS_KEY_ID' },
        secretAccessKey: { name: 'garage-cnpg', key: 'ACCESS_SECRET_KEY' },
        region: { name: 'garage-cnpg', key: 'REGION' },
      },
      wal: { compression: 'gzip' },
      data: { compression: 'gzip' },
    });
  });

  test('takes a daily base backup of the Cluster through the plugin', async () => {
    const backupObject = (await withBackup()).find(
      (o) => o.kind === 'ScheduledBackup',
    ) as Rendered;
    expect(backupObject.metadata.namespace).toBe(c.namespace);
    expect(backupObject.spec.cluster.name).toBe(c.database);
    expect(backupObject.spec.method).toBe('plugin');
    expect(backupObject.spec.pluginConfiguration.name).toBe(
      'barman-cloud.cloudnative-pg.io',
    );
    expect(backupObject.spec.backupOwnerReference).toBe('self');
    expect(backupObject.spec.immediate).toBe(true);
    const fields = backupObject.spec.schedule.split(' ');
    expect(fields).toHaveLength(6);
    const hour = Number(fields[2]);
    expect(hour).toBeGreaterThanOrEqual(5);
    expect(hour).toBeLessThan(7);
  });

  test('reads the garage-cnpg Secret from 1Password unless told not to', async () => {
    const secret = (await withBackup()).find(
      (o) => o.kind === 'ExternalSecret' && o.metadata.name === 'garage-cnpg',
    ) as Rendered;
    expect(secret.metadata.namespace).toBe(c.namespace);
    expect(secret.spec.secretStoreRef).toEqual({
      kind: 'ClusterSecretStore',
      name: 'onepassword-connect',
    });
    expect(secret.spec.target.name).toBe('garage-cnpg');
    expect(Object.keys(secret.spec.target.template.data)).toEqual([
      'ACCESS_KEY_ID',
      'ACCESS_SECRET_KEY',
      'REGION',
    ]);
    expect(secret.spec.target.template.data.REGION).toBe('garage');
    expect(
      secret.spec.data.map((d: any) => [d.remoteRef.key, d.remoteRef.property]),
    ).toEqual([
      ['garage-offsite', 'cnpg-access-key-id'],
      ['garage-offsite', 'cnpg-secret-access-key'],
    ]);

    const without = await withBackup({ externalSecret: false });
    expect(kinds(without)).not.toContain('ExternalSecret');
    expect(kinds(without)).toContain('ObjectStore');
  });

  test('refuses an ExternalSecret with no 1Password item', async () => {
    await expect(withBackup({ item: '' })).rejects.toThrow('backup.item');
  });

  test('archives under backup.serverName in place of the Cluster name', async () => {
    const cluster = (await withBackup({ serverName: `${c.database}-2` })).find(
      (o) => o.kind === 'Cluster' && o.metadata.name === c.database,
    ) as Rendered;
    expect(cluster.spec.plugins[0].parameters).toEqual({
      barmanObjectName: 'garage',
      serverName: `${c.database}-2`,
    });
    expect(cluster.spec.bootstrap.initdb).toBeDefined();
    expect(cluster.spec.externalClusters).toBeUndefined();
  });

  test('recovers a re-created Cluster from the old prefix and archives under the new one', async () => {
    const cluster = (
      await withBackup({
        serverName: `${c.database}-2`,
        recoverFrom: c.database,
      })
    ).find(
      (o) => o.kind === 'Cluster' && o.metadata.name === c.database,
    ) as Rendered;
    expect(cluster.spec.plugins[0].parameters.serverName).toBe(
      `${c.database}-2`,
    );
    expect(cluster.spec.bootstrap.initdb).toBeUndefined();
    expect(cluster.spec.bootstrap.recovery).toMatchObject({ source: 'origin' });
    expect(cluster.spec.bootstrap.recovery.database).toBeString();
    expect(cluster.spec.bootstrap.recovery.owner).toBe(
      cluster.spec.bootstrap.recovery.database,
    );
    expect(cluster.spec.externalClusters).toEqual([
      {
        name: 'origin',
        plugin: {
          name: 'barman-cloud.cloudnative-pg.io',
          parameters: { barmanObjectName: 'garage', serverName: c.database },
        },
      },
    ]);
  });

  test('refuses a recovery that archives into the prefix it recovers from', async () => {
    await expect(withBackup({ recoverFrom: c.database })).rejects.toThrow(
      'backup.serverName',
    );
    await expect(
      withBackup({
        serverName: `${c.database}-2`,
        recoverFrom: `${c.database}-2`,
      }),
    ).rejects.toThrow('backup.serverName');
  });

  test('refuses a recovery with no store to read', async () => {
    await expect(
      render(c.chart, c.namespace, withValues({ recoverFrom: c.database })),
    ).rejects.toThrow('backup.endpointURL');
  });
});

describe('the kthx engine recovers from another namespace', () => {
  const baseEngine = {
    enabled: true,
    image: 'registry.example.test/kthx-engine@sha256:feed',
    database: { enabled: true },
  };
  const backupValues = {
    endpointURL: 'http://garage.example.test',
    item: 'garage-example',
    recoverFrom: 'spindrift-db-2',
    recoverFromPath: 's3://cnpg/spindrift/',
    serverName: 'kthx-engine-db',
  };

  test('reads the old archive through its own object store', async () => {
    const objects = await render('crew', 'kthx-engine', {
      engine: { ...baseEngine, backup: backupValues },
    });
    const origin = objects.find(
      (o) => o.kind === 'ObjectStore' && o.metadata.name === 'garage-origin',
    ) as Rendered;
    expect(origin.spec.configuration.destinationPath).toBe(
      's3://cnpg/spindrift/',
    );
    const cluster = objects.find(
      (o) => o.kind === 'Cluster' && o.metadata.name === 'kthx-engine-db',
    ) as Rendered;
    expect(cluster.spec.externalClusters[0].plugin.parameters).toEqual({
      barmanObjectName: 'garage-origin',
      serverName: 'spindrift-db-2',
    });
    expect(cluster.spec.plugins[0].parameters).toEqual({
      barmanObjectName: 'garage',
      serverName: 'kthx-engine-db',
    });
  });

  test('renders no second store without a path', async () => {
    const objects = await render('crew', 'kthx-engine', {
      engine: {
        ...baseEngine,
        backup: { ...backupValues, recoverFromPath: '' },
      },
    });
    expect(
      objects.some(
        (o) => o.kind === 'ObjectStore' && o.metadata.name === 'garage-origin',
      ),
    ).toBe(false);
  });
});
