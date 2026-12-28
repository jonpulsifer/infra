import { describe, expect, test } from 'bun:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { SandboxConfig, SubstrateConfig } from '../src/config.ts';
import type { ExecClose, ExecStream, Kube } from '../src/kube.ts';
import type { Profile } from '../src/profiles.ts';
import { DEFAULT_SHAPE } from '../src/sandbox-shape.ts';
import { SnapshotError } from '../src/sandboxes.ts';
import { MemoryThreadStore } from '../src/store.ts';
import {
  ACTOR_STATE,
  type ActorRecord,
  type ActorTemplateSpec,
  DURABILITY_MODE_ASYNCHRONOUS,
  type EgressRuleSpec,
  GRPC_STATUS,
  SubstrateApiError,
  type SubstrateClient,
} from '../src/substrate-api.ts';
import {
  buildActorTemplate,
  buildEgressRules,
  SubstrateExecutor,
} from '../src/substrate-sandboxes.ts';
import { FakeClock, RecordingLog } from './support.ts';

class FakeSubstrateClient implements SubstrateClient {
  atespaces = new Set<string>();
  templates = new Map<string, ActorTemplateSpec>();
  actors = new Map<string, ActorRecord>();
  policies = new Map<string, readonly EgressRuleSpec[]>();
  deleted: string[] = [];
  suspendCalls: { name: string; mode?: number }[] = [];
  closeCount = 0;
  seq = 1;

  async ensureAtespace(name: string) {
    this.atespaces.add(name);
  }
  async ensureActorTemplate(spec: ActorTemplateSpec) {
    this.templates.set(spec.name, spec);
  }
  async createActor(input: {
    atespace: string;
    name: string;
    template: string;
    workerSelector?: Readonly<Record<string, string>>;
  }) {
    const actor: ActorRecord = {
      metadata: {
        atespace: input.atespace,
        name: input.name,
        uid: `uid-${this.seq++}`,
        version: '1',
      },
      template: { atespace: input.atespace, name: input.template },
      ...(input.workerSelector ? { workerSelector: input.workerSelector } : {}),
      state: ACTOR_STATE.SUSPENDED,
    };
    this.actors.set(input.name, actor);
    return actor;
  }
  async getActor(_atespace: string, name: string) {
    return this.actors.get(name) ?? null;
  }
  async listActors() {
    return [...this.actors.values()];
  }
  async suspendActor(
    _atespace: string,
    name: string,
    opts?: { readonly mode?: number },
  ) {
    this.suspendCalls.push({ name, mode: opts?.mode });
    const actor = this.actors.get(name)!;
    const next: ActorRecord = { ...actor, state: ACTOR_STATE.SUSPENDED };
    this.actors.set(name, next);
    return next;
  }
  async resumeActor(_atespace: string, name: string) {
    const actor = this.actors.get(name)!;
    const next: ActorRecord = {
      ...actor,
      state: ACTOR_STATE.RUNNING,
      assignment: { workerPod: 'crew-worker-0', workerPodUid: 'wp-0' },
    };
    this.actors.set(name, next);
    return { actor: next, resumed: true };
  }
  async deleteActor(_atespace: string, name: string) {
    this.deleted.push(name);
    this.actors.delete(name);
  }
  async setActorEgressPolicy(
    _atespace: string,
    actorName: string,
    rules: readonly EgressRuleSpec[],
  ) {
    this.policies.set(actorName, rules);
  }
  close() {
    this.closeCount += 1;
  }
}

