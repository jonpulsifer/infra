import { describe, expect, test } from 'bun:test';
import {
  CloudDatastoreAdapter,
  UNIMPLEMENTED,
} from '../../src/adapters/datastore/gcp.ts';
import {
  DatastoreRequestError,
  ENGINE_KINDS,
  KubernetesDatastoreAdapter,
} from '../../src/adapters/datastore/kubernetes.ts';
import type { DeployTarget } from '../../src/adapters/deploy/contract.ts';
import {
  FakeKubernetes,
  type FakeKubernetesOptions,
  type FakeObject,
} from '../harness/fakes/kubernetes-api.ts';

function targetOn(fake: FakeKubernetes): DeployTarget {
  return {
    vessel: 'metal',
    adapter: 'kubernetes',
    connection: {
      adapter: 'kubernetes',
      apiServer: fake.apiServer,
      namespace: 'spindrift-apps',
      datastoreNamespace: 'spindrift-datastores',
      delivery: {
        flavour: 'flux-helmrelease',
        namespace: 'delivery',
        sourceRef: { name: 'charts', namespace: 'delivery' },
      },
    },
  };
}

function aStore(name: string): FakeObject {
  return {
    apiVersion: 'barmancloud.cnpg.io/v1',
    kind: 'ObjectStore',
    metadata: { name, namespace: 'spindrift-datastores' },
  };
}

function adapterOn(options: FakeKubernetesOptions = {}): {
  fake: FakeKubernetes;
  adapter: KubernetesDatastoreAdapter;
  target: DeployTarget;
} {
  const fake = new FakeKubernetes(options);
  return {
    fake,
    adapter: new KubernetesDatastoreAdapter({
      token: fake.token,
      fetch: fake.fetch,
    }),
    target: targetOn(fake),
  };
}

