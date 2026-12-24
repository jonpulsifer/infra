import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { readConfig, readPeerSandboxConfig } from '../src/config.ts';
import { KUBECONFIG_PATH } from '../src/credentials.ts';
import { Kube, tokenRequestCredentials } from '../src/kube.ts';
import { parsePeople } from '../src/people.ts';
import {
  PooledExecutor,
  PoolMetricsAggregator,
  scopedPoolMetrics,
} from '../src/sandbox-pools.ts';
import {
  DEFAULT_SHAPE,
  EGRESS_BANDWIDTH_ANNOTATION,
  EGRESS_BANDWIDTH_META_ANNOTATION,
  workerTemplate,
} from '../src/sandbox-shape.ts';
import { KubeExecutor, sandboxLabels, sandboxName } from '../src/sandboxes.ts';
import { MemorySettingsStore, RuntimeSettings } from '../src/settings.ts';
import { MemoryThreadStore } from '../src/store.ts';
import { DEFAULT_VOICE_PERSONA } from '../src/voice-lane.ts';
import { webRef } from '../src/web.ts';
import { createAdminControl } from '../src/web-admin.ts';
import {
  begin,
  cleanUp,
  GUILD,
  Hooks,
  OPERATOR,
  OTHER_THREAD,
  RecordingExecutorInstruments,
  rig,
  SANDBOX_CONFIG,
  SANDBOX_IMAGE,
  THREAD,
} from './executor-support.ts';
import { FakeKube } from './fakeapi.ts';
import { FakeClock, RecordingLog } from './support.ts';

afterEach(cleanUp);

const C = BACKGROUND_CONTEXT;

function baseEnv(
  overrides: Record<string, string> = {},
): Record<string, string> {
  return {
    DISCORD_TOKEN: 'discord-token',
    MATE_GUILD_ID: GUILD,
    MATE_ALLOWED_USER_IDS: '308072071949320204',
    MATE_ALLOWED_CHANNEL_IDS: '1509024937422356532',
    MATE_SANDBOX_IMAGE_FILE: '/var/run/mate/sandbox-image/image',
    MATE_SANDBOX_KUBE_CONTEXT: 'offsite',
    MATE_SANDBOX_KUBE_SA: 'mate-sandbox-admin',
    MATE_SNAPSHOT_S3_ENDPOINT: 'http://oldschool.lolwtf.ca:3900',
    MATE_SNAPSHOT_S3_ACCESS_KEY_ID: 'key',
    MATE_SNAPSHOT_S3_SECRET_ACCESS_KEY: 'secret',
    MATE_KTHX_GCP_AUDIENCE:
      '//iam.googleapis.com/projects/1/locations/global/x',
    ...overrides,
  };
}

describe('readPeerSandboxConfig', () => {
  test('parses valid peer config with default 3M cap and disables S3 snapshots and GCP SA', () => {
    const cfg = readConfig(
      baseEnv({
        MATE_PEER_SANDBOX_API_URL: 'https://folly.lolwtf.ca:6443/',
        MATE_PEER_SANDBOX_CA_FILE: '/var/run/mate/folly-ca/ca.crt',
        MATE_PEER_SANDBOX_RUNTIME_CLASSES: 'kata-clh,gvisor',
        MATE_PEER_SANDBOX_STORAGE_CLASS: 'local-path',
      }),
    );
    expect(cfg.peerSandboxes).toHaveLength(1);
    const peer = cfg.peerSandboxes![0]!;
    expect(peer.name).toBe('folly');
    expect(peer.apiUrl).toBe('https://folly.lolwtf.ca:6443');
    expect(peer.caFile).toBe('/var/run/mate/folly-ca/ca.crt');
    expect(peer.serviceAccount).toBe('mate-sandbox-admin');
    expect(peer.sandbox.egressBandwidth).toBe('3M');
    expect(peer.sandbox.spares).toBe(0);
    expect(peer.sandbox.nodeLabel).toBeNull();
    expect(peer.sandbox.kubeContext).toBe('folly');
    expect(peer.sandbox.kubePeers).toEqual(['offsite']);
    expect(peer.sandbox.runtimeClasses).toEqual(['kata-clh', 'gvisor']);
    expect(peer.sandbox.snapshots?.storageClass).toBe('local-path');
    expect(peer.sandbox.snapshots?.s3).toBeNull();
    expect(peer.sandbox.kthx.gcp).toBeNull();
  });

  test('rejects invalid egress bandwidth or duplicate cluster name', () => {
    const primary = readConfig(baseEnv()).sandbox;
    expect(() =>
      readPeerSandboxConfig(
        baseEnv({
          MATE_PEER_SANDBOX_API_URL: 'https://folly.lolwtf.ca:6443',
          MATE_PEER_SANDBOX_CA_FILE: '/ca.crt',
          MATE_PEER_SANDBOX_EGRESS_BANDWIDTH: 'fast',
        }),
        primary,
      ),
    ).toThrow('bandwidth');
    expect(() =>
      readPeerSandboxConfig(
        baseEnv({
          MATE_PEER_SANDBOX_NAME: 'offsite',
          MATE_PEER_SANDBOX_API_URL: 'https://offsite.lolwtf.ca:6443',
          MATE_PEER_SANDBOX_CA_FILE: '/ca.crt',
        }),
        primary,
      ),
    ).toThrow('MATE_PEER_SANDBOX_NAME');
  });
});

