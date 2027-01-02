import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ThreadRef, threadKey } from '../src/channel.ts';
import type { SandboxConfig } from '../src/config.ts';
import { Kube } from '../src/kube.ts';
import {
  AGENT_HOME,
  type MintStep,
  type SandboxGoneReason,
  type ThreadExecutorHooks,
  WORKSPACE,
} from '../src/lease.ts';
import {
  SANDBOX_RELEASED,
  SANDBOX_SNAPSHOTTED,
  SANDBOX_SUSPENDED,
} from '../src/notices.ts';
import { EPHEMERAL_PVC_LABEL, workerTemplate } from '../src/sandbox-shape.ts';
import { SnapshotError } from '../src/sandbox-types.ts';
import {
  ArchiveTooLargeError,
  captureWorkspaceArchive,
  detectArchiveCodec,
  EXCLUDED_CACHE_PATHS,
  EXCLUDED_CREDENTIAL_PATHS,
  inspectGitState,
  restoreWorkspaceArchive,
} from '../src/snapshot-archive.ts';
import {
  MemorySnapshotObjectStore,
  MemorySnapshotStore,
  PostgresSnapshotStore,
  S3SnapshotObjectStore,
  type SnapshotRecord,
} from '../src/snapshot-store.ts';
import {
  MemoryThreadStore,
  migrateThreads,
  PostgresThreadStore,
} from '../src/store.ts';
import { SANDBOX_CONFIG, SANDBOX_IMAGE, tempDir } from './crew-support.ts';
import { withDatabase } from './db.ts';
import { FakeKube } from './fakeapi.ts';
import { FIXTURE_PROFILES as PROFILES } from './fixtures-profiles.ts';
import { FakeClock, RecordingLog } from './support.ts';

const OPERATOR = PROFILES.get('operator')!;
const INVESTIGATOR = PROFILES.get('investigator')!;

const WEB_THREAD: ThreadRef = {
  channel: 'web',
  chat: 'web',
  thread: '11111111-1111-4111-8111-111111111111',
};

const SECOND_THREAD: ThreadRef = {
  channel: 'web',
  chat: 'web',
  thread: '22222222-2222-4222-8222-222222222222',
};

class Hooks implements ThreadExecutorHooks {
  readonly events: string[] = [];
  onSandbox(name: string): void {
    this.events.push(`sandbox:${name}`);
  }
  onSandboxSuspended(name: string | null, snapshotId?: string | null): void {
    this.events.push(`suspended:${name ?? 'none'}:${snapshotId ?? 'none'}`);
  }
  onSandboxGone(reason: SandboxGoneReason): void {
    this.events.push(`gone:${reason}`);
  }
}

function makeSampleRecord(over: Partial<SnapshotRecord> = {}): SnapshotRecord {
  return {
    id: over.id ?? crypto.randomUUID(),
    threadKey: over.threadKey ?? threadKey(WEB_THREAD),
    kind: over.kind ?? 'cold',
    trigger: over.trigger ?? 'quiet',
    label: over.label ?? null,
    sandboxName: over.sandboxName ?? 'crew-web-111',
    s3Key: over.s3Key ?? 'threads/web/snap-1.tar.zst',
    sizeBytes: over.sizeBytes ?? 1024,
    sha256: over.sha256 ?? 'ab'.repeat(32),
    codec: over.codec ?? 'tar.zst',
    gitBranch: over.gitBranch ?? 'main',
    gitSha: over.gitSha ?? '0123456789abcdef',
    gitDirty: over.gitDirty ?? false,
    shapeKey: over.shapeKey ?? 'shape123',
    createdAt: over.createdAt ?? 1_000,
    expiresAt: over.expiresAt === undefined ? 10_000 : over.expiresAt,
  };
}