describe('provision', () => {
  test('writes a CloudNativePG Cluster into the Target namespace', async () => {
    const { fake, adapter, target } = adapterOn();

    const ref = await adapter.provision(target, {
      name: 'orders',
      engine: 'postgres',
      storageGiB: 4,
    });

    expect(ref).toBe('postgres/spindrift-datastores/orders');
    const object = fake.get('clusters/spindrift-datastores/orders');
    expect(object?.apiVersion).toBe(ENGINE_KINDS.postgres.apiVersion);
    expect(object?.kind).toBe('Cluster');
    expect(object?.spec).toMatchObject({
      instances: 1,
      storage: { size: '4Gi' },
      bootstrap: { initdb: { database: 'orders', owner: 'orders' } },
    });
    expect(fake.requests.at(-1)?.contentType).toBe(
      'application/apply-patch+yaml',
    );
    expect(object?.spec).not.toHaveProperty('plugins');
    expect(fake.all('scheduledbackups')).toEqual([]);
  });

  test('archives to the one ObjectStore the datastore namespace holds', async () => {
    const { fake, adapter, target } = adapterOn({
      objects: { 'objectstores/spindrift-datastores/vault': aStore('vault') },
    });

    await adapter.provision(target, {
      name: 'orders',
      engine: 'postgres',
      storageGiB: 4,
    });

    const cluster = fake.get('clusters/spindrift-datastores/orders');
    expect(cluster?.spec).toMatchObject({
      plugins: [
        {
          name: 'barman-cloud.cloudnative-pg.io',
          isWALArchiver: true,
          parameters: { barmanObjectName: 'vault' },
        },
      ],
    });
    expect(fake.pathsOf('PATCH')).toHaveLength(1);
  });

  test('a grant that does not reach ObjectStores provisions as before', async () => {
    const { fake, adapter, target } = adapterOn({
      forbidden: ['objectstores'],
    });

    await adapter.provision(target, {
      name: 'orders',
      engine: 'postgres',
      storageGiB: 1,
    });

    expect(
      fake.get('clusters/spindrift-datastores/orders')?.spec,
    ).not.toHaveProperty('plugins');
  });

  test('renders the generation prefix as the plugin serverName', async () => {
    const { fake, adapter, target } = adapterOn({
      objects: { 'objectstores/spindrift-datastores/vault': aStore('vault') },
    });

    await adapter.provision(target, {
      name: 'orders',
      engine: 'postgres',
      storageGiB: 4,
      serverName: 'orders-1a2b3c4d',
    });

    expect(
      fake.get('clusters/spindrift-datastores/orders')?.spec,
    ).toMatchObject({
      plugins: [
        {
          name: 'barman-cloud.cloudnative-pg.io',
          isWALArchiver: true,
          parameters: {
            barmanObjectName: 'vault',
            serverName: 'orders-1a2b3c4d',
          },
        },
      ],
    });
  });

  test('without a prefix the plugin parameters are the store alone', async () => {
    const { fake, adapter, target } = adapterOn({
      objects: { 'objectstores/spindrift-datastores/vault': aStore('vault') },
    });

    await adapter.provision(target, {
      name: 'orders',
      engine: 'postgres',
      storageGiB: 4,
      serverName: null,
    });

    const spec = fake.get('clusters/spindrift-datastores/orders')?.spec as {
      plugins: { parameters: unknown }[];
    };
    expect(spec.plugins[0]?.parameters).toEqual({ barmanObjectName: 'vault' });
  });

  test('with several stores in the namespace it archives to none of them', async () => {
    const { fake, adapter, target } = adapterOn({
      objects: {
        'objectstores/spindrift-datastores/vault': aStore('vault'),
        'objectstores/spindrift-datastores/attic': aStore('attic'),
      },
    });

    await adapter.provision(target, {
      name: 'orders',
      engine: 'postgres',
      storageGiB: 1,
    });

    expect(
      fake.get('clusters/spindrift-datastores/orders')?.spec,
    ).not.toHaveProperty('plugins');
    expect(fake.all('scheduledbackups')).toEqual([]);
  });

  test('writes a ValkeyCluster with durable storage for valkey', async () => {
    const { fake, adapter, target } = adapterOn();

    const ref = await adapter.provision(target, {
      name: 'sessions',
      engine: 'valkey',
      storageGiB: 1,
    });

    expect(ref).toBe('valkey/spindrift-datastores/sessions');
    const object = fake.get('valkeyclusters/spindrift-datastores/sessions');
    expect(object?.apiVersion).toBe('valkey.io/v1alpha1');
    expect(object?.spec).toMatchObject({
      shards: 1,
      persistence: { size: '1Gi' },
    });
  });

  test('writes a ValkeyCluster the restricted standard will admit', async () => {
    const { fake, adapter, target } = adapterOn();

    await adapter.provision(target, {
      name: 'sessions',
      engine: 'valkey',
      storageGiB: 1,
    });

    const spec = fake.get('valkeyclusters/spindrift-datastores/sessions')
      ?.spec as Record<string, any>;
    expect(spec.podSecurityContext).toMatchObject({
      runAsNonRoot: true,
      seccompProfile: { type: 'RuntimeDefault' },
    });
    expect(spec.podSecurityContext.runAsUser).toBeGreaterThan(0);
    expect(spec.podSecurityContext.fsGroup).toBe(
      spec.podSecurityContext.runAsGroup,
    );
    const hardened = {
      allowPrivilegeEscalation: false,
      capabilities: { drop: ['ALL'] },
    };
    expect(spec.containers).toEqual([
      { name: 'server', securityContext: hardened },
    ]);
    expect(spec.exporter).toEqual({ enabled: false });
  });

  test('a hyphenated name becomes a typeable SQL identifier', async () => {
    const { fake, adapter, target } = adapterOn();

    await adapter.provision(target, {
      name: 'order-history',
      engine: 'postgres',
      storageGiB: 1,
    });

    const spec = fake.get('clusters/spindrift-datastores/order-history')
      ?.spec as {
      bootstrap: { initdb: { database: string; owner: string } };
    };
    expect(spec.bootstrap.initdb).toEqual({
      database: 'order_history',
      owner: 'order_history',
    });
  });

  test('refuses a name the backend cannot carry rather than truncating it', async () => {
    const { fake, adapter, target } = adapterOn();

    await expect(
      adapter.provision(target, {
        name: 'a'.repeat(64),
        engine: 'postgres',
        storageGiB: 1,
      }),
    ).rejects.toBeInstanceOf(DatastoreRequestError);
    expect(fake.pathsOf('PATCH')).toEqual([]);
  });
});