describe('workerTemplate egress bandwidth', () => {
  test('adds kubernetes.io/egress-bandwidth annotation when egressBandwidth is configured', () => {
    const capped = workerTemplate({
      name: 'crew-folly',
      namespace: 'mate',
      labels: { 'app.kubernetes.io/name': 'mate-sandbox' },
      config: { ...SANDBOX_CONFIG, egressBandwidth: '3M' },
      image: SANDBOX_IMAGE,
      profile: OPERATOR,
      shape: DEFAULT_SHAPE,
    });
    expect(
      capped.metadata.annotations?.[EGRESS_BANDWIDTH_META_ANNOTATION],
    ).toBe('3M');
    expect(capped.spec.podTemplate.metadata.annotations).toEqual({
      [EGRESS_BANDWIDTH_ANNOTATION]: '3M',
    });

    const uncapped = workerTemplate({
      name: 'crew-offsite',
      namespace: 'mate',
      labels: { 'app.kubernetes.io/name': 'mate-sandbox' },
      config: SANDBOX_CONFIG,
      image: SANDBOX_IMAGE,
      profile: OPERATOR,
      shape: DEFAULT_SHAPE,
    });
    expect(
      uncapped.metadata.annotations?.[EGRESS_BANDWIDTH_META_ANNOTATION],
    ).toBeUndefined();
    expect(uncapped.spec.podTemplate.metadata.annotations).toBeUndefined();
  });
});

describe('tokenRequestCredentials and peer Credentials', () => {
  test('mints and caches TokenRequest bearer tokens and mints cluster tokens from tokenKube', async () => {
    const homeFake = new FakeKube();
    const homeKube = new Kube({
      server: homeFake.url,
      namespace: 'mate',
      credentials: async () => ({ token: 'home-sa' }),
    });
    const credsFn = tokenRequestCredentials(
      homeKube,
      'mate',
      'mate-sandbox-admin',
    );
    const first = await credsFn();
    const second = await credsFn();
    expect(first.token).toBe('sa-token-1');
    expect(second.token).toBe('sa-token-1');
    expect(homeFake.tokenRequests).toHaveLength(1);

    const peerRig = rig({
      config: {
        kubeServiceAccount: 'mate-sandbox-admin',
        kubeContext: 'folly',
        kubePeers: ['offsite'],
      },
      deps: {
        tokenKube: homeKube,
        tokenNamespace: 'mate',
        clusterName: 'folly',
        clusterCa:
          '-----BEGIN CERTIFICATE-----\nFOLLY\n-----END CERTIFICATE-----\n',
      },
    });
    peerRig.fake.tokenRequestFails = 'peer should not mint token';
    const offsiteTopo = join(
      peerRig.workspace,
      'clusters/offsite/config/cluster-topology.json',
    );
    mkdirSync(dirname(offsiteTopo), { recursive: true });
    writeFileSync(
      offsiteTopo,
      JSON.stringify({
        data: {
          API_SERVER_HOSTNAME: 'offsite.example.test',
          API_SERVER_PORT: '6443',
        },
      }),
    );
    writeFileSync(
      join(peerRig.workspace, 'clusters/offsite/config/kubernetes-ca.pem'),
      '-----BEGIN CERTIFICATE-----\nOFFSITE\n-----END CERTIFICATE-----\n',
    );
    const turn = begin(peerRig.executor.thread(THREAD, new Hooks(), OPERATOR));
    expect((await turn.env.exists('.', C)).ok).toBe(true);
    const writtenKube = JSON.parse(
      readFileSync(join(peerRig.home, KUBECONFIG_PATH), 'utf8'),
    );
    expect(writtenKube['current-context']).toBe('folly');
    expect(writtenKube.clusters.map((c: any) => c.name)).toEqual([
      'folly',
      'offsite',
    ]);
    expect(writtenKube.users[0].user.token).toBe('sa-token-2');
    await turn.lease.finish();
    turn.end();
    homeFake.stop();
  });
});