function fakeStream(epoch: number): ExecStream {
  const encoder = new TextEncoder();
  let closeResolve!: (close: ExecClose) => void;
  const closed = new Promise<ExecClose>((resolve) => {
    closeResolve = resolve;
  });
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stdout = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const reply = (msg: unknown) => {
    controller.enqueue(encoder.encode(`${JSON.stringify(msg)}\n`));
  };
  let buf = '';
  const stdin = new WritableStream<Uint8Array>({
    write(chunk) {
      buf += new TextDecoder().decode(chunk);
      let nl = buf.indexOf('\n');
      while (nl !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        const msg = JSON.parse(line) as { id?: number; method?: string };
        if (msg.method === 'hello' && msg.id !== undefined) {
          reply({
            id: msg.id,
            result: {
              protocol: 2,
              version: 'test',
              epoch,
              cwd: '/workspace',
              home: '/home/agent',
              tmp: '/tmp',
              watchdogMs: 30_000,
              limits: {
                maxReadBytes: 8 * 1024 * 1024,
                maxRequestBytes: 12 * 1024 * 1024,
                maxCaptureBytes: 1024 * 1024,
                maxCaptureLines: 100_000,
                maxSpillBytes: 256 * 1024 * 1024,
                maxListEntries: 20_000,
                maxInflight: 64,
                maxRunning: 16,
                maxReaders: 64,
              },
            },
          });
        } else if (msg.method === 'exists' && msg.id !== undefined) {
          reply({ id: msg.id, result: true });
        } else if (msg.method === 'stats' && msg.id !== undefined) {
          reply({ id: msg.id, result: {} });
        } else if (msg.method === 'exec' && msg.id !== undefined) {
          reply({ id: msg.id, result: { exitCode: 0 } });
        } else if (msg.method === 'writeFiles' && msg.id !== undefined) {
          reply({ id: msg.id, result: null });
        } else if (msg.method === 'shutdown') {
          try {
            controller.close();
          } catch {}
          closeResolve({
            code: 1000,
            reason: 'closed',
            status: { status: 'Success' },
          });
        }
        nl = buf.indexOf('\n');
      }
    },
  });
  return {
    stdout,
    stdin,
    closed,
    close() {
      try {
        controller.close();
      } catch {}
      closeResolve({
        code: 1000,
        reason: 'closed',
        status: { status: 'Success' },
      });
    },
  };
}

const SUBSTRATE: SubstrateConfig = {
  apiUrl: 'https://api.ate-system.svc:443',
  routerAddr: 'atenet-router.ate-system.svc:8444',
  atespace: 'crew',
  workerPool: 'crew',
  caFile: '/unused/ca.pem',
  tokenFile: '/unused/token',
  clientBundleFile: '/unused/id.pem',
  actorPort: 9000,
  healthPort: 8080,
  extraEgressHosts: [],
};

const SANDBOX_CONFIG: SandboxConfig = {
  backend: 'substrate',
  substrate: SUBSTRATE,
  imageFile: '/unused/image',
  runtimeClasses: [],
  nodeLabel: null,
  namespace: 'mate',
  checkoutRepo: 'https://github.com/jonpulsifer/infra',
  checkoutRef: 'main',
  checkoutMirror:
    'http://mate-git-mirror.mate.svc.cluster.local:8080/infra.git',
  turnTimeoutMs: 60_000,
  spares: 0,
  vault: null,
  github: false,
  kubeServiceAccount: null,
  kubeReaderServiceAccount: null,
  kubeContext: 'offsite',
  kubePeers: [],
  labJump: 'capsule.lolwtf.ca',
  kthx: { origin: 'https://kthx.lolwtf.ca', gcp: null },
  switchboard: null,
  cache: {
    npmRegistry: 'http://mate-npm-cache.mate.svc.cluster.local:4873',
    turboApi: 'http://mate-turbo-cache.mate.svc.cluster.local:3000',
    turboReadOnlyApi: 'http://mate-turbo-cache-ro.mate.svc.cluster.local:3001',
    turboTeam: 'infra',
    turboToken: 'crew-local',
    testDatabaseUrl:
      'postgres://postgres:postgres@mate-test-db.mate.svc.cluster.local:5432/spindrift',
  },
};

function makeProfile(network: 'mate-sandbox' | 'mate-sandbox-reader'): Profile {
  return {
    id: network === 'mate-sandbox' ? 'operator' : 'reader',
    mode: 'interactive',
    prompt: 'test',
    model: null,
    thinking: null,
    sandbox: { network, spares: false },
    grants: {
      kube: null,
      github: false,
      ssh: false,
      talos: false,
      kthxSites: false,
      switchboard: false,
      vault: false,
    },
    tools: { base: ['read', 'bash'], mcp: [] },
    budget: { turnMinutes: null },
  } as unknown as Profile;
}

function assertNoTies(rules: readonly EgressRuleSpec[]) {
  const seen = new Set<string>();
  for (const rule of rules) {
    for (const host of rule.hostnames) {
      for (const port of rule.ports?.numbers ?? []) {
        const key = `${host}:${port}`;
        expect(seen.has(key)).toBe(false);
        seen.add(key);
      }
    }
  }
}