describe('observe', () => {
  test('is WAITING until CloudNativePG writes its Ready condition', async () => {
    const { adapter, target } = adapterOn({
      status: (reads) =>
        reads < 2
          ? null
          : {
              conditions: [
                { type: 'Ready', status: 'True', message: 'Cluster is Ready' },
              ],
            },
    });
    await adapter.provision(target, {
      name: 'orders',
      engine: 'postgres',
      storageGiB: 1,
    });

    const first = await adapter.observe(
      target,
      'postgres/spindrift-datastores/orders',
    );
    expect(first?.phase).toBe('WAITING');
    expect(first?.connection).toBeNull();
  });

  test('names the CloudNativePG credential without reading it', async () => {
    const { adapter, target } = adapterOn();
    await adapter.provision(target, {
      name: 'orders',
      engine: 'postgres',
      storageGiB: 1,
    });

    const state = await adapter.observe(
      target,
      'postgres/spindrift-datastores/orders',
    );
    expect(state?.phase).toBe('LIVE');
    expect(state?.connection).toBe('secret://spindrift-datastores/orders-app');
  });

  test('a live Valkey with no Service yet reports no connection', async () => {
    const { adapter, target } = adapterOn({
      status: () => ({ state: 'Ready' }),
    });
    await adapter.provision(target, {
      name: 'sessions',
      engine: 'valkey',
      storageGiB: 1,
    });

    const state = await adapter.observe(
      target,
      'valkey/spindrift-datastores/sessions',
    );
    expect(state?.phase).toBe('LIVE');
    expect(state?.connection).toBeNull();
  });

  test('a Valkey Service makes the address the reference', async () => {
    const { fake, adapter, target } = adapterOn({
      status: () => ({ state: 'Ready' }),
    });
    await adapter.provision(target, {
      name: 'sessions',
      engine: 'valkey',
      storageGiB: 1,
    });
    fake.place('services/spindrift-datastores/valkey-sessions', {
      apiVersion: 'v1',
      kind: 'Service',
      metadata: { name: 'valkey-sessions', namespace: 'spindrift-datastores' },
    });

    const state = await adapter.observe(
      target,
      'valkey/spindrift-datastores/sessions',
    );
    expect(state?.connection).toBe(
      'redis://valkey-sessions.spindrift-datastores.svc:6379',
    );
  });

  test('a degraded Valkey is FAILED with §6s reason for readiness that never passed', async () => {
    const { adapter, target } = adapterOn({
      status: () => ({ state: 'Degraded', message: 'shard 0 has no primary' }),
    });
    await adapter.provision(target, {
      name: 'sessions',
      engine: 'valkey',
      storageGiB: 1,
    });

    const state = await adapter.observe(
      target,
      'valkey/spindrift-datastores/sessions',
    );
    expect(state?.phase).toBe('FAILED');
    expect(state?.reason).toBe('UNHEALTHY');
    expect(state?.detail).toBe('shard 0 has no primary');
  });

  test('is null for a datastore that is not there', async () => {
    const { adapter, target } = adapterOn();
    expect(
      await adapter.observe(target, 'postgres/spindrift-datastores/gone'),
    ).toBe(null);
  });
});