test('capacity separates pools and counts both worker queues', () => {
  const metrics = new PoolMetricsAggregator(new RecordingExecutorInstruments());
  metrics.setLive('a', 3);
  metrics.setLive('b', 1);
  metrics.setWaiters('a', 1, 'interactive');
  metrics.setWaiters('a', 2, 'automation');
  expect(metrics.capacity(null)).toEqual([
    { pool: 'a', used: 3, queued: 3, cap: null },
    { pool: 'b', used: 1, queued: 0, cap: null },
  ]);
});

describe('PooledExecutor and PoolMetricsAggregator', () => {
  test('routes default and agent pools, pins active threads, and isolates peer errors and spares', async () => {
    const raw = new RecordingExecutorInstruments();
    const aggregator = new PoolMetricsAggregator(raw);
    const primaryRig = rig({
      config: { spares: 1, kubeContext: 'offsite' },
      deps: {
        clusterName: 'offsite',
        reconcileThreads: false,
        metrics: scopedPoolMetrics(raw, 'offsite', true, aggregator),
      },
    });
    const peerRig = rig({
      config: { spares: 0, kubeContext: 'folly', egressBandwidth: '3M' },
      deps: {
        clusterName: 'folly',
        reconcileThreads: false,
        metrics: scopedPoolMetrics(raw, 'folly', false, aggregator),
      },
    });

    const store = new MemoryThreadStore();
    const offsiteLost = webRef(crypto.randomUUID());
    const follyRunning = webRef(crypto.randomUUID());
    await store.create(offsiteLost, 'operator', 'jo');
    await store.patch(`web:${offsiteLost.thread}`, {
      sandbox: 'crew-web-lost',
      sandboxState: 'active',
    });
    await store.create(follyRunning, 'operator', 'jo');
    await store.patch(`web:${follyRunning.thread}`, {
      sandbox: sandboxName(follyRunning),
      sandboxState: 'active',
    });

    peerRig.fake.claims.set(sandboxName(follyRunning), {
      apiVersion: 'extensions.agents.x-k8s.io/v1beta1',
      kind: 'SandboxClaim',
      metadata: {
        name: sandboxName(follyRunning),
        namespace: 'mate',
        uid: 'folly-claim-uid',
        labels: sandboxLabels(follyRunning, GUILD, OPERATOR),
      },
      spec: {},
      status: {
        conditions: [{ type: 'Ready', status: 'True' }],
        sandbox: { name: sandboxName(follyRunning) },
      },
    });

    const primaryWithStore = new KubeExecutor({
      kube: new Kube({
        server: primaryRig.fake.url,
        namespace: 'mate',
        credentials: async () => ({ token: 'p' }),
      }),
      config: { ...SANDBOX_CONFIG, spares: 1, kubeContext: 'offsite' },
      image: async () => SANDBOX_IMAGE,
      guildId: GUILD,
      log: new RecordingLog(),
      clock: new FakeClock(),
      threadStore: store,
      clusterName: 'offsite',
      reconcileThreads: false,
      metrics: scopedPoolMetrics(raw, 'offsite', true, aggregator),
    });

    let selectedDefault: string | null = null;
    const log = new RecordingLog();
    const pooled = new PooledExecutor({
      primaryName: 'offsite',
      primary: primaryWithStore,
      peers: new Map([['folly', peerRig.executor]]),
      defaultPool: () => selectedDefault,
      log,
    });

    await pooled.start();
    expect((await store.get(`web:${offsiteLost.thread}`))?.sandboxState).toBe(
      'none',
    );
    expect((await store.get(`web:${follyRunning.thread}`))?.sandboxState).toBe(
      'active',
    );
    expect(raw.live).toBe(1);

    await pooled.ensureSpares();
    expect(raw.pool).toEqual({ ready: 0, wanted: 1 });
    expect(
      peerRig.fake.templates.get(`crew-pool-${OPERATOR.id}`) ??
        [...peerRig.fake.templates.values()][0],
    ).toBeDefined();
    const peerTemplate = [...peerRig.fake.templates.values()][0] as any;
    expect(
      peerTemplate.spec.podTemplate.metadata.annotations[
        EGRESS_BANDWIDTH_ANNOTATION
      ],
    ).toBe('3M');

    selectedDefault = 'folly';
    const turn = begin(pooled.thread(THREAD, new Hooks(), OPERATOR));
    expect((await turn.env.exists('.', C)).ok).toBe(true);
    expect(peerRig.fake.sandboxes.has(sandboxName(THREAD))).toBe(true);
    expect(primaryRig.fake.sandboxes.has(sandboxName(THREAD))).toBe(false);
    expect(raw.live).toBe(2);
    await turn.lease.finish();
    turn.end();

    selectedDefault = null;
    const followUp = begin(pooled.thread(THREAD, new Hooks(), OPERATOR));
    expect((await followUp.env.exists('.', C)).ok).toBe(true);
    expect(primaryRig.fake.sandboxes.has(sandboxName(THREAD))).toBe(false);
    await followUp.lease.finish();
    followUp.end();

    const perAgent = begin(
      pooled.thread(OTHER_THREAD, new Hooks(), {
        ...OPERATOR,
        sandbox: { ...OPERATOR.sandbox, pool: 'folly' },
      }),
    );
    expect((await perAgent.env.exists('.', C)).ok).toBe(true);
    expect(peerRig.fake.sandboxes.has(sandboxName(OTHER_THREAD))).toBe(true);
    await perAgent.lease.finish();
    perAgent.end();

    peerRig.fake.stop();
    const inventory = await pooled.inventory();
    expect(Array.isArray(inventory)).toBe(true);
    expect(log.of('peer sandbox inventory unavailable')).toHaveLength(1);
    await pooled.release(OTHER_THREAD, 'quiet');
    await pooled.shutdown();
  });
});