describe('SubstrateExecutor', () => {
  test('Connect stays out of actor templates and egress even with a vault grant', () => {
    const config = {
      ...SANDBOX_CONFIG,
      vault: {
        connectHost: 'http://connect.invalid:8080',
        connectSecret: 'test-connect-secret',
        connectTokenFile: '/run/mounted-file',
      },
    };
    const base = makeProfile('mate-sandbox');
    const profile = { ...base, grants: { ...base.grants, vault: true } };
    expect(buildEgressRules(config, profile)).toEqual(
      buildEgressRules(SANDBOX_CONFIG, profile),
    );
    const input = {
      substrate: SUBSTRATE,
      image: 'worker:test',
      profile,
      shape: DEFAULT_SHAPE,
    };
    expect(buildActorTemplate({ ...input, config })).toEqual(
      buildActorTemplate({ ...input, config: SANDBOX_CONFIG }),
    );
  });

  test('builds disjoint egress policies for reader and full profiles', () => {
    const readerRules = buildEgressRules(
      SANDBOX_CONFIG,
      makeProfile('mate-sandbox-reader'),
    );
    assertNoTies(readerRules);
    expect(readerRules.some((r) => r.hostnames.includes('*'))).toBe(false);
    expect(
      readerRules.some(
        (r) =>
          r.kind === 'http' &&
          r.hostnames.includes('mate-git-mirror.mate.svc.cluster.local') &&
          r.ports?.numbers?.[0] === 8080,
      ),
    ).toBe(true);
    expect(
      readerRules.some(
        (r) =>
          r.kind === 'http' &&
          r.hostnames.includes('mate-turbo-cache.mate.svc.cluster.local'),
      ),
    ).toBe(false);

    const fullRules = buildEgressRules(
      SANDBOX_CONFIG,
      makeProfile('mate-sandbox'),
    );
    assertNoTies(fullRules);
    expect(
      fullRules.some((r) => r.kind === 'http' && r.hostnames.includes('*')),
    ).toBe(true);
    expect(
      fullRules.some(
        (r) => r.kind === 'tls_passthrough' && r.hostnames.includes('*'),
      ),
    ).toBe(true);
  });

  test('builds content-addressed ActorTemplate without raw TCP test DB URL', () => {
    const spec = buildActorTemplate({
      substrate: SUBSTRATE,
      config: SANDBOX_CONFIG,
      image: 'ghcr.io/jonpulsifer/mate-sandbox:latest@sha256:abc',
      profile: makeProfile('mate-sandbox'),
      shape: DEFAULT_SHAPE,
    });
    expect(spec.name).toMatch(/^tpl-[0-9a-f]{16}$/);
    expect(spec.workerSelector).toEqual({ 'ate.dev/worker-pool': 'crew' });
    const envNames = (spec.containers[0]?.env ?? []).map((e) => e.name);
    expect(envNames).not.toContain('MATE_TEST_DATABASE_URL');
    expect(envNames).not.toContain('DATABASE_URL');
    expect(envNames).toContain('NPM_CONFIG_REGISTRY');
    expect(
      spec.containers[0]?.env?.find((e) => e.name === 'BUN_INSTALL_CACHE_DIR')
        ?.value,
    ).toBe('/workspace/.cache/bun');
    expect(spec.volumes?.map((v) => v.name)).toEqual(['home', 'workspace']);
  });

  test('routes templates to admin and heavy pools with poolShape overrides', async () => {
    const substrate = new FakeSubstrateClient();
    const cfg: SubstrateConfig = {
      ...SUBSTRATE,
      adminWorkerPool: 'crew-admin',
      heavyWorkerPool: 'crew-heavy',
      sandboxClass: 'microvm',
      poolShapes: {
        'crew-admin': { cpuLimit: '2', memoryLimit: '4Gi' },
        'crew-heavy': { cpuLimit: '2', memoryLimit: '4Gi' },
      },
    };
    const executor = new SubstrateExecutor({
      substrate,
      substrateConfig: cfg,
      kube: { namespace: 'mate' } as Kube,
      config: { ...SANDBOX_CONFIG, substrate: cfg },
      image: async () => 'ghcr.io/jonpulsifer/mate-sandbox:latest',
      shape: () => ({
        ...DEFAULT_SHAPE,
        cpuLimit: '1',
        memoryLimit: '2Gi',
      }),
      log: new RecordingLog(),
      clock: new FakeClock(1_000),
      openTunnel: async (opts) => fakeStream(opts.init.epoch),
    });
    await executor.start();

    const adminProfile: Profile = {
      ...makeProfile('mate-sandbox'),
      sandbox: { network: 'mate-sandbox', spares: false, pool: 'admin' },
    };
    const heavyProfile: Profile = {
      ...makeProfile('mate-sandbox'),
      sandbox: { network: 'mate-sandbox', spares: false, pool: 'heavy' },
    };
    const refAdmin = {
      channel: 'web' as const,
      chat: 'web',
      thread: '00000000-0000-0000-0000-000000000010',
    };
    const refHeavy = {
      channel: 'web' as const,
      chat: 'web',
      thread: '00000000-0000-0000-0000-000000000011',
    };
    const tAdmin = executor.thread(
      refAdmin,
      { onSandbox() {}, onSandboxGone() {} },
      adminProfile,
    );
    const lAdmin = tAdmin.beginTurn({
      onEvent() {},
      signal: new AbortController().signal,
    });
    await tAdmin.env.exec('echo admin', {}, BACKGROUND_CONTEXT);
    const sAdmin = await lAdmin.finish();
    const adminActor = substrate.actors.get(sAdmin.sandbox!)!;
    const adminTpl = substrate.templates.get(adminActor.template!.name)!;
    expect(adminActor.workerSelector?.['ate.dev/worker-pool']).toBe(
      'crew-admin',
    );
    expect(adminTpl.limits).toEqual({
      cpuMillicores: 2000,
      memoryBytes: 4 * 1024 ** 3,
    });

    const tHeavy = executor.thread(
      refHeavy,
      { onSandbox() {}, onSandboxGone() {} },
      heavyProfile,
    );
    const lHeavy = tHeavy.beginTurn({
      onEvent() {},
      signal: new AbortController().signal,
    });
    await tHeavy.env.exec('echo heavy', {}, BACKGROUND_CONTEXT);
    const sHeavy = await lHeavy.finish();
    const heavyActor = substrate.actors.get(sHeavy.sandbox!)!;
    const heavyTpl = substrate.templates.get(heavyActor.template!.name)!;
    expect(heavyActor.workerSelector?.['ate.dev/worker-pool']).toBe(
      'crew-heavy',
    );
    expect(heavyTpl.limits).toEqual({
      cpuMillicores: 2000,
      memoryBytes: 4 * 1024 ** 3,
    });

    const inv = await executor.inventory();
    expect(inv.every((item) => item.runtime === 'microvm')).toBe(true);
    await executor.shutdown();
  });

  test('uses async suspend mode and awaits quiet release during shutdown', async () => {
    const substrate = new FakeSubstrateClient();
    const executor = new SubstrateExecutor({
      substrate,
      substrateConfig: SUBSTRATE,
      kube: { namespace: 'mate' } as Kube,
      config: SANDBOX_CONFIG,
      image: async () => 'ghcr.io/jonpulsifer/mate-sandbox:latest',
      log: new RecordingLog(),
      clock: new FakeClock(1_000),
      openTunnel: async (opts) => fakeStream(opts.init.epoch),
    });
    await executor.start();
    const ref = {
      channel: 'web' as const,
      chat: 'web',
      thread: '00000000-0000-0000-0000-000000000020',
    };
    const thread = executor.thread(
      ref,
      { onSandbox() {}, onSandboxGone() {} },
      makeProfile('mate-sandbox'),
    );
    const lease = thread.beginTurn({
      onEvent() {},
      signal: new AbortController().signal,
    });
    await thread.env.exec('echo ok', {}, BACKGROUND_CONTEXT);
    const name = (await lease.finish()).sandbox!;

    const gate = Promise.withResolvers<void>();
    const origSuspend = substrate.suspendActor.bind(substrate);
    let closeBeforeSuspendFinished = false;
    substrate.suspendActor = async (space, actorName, opts) => {
      await gate.promise;
      return origSuspend(space, actorName, opts);
    };
    const origClose = substrate.close.bind(substrate);
    substrate.close = () => {
      if (substrate.actors.get(name)?.state !== ACTOR_STATE.SUSPENDED) {
        closeBeforeSuspendFinished = true;
      }
      origClose();
    };

    const releasePromise = executor.release(ref, 'quiet');
    await Promise.resolve();
    await Promise.resolve();
    const shutdownPromise = executor.shutdown();
    await Promise.resolve();
    expect(substrate.closeCount).toBe(0);
    gate.resolve();
    await Promise.all([releasePromise, shutdownPromise]);
    expect(closeBeforeSuspendFinished).toBe(false);
    expect(substrate.suspendCalls).toEqual([
      { name, mode: DURABILITY_MODE_ASYNCHRONOUS },
    ]);
    expect(substrate.actors.get(name)?.state).toBe(ACTOR_STATE.SUSPENDED);
  });

  test('recovers referenced SUSPENDING actors on start and reaps unreferenced zombies', async () => {
    const substrate = new FakeSubstrateClient();
    const store = new MemoryThreadStore();
    const ref = {
      channel: 'web' as const,
      chat: 'web',
      thread: '00000000-0000-0000-0000-000000000030',
    };
    await store.create(ref, 'operator', 'jon');
    await store.patch(`web:${ref.thread}`, {
      sandbox: 'crew-ref-suspending',
      sandboxState: 'active',
    });
    substrate.actors.set('crew-ref-suspending', {
      metadata: { atespace: 'crew', name: 'crew-ref-suspending', uid: 'u1' },
      workerSelector: { 'ate.dev/worker-pool': 'crew' },
      state: ACTOR_STATE.SUSPENDING,
    });
    substrate.actors.set('crew-orphan-suspending', {
      metadata: { atespace: 'crew', name: 'crew-orphan-suspending', uid: 'u2' },
      workerSelector: { 'ate.dev/worker-pool': 'crew' },
      state: ACTOR_STATE.SUSPENDING,
    });
    const executor = new SubstrateExecutor({
      substrate,
      substrateConfig: SUBSTRATE,
      kube: { namespace: 'mate' } as Kube,
      config: SANDBOX_CONFIG,
      image: async () => 'ghcr.io/jonpulsifer/mate-sandbox:latest',
      log: new RecordingLog(),
      clock: new FakeClock(1_000),
      threadStore: store,
      openTunnel: async (opts) => fakeStream(opts.init.epoch),
    });
    await executor.start();
    await Promise.resolve();
    await Promise.resolve();
    const row = await store.get(`web:${ref.thread}`);
    expect(row?.sandbox).toBe('crew-ref-suspending');
    expect(row?.sandboxState).toBe('suspended');
    expect(substrate.actors.get('crew-ref-suspending')?.state).toBe(
      ACTOR_STATE.SUSPENDED,
    );
    expect(substrate.deleted).toContain('crew-orphan-suspending');
    expect(
      substrate.suspendCalls.every(
        (c) => c.mode === DURABILITY_MODE_ASYNCHRONOUS,
      ),
    ).toBe(true);
    await executor.shutdown();
  });

  test('acquire finishes SUSPENDING and reuses RESUMING instead of minting duplicates', async () => {
    const substrate = new FakeSubstrateClient();
    const store = new MemoryThreadStore();
    const refSuspending = {
      channel: 'web' as const,
      chat: 'web',
      thread: '00000000-0000-0000-0000-000000000040',
    };
    const refResuming = {
      channel: 'web' as const,
      chat: 'web',
      thread: '00000000-0000-0000-0000-000000000041',
    };
    await store.create(refSuspending, 'operator', 'jon');
    await store.patch(`web:${refSuspending.thread}`, {
      sandbox: 'actor-suspending',
      sandboxState: 'suspended',
    });
    await store.create(refResuming, 'operator', 'jon');
    await store.patch(`web:${refResuming.thread}`, {
      sandbox: 'actor-resuming',
      sandboxState: 'active',
    });
    substrate.actors.set('actor-suspending', {
      metadata: { atespace: 'crew', name: 'actor-suspending', uid: 'u1' },
      workerSelector: { 'ate.dev/worker-pool': 'crew' },
      state: ACTOR_STATE.SUSPENDING,
    });
    substrate.actors.set('actor-resuming', {
      metadata: { atespace: 'crew', name: 'actor-resuming', uid: 'u2' },
      workerSelector: { 'ate.dev/worker-pool': 'crew' },
      state: ACTOR_STATE.RESUMING,
    });

    const executor = new SubstrateExecutor({
      substrate,
      substrateConfig: SUBSTRATE,
      kube: { namespace: 'mate' } as Kube,
      config: SANDBOX_CONFIG,
      image: async () => 'ghcr.io/jonpulsifer/mate-sandbox:latest',
      log: new RecordingLog(),
      clock: new FakeClock(1_000),
      threadStore: store,
      openTunnel: async (opts) => fakeStream(opts.init.epoch),
    });
    await executor.start();
    substrate.actors.set('actor-suspending', {
      ...substrate.actors.get('actor-suspending')!,
      state: ACTOR_STATE.SUSPENDING,
    });
    substrate.actors.set('actor-resuming', {
      ...substrate.actors.get('actor-resuming')!,
      state: ACTOR_STATE.RESUMING,
    });

    const t1 = executor.thread(
      refSuspending,
      { onSandbox() {}, onSandboxGone() {} },
      makeProfile('mate-sandbox'),
    );
    const l1 = t1.beginTurn({
      onEvent() {},
      signal: new AbortController().signal,
    });
    await t1.env.exec('echo one', {}, BACKGROUND_CONTEXT);
    expect((await l1.finish()).sandbox).toBe('actor-suspending');

    const t2 = executor.thread(
      refResuming,
      { onSandbox() {}, onSandboxGone() {} },
      makeProfile('mate-sandbox'),
    );
    const l2 = t2.beginTurn({
      onEvent() {},
      signal: new AbortController().signal,
    });
    await t2.env.exec('echo two', {}, BACKGROUND_CONTEXT);
    expect((await l2.finish()).sandbox).toBe('actor-resuming');
    expect(substrate.actors.size).toBe(2);
    await executor.shutdown();
  });

  test('serializes concurrent pressure evictions across multiple idle actors', async () => {
    const substrate = new FakeSubstrateClient();
    const clock = new FakeClock(1000);
    const executor = new SubstrateExecutor({
      substrate,
      clock,
      substrateConfig: SUBSTRATE,
      kube: { namespace: 'mate' } as Kube,
      config: SANDBOX_CONFIG,
      image: async () => 'ghcr.io/jonpulsifer/mate-sandbox:latest',
      log: new RecordingLog(),
      openTunnel: async (opts) => fakeStream(opts.init.epoch),
    });
    await executor.start();
    const ref = (n: number) => ({
      channel: 'web' as const,
      chat: 'web',
      thread: `00000000-0000-0000-0000-00000000005${n}`,
    });
    const run = async (n: number) => {
      const thread = executor.thread(
        ref(n),
        { onSandbox() {}, onSandboxGone() {} },
        makeProfile('mate-sandbox'),
      );
      const lease = thread.beginTurn({
        onEvent() {},
        signal: new AbortController().signal,
      });
      await thread.env.exec('echo ok', {}, BACKGROUND_CONTEXT);
      return lease.finish();
    };
    const idle1 = (await run(1)).sandbox!;
    const idle2 = (await run(2)).sandbox!;
    const origResume = substrate.resumeActor.bind(substrate);
    substrate.resumeActor = async (space, name) => {
      const running = [...substrate.actors.values()].filter(
        (a) => a.state === ACTOR_STATE.RUNNING,
      ).length;
      if (running >= 2) {
        throw new SubstrateApiError(
          GRPC_STATUS.RESOURCE_EXHAUSTED,
          'no worker has room for the actor',
        );
      }
      return origResume(space, name);
    };
    const [r3, r4] = await Promise.all([run(3), run(4)]);
    expect(r3.sandbox).toBeDefined();
    expect(r4.sandbox).toBeDefined();
    expect(substrate.actors.get(idle1)?.state).toBe(ACTOR_STATE.SUSPENDED);
    expect(substrate.actors.get(idle2)?.state).toBe(ACTOR_STATE.SUSPENDED);
    expect(substrate.suspendCalls.filter((c) => c.name === idle1)).toHaveLength(
      1,
    );
    expect(substrate.suspendCalls.filter((c) => c.name === idle2)).toHaveLength(
      1,
    );
    await executor.shutdown();
  });

  test('reclaims the oldest idle actor under pressure and preserves quiet snapshots', async () => {
    const substrate = new FakeSubstrateClient();
    const clock = new FakeClock(1000);
    let wake = false;
    const executor = new SubstrateExecutor({
      substrate,
      clock,
      pendingWake: async () => wake,
      substrateConfig: SUBSTRATE,
      kube: { namespace: 'mate' } as Kube,
      config: SANDBOX_CONFIG,
      image: async () => 'ghcr.io/jonpulsifer/mate-sandbox:latest',
      clusterName: 'offsite',
      log: new RecordingLog(),
      openTunnel: async (opts) => fakeStream(opts.init.epoch),
    });
    await executor.start();
    const ref = (n: number) => ({
      channel: 'web' as const,
      chat: 'web',
      thread: `00000000-0000-0000-0000-00000000000${n}`,
    });
    const run = async (n: number) => {
      const thread = executor.thread(
        ref(n),
        { onSandbox() {}, onSandboxGone() {} },
        makeProfile('mate-sandbox'),
      );
      const lease = thread.beginTurn({
        onEvent() {},
        signal: new AbortController().signal,
      });
      expect(
        (await thread.env.exec('echo ok', {}, BACKGROUND_CONTEXT)).ok,
      ).toBe(true);
      return lease;
    };
    const first = (await (await run(1)).finish()).sandbox!;
    const second = (await (await run(2)).finish()).sandbox!;
    const resume = substrate.resumeActor.bind(substrate);
    substrate.resumeActor = async (space, name) => {
      if (substrate.actors.get(first)?.state === ACTOR_STATE.RUNNING)
        throw new SubstrateApiError(8, 'no worker has room for the actor');
      return resume(space, name);
    };
    const third = await run(3);
    expect(substrate.actors.get(first)?.state).toBe(ACTOR_STATE.SUSPENDED);
    await executor.release(ref(1), 'quiet');
    expect(substrate.actors.has(first)).toBe(true);
    await clock.advance(419999);
    expect(substrate.actors.get(second)?.state).toBe(ACTOR_STATE.RUNNING);
    await clock.advance(1);
    expect(substrate.actors.get(second)?.state).toBe(ACTOR_STATE.SUSPENDED);
    expect(
      [...substrate.actors.values()].filter(
        (a) => a.state === ACTOR_STATE.RUNNING,
      ),
    ).toHaveLength(1);
    wake = true;
    const last = (await third.finish()).sandbox!;
    await clock.advance(0);
    expect(substrate.actors.get(last)?.state).toBe(ACTOR_STATE.SUSPENDED);
    expect((await (await run(1)).finish()).sandbox).toBe(first);
    await clock.advance(0);
    wake = false;
    const active = await run(2);
    await active.finish();
    const gate = Promise.withResolvers<void>();
    const suspend = substrate.suspendActor.bind(substrate);
    substrate.suspendActor = async (space, name) => {
      await gate.promise;
      return suspend(space, name);
    };
    await clock.advance(420000);
    const next = run(2);
    await clock.advance(0);
    gate.resolve();
    expect((await (await next).finish()).sandbox).toBe(second);
    expect(substrate.actors.get(second)?.state).toBe(ACTOR_STATE.RUNNING);
    await executor.shutdown();
  });
  test('manages full actor lifecycle: create, suspend, resume, delete with unique names', async () => {
    const substrate = new FakeSubstrateClient();
    const store = new MemoryThreadStore();
    const ref = {
      channel: 'web' as const,
      chat: 'web',
      thread: '00000000-0000-0000-0000-000000000001',
    };
    await store.create(ref, 'operator', 'jon');
    const executor = new SubstrateExecutor({
      substrate,
      substrateConfig: SUBSTRATE,
      kube: { namespace: 'mate' } as Kube,
      config: SANDBOX_CONFIG,
      image: async () => 'ghcr.io/jonpulsifer/mate-sandbox:latest',
      clusterName: 'offsite',
      log: new RecordingLog(),
      clock: new FakeClock(1_000),
      threadStore: store,
      openTunnel: async (opts) => fakeStream(opts.init.epoch),
    });

    await executor.start();
    expect(substrate.atespaces.has('crew')).toBe(true);

    const profile = makeProfile('mate-sandbox');
    const threadExec = executor.thread(
      ref,
      {
        onSandbox() {},
        onSandboxGone() {},
      },
      profile,
    );
    const lease1 = threadExec.beginTurn({
      onEvent() {},
      signal: new AbortController().signal,
    });
    const res1 = await threadExec.env.exec('echo ok', {}, BACKGROUND_CONTEXT);
    expect(res1.ok).toBe(true);
    const sum1 = await lease1.finish();
    expect(sum1.source).toBe('fresh');
    const firstActor = sum1.sandbox!;
    expect(firstActor).toMatch(
      /^crew-web-00000000-0000-0000-0000-000000000001-[0-9a-f]{8}$/,
    );

    const suspended = await executor.suspend(ref);
    expect(suspended).toBe('suspended');
    expect(substrate.actors.get(firstActor)?.state).toBe(ACTOR_STATE.SUSPENDED);

    const inv = await executor.inventory();
    expect(inv).toHaveLength(1);
    expect(inv[0]?.operatingMode).toBe('Suspended');

    const lease2 = threadExec.beginTurn({
      onEvent() {},
      signal: new AbortController().signal,
    });
    const res2 = await threadExec.env.exec(
      'echo again',
      {},
      BACKGROUND_CONTEXT,
    );
    expect(res2.ok).toBe(true);
    const sum2 = await lease2.finish();
    expect(sum2.source).toBe('reused');
    expect(sum2.sandbox).toBe(firstActor);

    await expect(executor.captureSnapshot(ref)).rejects.toThrow(SnapshotError);

    await executor.release(ref, 'archived');
    expect(substrate.deleted).toEqual([firstActor]);

    const threadExec2 = executor.thread(
      ref,
      { onSandbox() {}, onSandboxGone() {} },
      profile,
    );
    const lease3 = threadExec2.beginTurn({
      onEvent() {},
      signal: new AbortController().signal,
    });
    await threadExec2.env.exec('echo new', {}, BACKGROUND_CONTEXT);
    const sum3 = await lease3.finish();
    expect(sum3.sandbox).not.toBe(firstActor);

    await executor.shutdown();
  });

  test('rebuilds a suspended actor when snapshotSandboxClass differs from runtime', async () => {
    const substrate = new FakeSubstrateClient();
    const store = new MemoryThreadStore();
    const ref = {
      channel: 'web' as const,
      chat: 'web',
      thread: '00000000-0000-0000-0000-000000000060',
    };
    await store.create(ref, 'operator', 'jon');
    await store.patch(`web:${ref.thread}`, {
      sandbox: 'old-gvisor-actor',
      sandboxState: 'suspended',
    });
    substrate.actors.set('old-gvisor-actor', {
      metadata: { atespace: 'crew', name: 'old-gvisor-actor', uid: 'u-old' },
      workerSelector: { 'ate.dev/worker-pool': 'crew' },
      state: ACTOR_STATE.SUSPENDED,
      snapshotSandboxClass: 'gvisor',
    });
    const microvmCfg: SubstrateConfig = {
      ...SUBSTRATE,
      sandboxClass: 'microvm',
    };
    const executor = new SubstrateExecutor({
      substrate,
      substrateConfig: microvmCfg,
      kube: { namespace: 'mate' } as Kube,
      config: { ...SANDBOX_CONFIG, substrate: microvmCfg },
      image: async () => 'ghcr.io/jonpulsifer/mate-sandbox:latest',
      log: new RecordingLog(),
      clock: new FakeClock(1_000),
      threadStore: store,
      openTunnel: async (opts) => fakeStream(opts.init.epoch),
    });
    await executor.start();

    const resumedNames: string[] = [];
    const origResume = substrate.resumeActor.bind(substrate);
    substrate.resumeActor = async (space, name) => {
      resumedNames.push(name);
      return origResume(space, name);
    };

    const thread = executor.thread(
      ref,
      { onSandbox() {}, onSandboxGone() {} },
      makeProfile('mate-sandbox'),
    );
    const lease = thread.beginTurn({
      onEvent() {},
      signal: new AbortController().signal,
    });
    await thread.env.exec('echo rebuilt', {}, BACKGROUND_CONTEXT);
    const summary = await lease.finish();
    expect(summary.sandbox).not.toBe('old-gvisor-actor');
    expect(resumedNames).not.toContain('old-gvisor-actor');
    expect(substrate.deleted).toContain('old-gvisor-actor');
    await executor.shutdown();
  });

  test('preserves a microvm snapshot in crew-heavy when default class is gvisor', async () => {
    const substrate = new FakeSubstrateClient();
    const store = new MemoryThreadStore();
    const ref = {
      channel: 'web' as const,
      chat: 'web',
      thread: '00000000-0000-0000-0000-000000000061',
    };
    await store.create(ref, 'operator', 'jon');
    await store.patch(`web:${ref.thread}`, {
      sandbox: 'heavy-microvm-actor',
      sandboxState: 'suspended',
    });
    substrate.actors.set('heavy-microvm-actor', {
      metadata: {
        atespace: 'crew',
        name: 'heavy-microvm-actor',
        uid: 'u-heavy',
      },
      workerSelector: { 'ate.dev/worker-pool': 'crew-heavy' },
      state: ACTOR_STATE.SUSPENDED,
      snapshotSandboxClass: 'microvm',
    });
    const hybridCfg: SubstrateConfig = {
      ...SUBSTRATE,
      sandboxClass: 'gvisor',
      heavyWorkerPool: 'crew-heavy',
      poolShapes: {
        'crew-heavy': {
          cpuLimit: '2',
          memoryLimit: '4Gi',
          sandboxClass: 'microvm',
        },
      },
    };
    const executor = new SubstrateExecutor({
      substrate,
      substrateConfig: hybridCfg,
      kube: { namespace: 'mate' } as Kube,
      config: { ...SANDBOX_CONFIG, substrate: hybridCfg },
      image: async () => 'ghcr.io/jonpulsifer/mate-sandbox:latest',
      log: new RecordingLog(),
      clock: new FakeClock(1_000),
      threadStore: store,
      openTunnel: async (opts) => fakeStream(opts.init.epoch),
    });
    await executor.start();

    const heavyProfile: Profile = {
      ...makeProfile('mate-sandbox'),
      sandbox: { network: 'mate-sandbox', spares: false, pool: 'heavy' },
    };
    const thread = executor.thread(
      ref,
      { onSandbox() {}, onSandboxGone() {} },
      heavyProfile,
    );
    const lease = thread.beginTurn({
      onEvent() {},
      signal: new AbortController().signal,
    });
    await thread.env.exec('echo heavy-ok', {}, BACKGROUND_CONTEXT);
    const summary = await lease.finish();
    expect(summary.sandbox).toBe('heavy-microvm-actor');
    expect(substrate.deleted).not.toContain('heavy-microvm-actor');
    const inv = await executor.inventory();
    expect(inv[0]?.runtime).toBe('microvm');
    await executor.shutdown();
  });
});