describe('a refusal underneath a stuck datastore', () => {
  const INADMISSIBLE =
    'create Pod valkey-sessions-0 in StatefulSet valkey-sessions failed error: pods "valkey-sessions-0" is forbidden: violates PodSecurity "restricted:latest": allowPrivilegeEscalation != false';

  function event(fields: Record<string, unknown>): {
    apiVersion: string;
    kind: string;
    metadata: { name: string; namespace: string };
    [key: string]: unknown;
  } {
    return {
      apiVersion: 'v1',
      kind: 'Event',
      metadata: { name: 'e', namespace: 'spindrift-datastores' },
      ...fields,
    };
  }

  test('outranks the operator saying it is still working', async () => {
    const { adapter, target } = adapterOn({
      status: () => ({ state: 'Updating', message: 'Updating ValkeyNodes' }),
      lists: {
        events: [
          event({
            type: 'Warning',
            reason: 'FailedCreate',
            message: INADMISSIBLE,
            lastTimestamp: '2026-08-10T20:45:00Z',
            involvedObject: { name: 'valkey-sessions' },
          }),
        ],
      },
    });
    await adapter.provision(target, {
      name: 'sessions',
      engine: 'valkey',
      storageGiB: 1,
    });

    const state = await adapter.observe(
      target,
      'valkey/spindrift-datastores/sessions',
    );
    expect(state?.detail).toBe(INADMISSIBLE);
    expect(state?.phase).toBe('WAITING');
    expect(state?.reason).toBeUndefined();
  });

  test('leaves an ordinary wait reporting what it reported before', async () => {
    const { adapter, target } = adapterOn({
      status: () => ({
        conditions: [
          {
            type: 'Ready',
            status: 'False',
            message: 'Waiting for the PVC to bind',
          },
        ],
      }),
      lists: {
        events: [
          event({
            type: 'Normal',
            reason: 'Provisioning',
            message: 'External provisioner is provisioning volume',
            lastTimestamp: '2026-08-10T20:45:00Z',
            involvedObject: { name: 'orders-1' },
          }),
          event({
            type: 'Warning',
            reason: 'ProvisioningFailed',
            message: 'storageclass.storage.k8s.io "fast" not found',
            lastTimestamp: '2026-08-10T20:46:00Z',
            involvedObject: { name: 'orders-1' },
          }),
        ],
      },
    });
    await adapter.provision(target, {
      name: 'orders',
      engine: 'postgres',
      storageGiB: 1,
    });

    const state = await adapter.observe(
      target,
      'postgres/spindrift-datastores/orders',
    );
    expect(state?.phase).toBe('WAITING');
    expect(state?.detail).toBe('Waiting for the PVC to bind');
  });

  test("does not read a neighbour's refusal into this datastore", async () => {
    const { adapter, target } = adapterOn({
      status: () => ({ state: 'Updating', message: 'Updating ValkeyNodes' }),
      lists: {
        events: [
          event({
            type: 'Warning',
            reason: 'FailedCreate',
            message: 'a different datastore in the same namespace is refused',
            lastTimestamp: '2026-08-10T20:45:00Z',
            involvedObject: { name: 'valkey-carts' },
          }),
        ],
      },
    });
    await adapter.provision(target, {
      name: 'sessions',
      engine: 'valkey',
      storageGiB: 1,
    });

    const state = await adapter.observe(
      target,
      'valkey/spindrift-datastores/sessions',
    );
    expect(state?.detail).toBe('Updating ValkeyNodes');
  });

  test('takes the newest of a refusal that repeated', async () => {
    const { adapter, target } = adapterOn({
      status: () => ({ state: 'Updating' }),
      lists: {
        events: [
          event({
            type: 'Warning',
            reason: 'FailedCreate',
            message: 'the first refusal, since fixed',
            lastTimestamp: '2026-08-10T20:45:00Z',
            involvedObject: { name: 'valkey-sessions' },
          }),
          event({
            type: 'Warning',
            reason: 'ExceededQuota',
            message: 'the one that is still true',
            eventTime: '2026-08-10T21:05:00Z',
            involvedObject: { name: 'valkey-sessions' },
          }),
        ],
      },
    });
    await adapter.provision(target, {
      name: 'sessions',
      engine: 'valkey',
      storageGiB: 1,
    });

    const state = await adapter.observe(
      target,
      'valkey/spindrift-datastores/sessions',
    );
    expect(state?.detail).toBe('the one that is still true');
  });

  test('keeps the operator status line when events are refused', async () => {
    const { adapter, target } = adapterOn({
      status: () => ({ state: 'Updating', message: 'Updating ValkeyNodes' }),
      forbidden: ['events'],
    });
    await adapter.provision(target, {
      name: 'sessions',
      engine: 'valkey',
      storageGiB: 1,
    });

    const state = await adapter.observe(
      target,
      'valkey/spindrift-datastores/sessions',
    );
    expect(state?.phase).toBe('WAITING');
    expect(state?.detail).toBe('Updating ValkeyNodes');
  });

  test('costs a healthy datastore no read at all', async () => {
    const { fake, adapter, target } = adapterOn({
      status: () => ({ state: 'Ready' }),
    });
    await adapter.provision(target, {
      name: 'sessions',
      engine: 'valkey',
      storageGiB: 1,
    });
    const before = fake.requests.length;

    await adapter.observe(target, 'valkey/spindrift-datastores/sessions');

    expect(
      fake.requests
        .slice(before)
        .some((request) => request.path.includes('/events')),
    ).toBe(false);
  });
});