describe('AdminControl sandboxPool settings', () => {
  test('exposes sandboxes.pools in overview and validates sandboxPool updates', async () => {
    const store = new MemorySettingsStore();
    const log = new RecordingLog();
    const settings = new RuntimeSettings(
      store,
      {
        voiceTranscripts: false,
        discordVoiceName: '',
        voicePrompt: DEFAULT_VOICE_PERSONA,
        dreamMemory: '',
        chatgptPausedUntil: null,
        maxTurnsPerThread: 30,
        maxTurnsPerDay: 120,
        principalLimits: {},
        principalModels: {},
        profileLimits: {},
        sandboxShape: DEFAULT_SHAPE,
        turnCap: null,
        sandboxCap: null,
      },
      log,
    );
    const config = readConfig(baseEnv());
    const people = parsePeople({
      people: [
        {
          id: 'jo',
          name: 'Jo',
          logins: ['jo@example.com'],
          profile: 'operator',
          voiceId: null,
          dailyTurns: 200,
          admin: true,
        },
      ],
    });
    const admin = createAdminControl({
      config,
      people,
      settings,
      chatgpt: null,
      storeUp: () => true,
      slackConnected: () => false,
      githubConfigured: false,
      voiceStatus: () => ({
        bridgeConnected: false,
        inCall: false,
        transcripts: false,
      }),
      setVoiceTranscripts: () => {},
      sandboxPools: () => [
        {
          name: 'offsite',
          primary: true,
          spares: 1,
          egressBandwidth: null,
          mirror: 'git://mate-git-mirror.mate.svc.cluster.local/infra.git',
          runtimes: ['runc', 'kata-clh'],
        },
        {
          name: 'folly',
          primary: false,
          spares: 0,
          egressBandwidth: '3M',
          mirror: 'git://mate-git-mirror.mate.svc.cluster.local/infra.git',
          runtimes: ['runc', 'kata-clh', 'gvisor'],
        },
      ],
    });

    const initial = await admin.overview();
    expect(initial.settings.sandboxPool).toBeNull();
    expect(initial.sandboxes.pools).toHaveLength(2);
    expect(initial.sandboxes.pools?.[1]).toMatchObject({
      name: 'folly',
      primary: false,
      egressBandwidth: '3M',
    });

    const updated = await admin.updateSettings({ sandboxPool: 'folly' });
    expect(updated.settings.sandboxPool).toBe('folly');

    await expect(
      admin.updateSettings({ sandboxPool: 'unknown' }),
    ).rejects.toThrow('sandbox pool');
  });
});