function makeFakeWorkspaceExec(
  podRoot: string,
  capturedCommands: string[],
  codecOverride?: 'zstd' | 'gzip',
) {
  return async (
    command: string[],
    stdin: Uint8Array,
  ): Promise<{
    stdout?: Uint8Array | string;
    stderr?: string;
    ok?: boolean;
  }> => {
    const script = command[2] ?? '';
    capturedCommands.push(script);
    if (script.includes('rev-parse --abbrev-ref HEAD')) {
      return {
        stdout: 'feat/test\nabcdef1234567890\ndirty\n',
        ok: true,
      };
    }
    if (command[3] === 'mate-restore') {
      const wsDir = join(podRoot, 'workspace');
      const homeDir = join(podRoot, 'home', 'agent');
      rmSync(wsDir, { recursive: true, force: true });
      rmSync(homeDir, { recursive: true, force: true });
      mkdirSync(wsDir, { recursive: true });
      mkdirSync(homeDir, { recursive: true });
      const codec = detectArchiveCodec(stdin);
      const args =
        codec === 'tar.zst'
          ? ['tar', '--zstd', '-C', podRoot, '-xf', '-']
          : ['tar', '-z', '-C', podRoot, '-xf', '-'];
      const proc = Bun.spawn(args, { stdin, stdout: 'pipe', stderr: 'pipe' });
      const [exit, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stderr).text(),
      ]);
      for (const rel of EXCLUDED_CREDENTIAL_PATHS) {
        if (!rel.includes('*')) {
          rmSync(join(podRoot, rel), { recursive: true, force: true });
        }
      }
      return { ok: exit === 0, stderr };
    }
    if (script.includes('tar -C /')) {
      const useZstd =
        codecOverride === 'zstd' ||
        (codecOverride !== 'gzip' && Boolean(Bun.which('zstd')));
      const excludes = [...EXCLUDED_CREDENTIAL_PATHS, ...EXCLUDED_CACHE_PATHS]
        .filter((p) => !p.includes('*'))
        .map((p) => `--exclude=${p}`);
      const tarArgs = [
        'tar',
        '-C',
        podRoot,
        ...excludes,
        '--exclude=home/agent/.mate-hands*',
        '--exclude=home/agent/.cache/chromium*',
        ...(useZstd ? ['--zstd'] : ['-z']),
        '-cf',
        '-',
        'home/agent',
        'workspace',
      ];
      const proc = Bun.spawn(tarArgs, { stdout: 'pipe', stderr: 'pipe' });
      const [out, stderr, exit] = await Promise.all([
        new Response(proc.stdout).bytes(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      return { stdout: new Uint8Array(out), stderr, ok: exit === 0 };
    }
    return { ok: true };
  };
}

describe('snapshot store', () => {
  test('MemorySnapshotStore tracks checkpoints, cold caps, expiration, and stats', async () => {
    const store = new MemorySnapshotStore();
    const key = threadKey(WEB_THREAD);
    await store.insert(
      makeSampleRecord({
        id: 'cold-1',
        threadKey: key,
        kind: 'cold',
        createdAt: 100,
        expiresAt: 500,
        sizeBytes: 100,
      }),
    );
    await store.insert(
      makeSampleRecord({
        id: 'cp-1',
        threadKey: key,
        kind: 'checkpoint',
        trigger: 'manual',
        label: 'before migration',
        createdAt: 200,
        expiresAt: 10_000,
        sizeBytes: 250,
      }),
    );
    await store.insert(
      makeSampleRecord({
        id: 'cold-2',
        threadKey: key,
        kind: 'cold',
        createdAt: 300,
        expiresAt: 10_000,
        sizeBytes: 150,
      }),
    );
    expect((await store.listForThread(key)).map((r) => r.id)).toEqual([
      'cold-2',
      'cp-1',
      'cold-1',
    ]);
    expect((await store.latestForThread(key))?.id).toBe('cold-2');
    expect(await store.stats()).toEqual({ count: 3, totalBytes: 500 });
    expect((await store.excessForThread(key, 1)).map((r) => r.id)).toEqual([
      'cold-1',
    ]);
    expect((await store.expiredBefore(600, 10)).map((r) => r.id)).toEqual([
      'cold-1',
    ]);
    expect((await store.delete('cold-1'))?.id).toBe('cold-1');
    expect(await store.get('cold-1')).toBeUndefined();
    expect((await store.deleteForThread(key)).map((r) => r.id)).toEqual([
      'cold-2',
      'cp-1',
    ]);
    expect(await store.stats()).toEqual({ count: 0, totalBytes: 0 });
  });
});

describe('PostgresSnapshotStore', () => {
  const database = withDatabase();

  test('migrates v29, persists metadata, and cascades on thread delete', async () => {
    const { sql } = database();
    await migrateThreads(sql);
    const threads = new PostgresThreadStore(sql);
    const snapshots = new PostgresSnapshotStore(sql);
    const row = await threads.open(WEB_THREAD, 'operator', 'jo');
    expect(row.sandboxState).toBe('none');
    expect(row.activeSnapshotId).toBeNull();

    const cp = makeSampleRecord({
      id: 'pg-cp-1',
      threadKey: row.key,
      kind: 'checkpoint',
      trigger: 'manual',
      label: 'good state',
      sizeBytes: 4096,
      createdAt: 2000,
      expiresAt: 9000,
    });
    await snapshots.insert(cp);
    await threads.patch(row.key, {
      sandbox: null,
      sandboxState: 'snapshotted',
      activeSnapshotId: cp.id,
    });

    const updated = await threads.get(row.key);
    expect(updated?.sandboxState).toBe('snapshotted');
    expect(updated?.activeSnapshotId).toBe(cp.id);
    expect((await snapshots.listForThread(row.key)).map((r) => r.id)).toEqual([
      cp.id,
    ]);
    expect(await snapshots.stats()).toEqual({ count: 1, totalBytes: 4096 });

    await threads.delete(row.key);
    expect(await snapshots.listForThread(row.key)).toEqual([]);
  });

  test('persists a Team binding and leaves legacy snapshots unbound', async () => {
    const { sql } = database();
    const threads = new PostgresThreadStore(sql);
    const snapshots = new PostgresSnapshotStore(sql);
    const row = await threads.open(SECOND_THREAD, 'team_ops', 'jo');
    const legacy = makeSampleRecord({ threadKey: row.key });
    const bound = { ...legacy, id: 'bound', teamBinding: 'v1:operator:test' };
    await snapshots.insert(legacy);
    await snapshots.insert(bound);
    expect((await snapshots.get(legacy.id))?.teamBinding).toBeUndefined();
    expect((await snapshots.get(bound.id))?.teamBinding).toBe(
      bound.teamBinding,
    );
    await threads.delete(row.key);
  });
});

describe('S3SnapshotObjectStore', () => {
  test('uses path-style requests against Garage S3 and returns null on 404', async () => {
    const bucket = new Map<string, Uint8Array>();
    const methods: { method: string; path: string }[] = [];
    const srv = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        methods.push({ method: req.method, path: url.pathname });
        if (!url.pathname.startsWith('/crew-snapshots/')) {
          return new Response('bad bucket', { status: 400 });
        }
        const key = url.pathname.slice('/crew-snapshots/'.length);
        if (req.method === 'PUT') {
          bucket.set(key, new Uint8Array(await req.arrayBuffer()));
          return new Response('', { status: 200 });
        }
        if (req.method === 'HEAD') {
          const item = bucket.get(key);
          return item
            ? new Response('', {
                status: 200,
                headers: { 'content-length': String(item.byteLength) },
              })
            : new Response('', { status: 404 });
        }
        if (req.method === 'GET') {
          const item = bucket.get(key);
          return item
            ? new Response(new Uint8Array(item), { status: 200 })
            : new Response('', { status: 404 });
        }
        if (req.method === 'DELETE') {
          bucket.delete(key);
          return new Response('', { status: 204 });
        }
        return new Response('', { status: 405 });
      },
    });
    try {
      const store = new S3SnapshotObjectStore({
        endpoint: `http://127.0.0.1:${srv.port}`,
        bucket: 'crew-snapshots',
        region: 'garage',
        accessKeyId: 'ak',
        secretAccessKey: 'sk',
      });
      const payload = new Uint8Array([1, 2, 3, 4, 5]);
      await store.put('threads/web/a.tar.zst', payload);
      expect(await store.exists('threads/web/a.tar.zst')).toBe(true);
      expect(await store.get('threads/web/a.tar.zst')).toEqual(payload);
      expect(await store.get('threads/web/missing.tar.zst')).toBeNull();
      await store.delete('threads/web/a.tar.zst');
      expect(await store.exists('threads/web/a.tar.zst')).toBe(false);
      expect(methods.every((m) => m.path.startsWith('/crew-snapshots/'))).toBe(
        true,
      );
    } finally {
      srv.stop(true);
    }
  });
});