describe('destroy', () => {
  test('removes the object and succeeds again when it is already gone', async () => {
    const { fake, adapter, target } = adapterOn();
    const ref = await adapter.provision(target, {
      name: 'orders',
      engine: 'postgres',
      storageGiB: 1,
    });

    await adapter.destroy(target, ref);
    expect(fake.get('clusters/spindrift-datastores/orders')).toBeUndefined();
    await adapter.destroy(target, ref);
  });

  test('takes the backup schedule with it, which nothing else collects', async () => {
    const { fake, adapter, target } = adapterOn({
      objects: { 'objectstores/spindrift-datastores/vault': aStore('vault') },
    });
    const ref = await adapter.provision(target, {
      name: 'orders',
      engine: 'postgres',
      storageGiB: 1,
    });
    await adapter.protect(target, ref);
    expect(fake.all('scheduledbackups')).toHaveLength(1);

    await adapter.destroy(target, ref);

    expect(fake.all('scheduledbackups')).toEqual([]);
  });
});

describe('protect', () => {
  test('keeps the generation prefix on the re-applied Cluster', async () => {
    const { fake, adapter, target } = adapterOn({
      objects: { 'objectstores/spindrift-datastores/vault': aStore('vault') },
    });
    const ref = await adapter.provision(target, {
      name: 'orders',
      engine: 'postgres',
      storageGiB: 4,
      serverName: 'orders-1a2b3c4d',
    });

    await adapter.protect(target, ref, 'orders-1a2b3c4d');

    const spec = fake.get('clusters/spindrift-datastores/orders')?.spec as {
      plugins: { parameters: unknown }[];
    };
    expect(spec.plugins[0]?.parameters).toEqual({
      barmanObjectName: 'vault',
      serverName: 'orders-1a2b3c4d',
    });
  });

  test('schedules a daily base backup for a Ready Cluster that archives', async () => {
    const { fake, adapter, target } = adapterOn({
      objects: { 'objectstores/spindrift-datastores/vault': aStore('vault') },
    });
    const ref = await adapter.provision(target, {
      name: 'orders',
      engine: 'postgres',
      storageGiB: 4,
    });

    expect(await adapter.protect(target, ref)).toBe(true);

    const schedule = fake.get('scheduledbackups/spindrift-datastores/orders');
    expect(schedule?.apiVersion).toBe('postgresql.cnpg.io/v1');
    expect(schedule?.spec).toMatchObject({
      method: 'plugin',
      immediate: true,
      backupOwnerReference: 'self',
      cluster: { name: 'orders' },
      pluginConfiguration: { name: 'barman-cloud.cloudnative-pg.io' },
    });
    expect(schedule?.spec).toMatchObject({
      schedule: expect.stringMatching(/^0 \d{1,2} 6 \* \* \*$/),
    });
  });

  test('two base backups do not start on the same minute by default', async () => {
    const { fake, adapter, target } = adapterOn({
      objects: { 'objectstores/spindrift-datastores/vault': aStore('vault') },
    });
    for (const name of ['orders', 'ledger']) {
      const ref = await adapter.provision(target, {
        name,
        engine: 'postgres',
        storageGiB: 1,
      });
      await adapter.protect(target, ref);
    }

    const schedules = fake
      .all('scheduledbackups')
      .map((item) => (item.spec as { schedule: string }).schedule);
    expect(new Set(schedules).size).toBe(2);
  });

  test('archives a Cluster written before the store existed, then schedules it', async () => {
    const { fake, adapter, target } = adapterOn();
    const ref = await adapter.provision(target, {
      name: 'ledger',
      engine: 'postgres',
      storageGiB: 10,
    });
    fake.place('objectstores/spindrift-datastores/vault', aStore('vault'));

    expect(await adapter.protect(target, ref)).toBe(true);

    const cluster = fake.get('clusters/spindrift-datastores/ledger');
    expect(cluster?.spec).toMatchObject({
      instances: 1,
      storage: { size: '10Gi' },
      bootstrap: { initdb: { database: 'ledger', owner: 'ledger' } },
      plugins: [{ parameters: { barmanObjectName: 'vault' } }],
    });
    expect(fake.all('scheduledbackups')).toEqual([]);

    await adapter.protect(target, ref);
    expect(
      fake.get('scheduledbackups/spindrift-datastores/ledger'),
    ).toBeDefined();
  });

  test('a Cluster that is not Ready yet gets no schedule', async () => {
    const { fake, adapter, target } = adapterOn({
      objects: { 'objectstores/spindrift-datastores/vault': aStore('vault') },
      status: () => ({
        conditions: [
          { type: 'Ready', status: 'False', message: 'bootstrapping' },
        ],
      }),
    });
    const ref = await adapter.provision(target, {
      name: 'orders',
      engine: 'postgres',
      storageGiB: 1,
    });

    expect(await adapter.protect(target, ref)).toBe(true);
    expect(fake.all('scheduledbackups')).toEqual([]);
  });

  test('writes nothing while the namespace offers no store', async () => {
    const { fake, adapter, target } = adapterOn();
    const ref = await adapter.provision(target, {
      name: 'ledger',
      engine: 'postgres',
      storageGiB: 1,
    });
    const writes = fake.pathsOf('PATCH').length;

    expect(await adapter.protect(target, ref)).toBe(false);
    expect(fake.pathsOf('PATCH')).toHaveLength(writes);
  });

  test('leaves a valkey alone: the store is for Postgres', async () => {
    const { fake, adapter, target } = adapterOn({
      objects: { 'objectstores/spindrift-datastores/vault': aStore('vault') },
    });
    const ref = await adapter.provision(target, {
      name: 'sessions',
      engine: 'valkey',
      storageGiB: 1,
    });

    expect(await adapter.protect(target, ref)).toBe(false);
    expect(fake.all('scheduledbackups')).toEqual([]);
  });

  test('leaves a Datastore in the legacy namespace alone', async () => {
    const { fake, adapter, target } = adapterOn({
      objects: { 'objectstores/spindrift-apps/vault': aStore('vault') },
    });

    expect(
      await adapter.protect(target, 'postgres/spindrift-apps/orders'),
    ).toBe(false);
    expect(fake.pathsOf('PATCH')).toEqual([]);
  });

  test('a Cluster deleted out of band is not written back', async () => {
    const { fake, adapter, target } = adapterOn({
      objects: { 'objectstores/spindrift-datastores/vault': aStore('vault') },
    });
    const ref = await adapter.provision(target, {
      name: 'ledger',
      engine: 'postgres',
      storageGiB: 1,
    });
    fake.remove('clusters/spindrift-datastores/ledger');
    const writes = fake.pathsOf('PATCH').length;

    expect(await adapter.protect(target, ref)).toBe(false);
    expect(fake.pathsOf('PATCH')).toHaveLength(writes);
    expect(fake.get('clusters/spindrift-datastores/ledger')).toBeUndefined();
  });
});

describe('permit', () => {
  test('admits the App namespace and selects the datastore by its operator label', async () => {
    const { fake, adapter, target } = adapterOn();
    const ref = await adapter.provision(target, {
      name: 'orders',
      engine: 'postgres',
      storageGiB: 1,
    });

    await adapter.permit(target, ref, ['app-storefront']);

    const policy = fake.get(
      'networkpolicies/spindrift-datastores/spindrift-orders',
    );
    expect(policy?.apiVersion).toBe('networking.k8s.io/v1');
    expect(policy?.spec).toEqual({
      podSelector: { matchLabels: { 'cnpg.io/cluster': 'orders' } },
      policyTypes: ['Ingress'],
      ingress: [
        {
          from: [
            { podSelector: { matchLabels: { 'cnpg.io/cluster': 'orders' } } },
            {
              namespaceSelector: {
                matchLabels: {
                  'kubernetes.io/metadata.name': 'app-storefront',
                },
              },
            },
          ],
        },
      ],
    });
    expect(policy?.spec).not.toHaveProperty('egress');
    expect(fake.all('ciliumnetworkpolicies')).toEqual([]);
  });

  test('selects a valkey datastore by the Valkey operator label', async () => {
    const { fake, adapter, target } = adapterOn();
    const ref = await adapter.provision(target, {
      name: 'sessions',
      engine: 'valkey',
      storageGiB: 1,
    });

    await adapter.permit(target, ref, ['app-storefront']);

    const policy = fake.get(
      'networkpolicies/spindrift-datastores/spindrift-sessions',
    );
    expect(policy?.spec).toMatchObject({
      podSelector: { matchLabels: { 'valkey.io/cluster': 'sessions' } },
    });
    expect(policy?.spec).toMatchObject({ policyTypes: ['Ingress'] });
  });

  test('admits its own siblings and not the namespace they sit in', async () => {
    const { fake, adapter, target } = adapterOn();
    const mine = await adapter.provision(target, {
      name: 'sessions',
      engine: 'valkey',
      storageGiB: 1,
    });
    await adapter.provision(target, {
      name: 'other',
      engine: 'valkey',
      storageGiB: 1,
    });

    await adapter.permit(target, mine, ['app-storefront']);

    const policy = fake.get(
      'networkpolicies/spindrift-datastores/spindrift-sessions',
    );
    const from = (policy!.spec as { ingress: { from: unknown[] }[] })
      .ingress[0]!.from;
    expect(from).toContainEqual({
      podSelector: { matchLabels: { 'valkey.io/cluster': 'sessions' } },
    });
    expect(from).not.toContainEqual({ podSelector: {} });
    expect(
      fake.get('networkpolicies/spindrift-datastores/spindrift-other'),
    ).toBeUndefined();
  });

  test('an empty permitted set removes the object rather than emptying it', async () => {
    const { fake, adapter, target } = adapterOn();
    const ref = await adapter.provision(target, {
      name: 'orders',
      engine: 'postgres',
      storageGiB: 1,
    });
    await adapter.permit(target, ref, ['app-storefront']);

    await adapter.permit(target, ref, []);

    expect(
      fake.get('networkpolicies/spindrift-datastores/spindrift-orders'),
    ).toBeUndefined();
    await adapter.permit(target, ref, []);
  });

  test('destroying a Datastore takes its policy with it', async () => {
    const { fake, adapter, target } = adapterOn();
    const ref = await adapter.provision(target, {
      name: 'orders',
      engine: 'postgres',
      storageGiB: 1,
    });
    await adapter.permit(target, ref, ['app-storefront']);

    await adapter.destroy(target, ref);

    expect(
      fake.get('networkpolicies/spindrift-datastores/spindrift-orders'),
    ).toBeUndefined();
  });

  test('a Datastore in the legacy namespace is left alone', async () => {
    const { fake, adapter, target } = adapterOn();
    const before = fake.requests.length;

    const written = await adapter.permit(
      target,
      'postgres/spindrift-apps/orders',
      ['app-storefront'],
    );

    expect(fake.requests.slice(before)).toEqual([]);
    expect(written).toBe(false);
  });

  test('destroying a legacy Datastore does not reach for a policy', async () => {
    const { fake, adapter, target } = adapterOn({
      objects: {
        'clusters/spindrift-apps/orders': {
          apiVersion: 'postgresql.cnpg.io/v1',
          kind: 'Cluster',
          metadata: { name: 'orders', namespace: 'spindrift-apps' },
        },
      },
    });

    await adapter.destroy(target, 'postgres/spindrift-apps/orders');

    expect(fake.get('clusters/spindrift-apps/orders')).toBeUndefined();
    expect(
      fake.requests.filter((request) =>
        request.path.includes('networkpolicies'),
      ),
    ).toEqual([]);
  });
});

describe('the cloud adapter', () => {
  test('refuses to provision and names the fact it is missing', async () => {
    const adapter = new CloudDatastoreAdapter();
    const target: DeployTarget = {
      vessel: 'bluenose',
      adapter: 'cloudrun',
      connection: {
        adapter: 'cloudrun',
        region: 'northamerica-northeast2',
        endpoint: 'https://run.googleapis.com',
        project: 'bluenose',
      },
    };

    await expect(
      adapter.provision(target, {
        name: 'orders',
        engine: 'postgres',
        storageGiB: 10,
      }),
    ).rejects.toThrow(UNIMPLEMENTED);
    expect(await adapter.observe(target, 'anything')).toBe(null);
  });
});