describe('snapshot archive round-trip & credential exclusion', () => {
  test('excludes credentials, verifies sha256, rejects oversized archives, and restores gzip cleanly', async () => {
    const podRoot = mkdtempSync(join(tmpdir(), 'mate-archive-test-'));
    try {
      mkdirSync(join(podRoot, 'workspace', 'src'), { recursive: true });
      mkdirSync(join(podRoot, 'home', 'agent', '.ssh'), { recursive: true });
      mkdirSync(join(podRoot, 'home', 'agent', '.kube'), { recursive: true });
      writeFileSync(
        join(podRoot, 'workspace', 'src', 'app.ts'),
        'export const x = 42;\n',
      );
      writeFileSync(join(podRoot, 'home', 'agent', 'notes.txt'), 'keep me\n');
      writeFileSync(
        join(podRoot, 'home', 'agent', '.github-token'),
        'ghs_SECRET\n',
      );
      writeFileSync(
        join(podRoot, 'home', 'agent', '.ssh', 'id_rsa'),
        'PRIVATE\n',
      );
      writeFileSync(
        join(podRoot, 'home', 'agent', '.kube', 'config'),
        'TOKEN\n',
      );

      const scripts: string[] = [];
      const fake = new FakeKube();
      fake.execHandler = makeFakeWorkspaceExec(podRoot, scripts, 'gzip');
      const kube = new Kube(fake.config());

      const captured = await captureWorkspaceArchive({
        kube,
        pod: 'pod-1',
        maxBytes: 1024 * 1024,
      });
      expect(captured.codec).toBe('tar.gz');
      expect(captured.sizeBytes).toBeGreaterThan(0);
      expect(captured.sha256).toBe(
        createHash('sha256').update(captured.bytes).digest('hex'),
      );
      expect(scripts[0]).toContain('--exclude=');
      expect(scripts[0]).toContain('home/agent/.github-token');
      expect(scripts[0]).toContain('home/agent/.kube');
      expect(scripts[0]).toContain('home/agent/.ssh');

      const git = await inspectGitState(kube, 'pod-1');
      expect(git).toEqual({
        gitBranch: 'feat/test',
        gitSha: 'abcdef1234567890',
        gitDirty: true,
      });

      writeFileSync(join(podRoot, 'workspace', 'src', 'app.ts'), 'corrupted\n');
      writeFileSync(join(podRoot, 'home', 'agent', 'extra.txt'), 'stale\n');

      await expect(
        restoreWorkspaceArchive({
          kube,
          pod: 'pod-1',
          bytes: captured.bytes,
          expectedSha256: '00'.repeat(32),
        }),
      ).rejects.toThrow('checksum mismatch');

      await restoreWorkspaceArchive({
        kube,
        pod: 'pod-1',
        bytes: captured.bytes,
        expectedSha256: captured.sha256,
        codec: captured.codec,
      });

      expect(
        readFileSync(join(podRoot, 'workspace', 'src', 'app.ts'), 'utf8'),
      ).toBe('export const x = 42;\n');
      expect(
        readFileSync(join(podRoot, 'home', 'agent', 'notes.txt'), 'utf8'),
      ).toBe('keep me\n');
      expect(existsSync(join(podRoot, 'home', 'agent', 'extra.txt'))).toBe(
        false,
      );
      expect(existsSync(join(podRoot, 'home', 'agent', '.github-token'))).toBe(
        false,
      );
      expect(existsSync(join(podRoot, 'home', 'agent', '.ssh'))).toBe(false);

      await expect(
        captureWorkspaceArchive({
          kube,
          pod: 'pod-1',
          maxBytes: 10,
        }),
      ).rejects.toBeInstanceOf(ArchiveTooLargeError);

      fake.stop();
    } finally {
      rmSync(podRoot, { recursive: true, force: true });
    }
  });

  test('excludes regenerable caches while preserving agent state and workspace source', async () => {
    const podRoot = mkdtempSync(join(tmpdir(), 'mate-cache-exclude-'));
    try {
      mkdirSync(join(podRoot, 'home', 'agent', '.cache', '.bun'), {
        recursive: true,
      });
      mkdirSync(join(podRoot, 'home', 'agent', '.bun', 'install', 'cache'), {
        recursive: true,
      });
      mkdirSync(join(podRoot, 'home', 'agent', '.local', 'state'), {
        recursive: true,
      });
      mkdirSync(join(podRoot, 'workspace', 'node_modules', '.bun'), {
        recursive: true,
      });
      mkdirSync(
        join(podRoot, 'workspace', 'apps', 'web', 'node_modules', 'pkg'),
        { recursive: true },
      );
      mkdirSync(join(podRoot, 'workspace', '.terraform', 'providers'), {
        recursive: true,
      });
      mkdirSync(join(podRoot, 'workspace', '.turbo', 'cache'), {
        recursive: true,
      });
      mkdirSync(join(podRoot, 'workspace', '.cache', 'bun'), {
        recursive: true,
      });
      mkdirSync(join(podRoot, 'workspace', 'apps', 'fml-derive-rs', 'target'), {
        recursive: true,
      });
      mkdirSync(join(podRoot, 'workspace', 'src'), { recursive: true });

      writeFileSync(
        join(podRoot, 'home', 'agent', '.cache', '.bun', 'blob'),
        'x'.repeat(2048),
      );
      writeFileSync(
        join(podRoot, 'home', 'agent', '.bun', 'install', 'cache', 'blob'),
        'x'.repeat(2048),
      );
      writeFileSync(
        join(podRoot, 'home', 'agent', '.local', 'state', 'history.json'),
        '{"ok":true}\n',
      );
      writeFileSync(
        join(podRoot, 'workspace', 'node_modules', '.bun', 'dep.js'),
        'x'.repeat(2048),
      );
      writeFileSync(
        join(
          podRoot,
          'workspace',
          'apps',
          'web',
          'node_modules',
          'pkg',
          'a.js',
        ),
        'x'.repeat(2048),
      );
      writeFileSync(
        join(podRoot, 'workspace', '.terraform', 'providers', 'tf'),
        'x'.repeat(2048),
      );
      writeFileSync(
        join(podRoot, 'workspace', '.turbo', 'cache', 'turbo'),
        'x'.repeat(2048),
      );
      writeFileSync(
        join(podRoot, 'workspace', '.cache', 'bun', 'pkg'),
        'x'.repeat(2048),
      );
      writeFileSync(
        join(
          podRoot,
          'workspace',
          'apps',
          'fml-derive-rs',
          'target',
          'debug.bin',
        ),
        'x'.repeat(2048),
      );
      writeFileSync(
        join(podRoot, 'workspace', 'src', 'main.ts'),
        'export {}\n',
      );

      const scripts: string[] = [];
      const fake = new FakeKube();
      fake.execHandler = makeFakeWorkspaceExec(podRoot, scripts, 'gzip');
      const kube = new Kube(fake.config());

      const captured = await captureWorkspaceArchive({
        kube,
        pod: 'pod-1',
        maxBytes: 1024 * 1024,
      });
      expect(scripts[0]).toContain("--exclude='home/agent/.cache'");
      expect(scripts[0]).toContain("--exclude='home/agent/.bun/install/cache'");
      expect(scripts[0]).toContain("--exclude='node_modules'");
      expect(scripts[0]).toContain("--exclude='.terraform'");
      expect(scripts[0]).toContain("--exclude='.turbo'");
      expect(scripts[0]).toContain("--exclude='workspace/.cache'");
      expect(scripts[0]).toContain(
        "--exclude='workspace/apps/fml-derive-rs/target'",
      );

      rmSync(join(podRoot, 'home', 'agent'), { recursive: true, force: true });
      rmSync(join(podRoot, 'workspace'), { recursive: true, force: true });
      await restoreWorkspaceArchive({
        kube,
        pod: 'pod-1',
        bytes: captured.bytes,
        expectedSha256: captured.sha256,
        codec: captured.codec,
      });

      expect(
        existsSync(
          join(podRoot, 'home', 'agent', '.local', 'state', 'history.json'),
        ),
      ).toBe(true);
      expect(existsSync(join(podRoot, 'workspace', 'src', 'main.ts'))).toBe(
        true,
      );
      expect(existsSync(join(podRoot, 'home', 'agent', '.cache', '.bun'))).toBe(
        false,
      );
      expect(
        existsSync(join(podRoot, 'home', 'agent', '.bun', 'install', 'cache')),
      ).toBe(false);
      expect(existsSync(join(podRoot, 'workspace', 'node_modules'))).toBe(
        false,
      );
      expect(
        existsSync(join(podRoot, 'workspace', 'apps', 'web', 'node_modules')),
      ).toBe(false);
      expect(existsSync(join(podRoot, 'workspace', '.terraform'))).toBe(false);
      expect(existsSync(join(podRoot, 'workspace', '.turbo'))).toBe(false);
      expect(existsSync(join(podRoot, 'workspace', '.cache'))).toBe(false);
      expect(
        existsSync(
          join(podRoot, 'workspace', 'apps', 'fml-derive-rs', 'target'),
        ),
      ).toBe(false);
      fake.stop();
    } finally {
      rmSync(podRoot, { recursive: true, force: true });
    }
  });
});

describe('workerTemplate PVC policy', () => {
  test('workerTemplate emits labeled PVCs for interactive profiles when storageClass is set', () => {
    const config: SandboxConfig = {
      ...SANDBOX_CONFIG,
      snapshots: {
        storageClass: 'local-path',
        homeSize: '2Gi',
        workspaceSize: '10Gi',
        suspendTimeoutMinutes: 15,
        maxSuspendMinutes: 60,
        retentionDays: 30,
        maxSnapshotsPerThread: 10,
        maxArchiveBytes: 1024 * 1024,
        s3: null,
      },
    };
    const interactive = workerTemplate({
      name: 'tmpl',
      namespace: 'mate',
      labels: { 'app.kubernetes.io/part-of': 'mate' },
      config,
      image: SANDBOX_IMAGE,
      profile: OPERATOR,
      shape: {
        runtime: 'runc',
        cpuRequest: '250m',
        cpuLimit: '2',
        memoryRequest: '512Mi',
        memoryLimit: '4Gi',
        scratchLimit: '20Gi',
      },
    });
    expect(interactive.spec.volumeClaimTemplatesPolicy).toBe('Disallowed');
    expect(interactive.spec.volumeClaimTemplates).toHaveLength(2);
    expect(
      (
        interactive.spec.volumeClaimTemplates as {
          metadata: { name: string; labels: Record<string, string> };
        }[]
      ).map((t) => [t.metadata.name, t.metadata.labels[EPHEMERAL_PVC_LABEL]]),
    ).toEqual([
      ['home', 'true'],
      ['workspace', 'true'],
    ]);
    expect(
      (interactive.spec.podTemplate.spec.volumes as unknown[]).length,
    ).toBe(1);
  });

  test('workerTemplate injects workspace Bun cache and splits RW vs RO Turborepo APIs by sandbox network', () => {
    const config: SandboxConfig = {
      ...SANDBOX_CONFIG,
      cache: {
        npmRegistry: 'http://mate-npm-cache.mate.svc.cluster.local:4873',
        turboApi: 'http://mate-turbo-cache.mate.svc.cluster.local:3000',
        turboReadOnlyApi:
          'http://mate-turbo-cache-ro.mate.svc.cluster.local:3001',
        turboTeam: 'infra',
        turboToken: 'crew-local',
        testDatabaseUrl:
          'postgres://postgres:postgres@mate-test-db.mate.svc.cluster.local:5432/spindrift',
      },
    };
    const shape = {
      runtime: 'runc',
      cpuRequest: '250m',
      cpuLimit: '2',
      memoryRequest: '512Mi',
      memoryLimit: '4Gi',
      scratchLimit: '20Gi',
    };
    const envMap = (tmpl: ReturnType<typeof workerTemplate>) => {
      const container = (
        tmpl.spec!.podTemplate.spec.containers as {
          env: { name: string; value?: string }[];
        }[]
      )[0]!;
      return Object.fromEntries(container.env.map((e) => [e.name, e.value]));
    };

    const opEnv = envMap(
      workerTemplate({
        name: 'op',
        namespace: 'mate',
        labels: { 'app.kubernetes.io/part-of': 'mate' },
        config,
        image: SANDBOX_IMAGE,
        profile: OPERATOR,
        shape,
      }),
    );
    expect(opEnv.BUN_INSTALL_CACHE_DIR).toBe('/workspace/.cache/bun');
    expect(opEnv.NPM_CONFIG_REGISTRY).toBe(
      'http://mate-npm-cache.mate.svc.cluster.local:4873',
    );
    expect(opEnv.TURBO_API).toBe(
      'http://mate-turbo-cache.mate.svc.cluster.local:3000',
    );
    expect(opEnv.DATABASE_URL).toBe(
      'postgres://postgres:postgres@mate-test-db.mate.svc.cluster.local:5432/spindrift',
    );
    expect(opEnv.MATE_TEST_DATABASE_URL).toBe(opEnv.DATABASE_URL);
    expect(opEnv.PI_STORE_TEST_DATABASE_URL).toBe(opEnv.DATABASE_URL);

    const invEnv = envMap(
      workerTemplate({
        name: 'inv',
        namespace: 'mate',
        labels: { 'app.kubernetes.io/part-of': 'mate' },
        config,
        image: SANDBOX_IMAGE,
        profile: INVESTIGATOR,
        shape,
      }),
    );
    expect(invEnv.TURBO_API).toBe(
      'http://mate-turbo-cache-ro.mate.svc.cluster.local:3001',
    );
    expect(invEnv.NPM_CONFIG_REGISTRY).toBe(opEnv.NPM_CONFIG_REGISTRY);
  });
});

describe('notice constants', () => {
  test('keeps distinct idle notices for release, suspend, and S3 snapshot', () => {
    expect(SANDBOX_SUSPENDED).not.toBe(SANDBOX_RELEASED);
    expect(SANDBOX_SNAPSHOTTED).not.toBe(SANDBOX_RELEASED);
  });
});
