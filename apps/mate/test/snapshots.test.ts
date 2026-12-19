import { afterEach, describe, expect, test } from 'bun:test';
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
import { composePersonalChat, type Profile } from '../src/profiles.ts';
import type { ThreadExecutorImpl } from '../src/sandbox-lease.ts';
import { EPHEMERAL_PVC_LABEL, workerTemplate } from '../src/sandbox-shape.ts';
import {
  KubeExecutor,
  SnapshotError,
  SUSPENDED_AT_ANNOTATION,
  sandboxName,
} from '../src/sandboxes.ts';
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
import { ChatTargets } from '../src/team-chat.ts';
import { withDatabase } from './db.ts';
import {
  cleanUp,
  GUILD,
  INVESTIGATOR,
  OPERATOR,
  RecordingExecutorInstruments,
  rig,
  SANDBOX_CONFIG,
  SANDBOX_IMAGE,
  SCHEDULED_OPERATOR,
  tempDir,
} from './executor-support.ts';
import { FakeKube } from './fakeapi.ts';
import { FIXTURE_PROFILES as PROFILES } from './fixtures-profiles.ts';
import { FakeClock, RecordingLog } from './support.ts';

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

describe('Team workspace recovery', () => {
  afterEach(cleanUp);
  const key = threadKey(WEB_THREAD);
  const replacement = { ...OPERATOR, id: 'relief' };

  function workspaces() {
    const targets = new ChatTargets();
    const publish = (coordinator: Profile) => {
      targets.sync(new Map(PROFILES).set(coordinator.id, coordinator), [
        {
          id: 'ops',
          name: 'Operations',
          description: '',
          members: [],
          delegationFlow: '',
          coordinator: coordinator.id,
        },
      ]);
      return targets.profiles.get('team_ops')!;
    };
    const snapshots = new MemorySnapshotStore();
    const objects = new MemorySnapshotObjectStore();
    const threads = new MemoryThreadStore();
    const { executor, another, fake } = rig({
      deps: {
        profiles: targets.profiles,
        snapshots,
        objects,
        threadStore: threads,
      },
    });
    const restores: string[] = [];
    fake.execHandler = (command, stdin) => {
      if (command[3] === 'mate-restore')
        restores.push(new TextDecoder().decode(stdin));
      return {
        stdout: command[2]?.includes('tar -C /') ? 'saved workspace' : '',
      };
    };
    const acquire = (profile: Profile, exec = executor) =>
      (
        exec.thread(WEB_THREAD, new Hooks(), profile) as ThreadExecutorImpl
      ).acquire(() => {});
    return {
      targets,
      publish,
      snapshots,
      objects,
      threads,
      executor,
      another,
      fake,
      restores,
      acquire,
    };
  }

  for (const [change, updated] of [
    ['coordinator', replacement],
    [
      'permissions',
      { ...OPERATOR, grants: { ...OPERATOR.grants, ssh: false } },
    ],
    [
      'repository policy',
      { ...OPERATOR, githubPolicy: { mode: 'none', repos: [] } },
    ],
    [
      'workspace',
      {
        ...OPERATOR,
        workspace: { key: 'new', repositories: [], skills: [], setup: '' },
      },
    ],
  ] satisfies [string, Profile][]) {
    test(`a change of ${change} blocks manual and automatic Team recovery`, async () => {
      const r = workspaces();
      const original = r.publish(OPERATOR);
      await r.threads.open(WEB_THREAD, original.id);
      const first = await r.acquire(original);
      const checkpoint = await r.executor.captureSnapshot(WEB_THREAD);
      expect(checkpoint.teamBinding).toBeTruthy();
      const next = r.publish(updated);
      await expect(
        r.executor.restoreSnapshot(WEB_THREAD, checkpoint.id),
      ).rejects.toThrow('Team coordinator');
      expect(r.fake.deletedClaimUids).toEqual([]);
      expect((await r.threads.get(key))?.activeSnapshotId).toBeNull();

      const detached = r.another();
      await detached.release(WEB_THREAD, 'quiet');
      const pinned = (await r.threads.get(key))!.activeSnapshotId!;
      expect((await r.snapshots.get(pinned))?.teamBinding).toBe(
        checkpoint.teamBinding,
      );
      expect((await r.acquire(next, detached)).claim.uid).not.toBe(
        first.claim.uid,
      );
      expect(r.restores).toEqual([]);
      await expect(
        detached.restoreSnapshot(WEB_THREAD, pinned),
      ).rejects.toThrow('Team coordinator');
      expect(r.fake.deletedClaimUids).toEqual([first.claim.uid]);
    });
  }

  test('rechecks live claims under the same coordinator and rejects legacy claims', async () => {
    const r = workspaces();
    const team = r.publish(OPERATOR);
    const first = await r.acquire(team);
    expect((await r.acquire(team)).claim.uid).toBe(first.claim.uid);
    const narrowed = r.publish({
      ...OPERATOR,
      tools: { ...OPERATOR.tools, base: ['read'] },
    });
    const second = await r.acquire(narrowed);
    expect(second.claim.uid).not.toBe(first.claim.uid);
    const meta = r.fake.claims.get(second.claim.name)!.metadata as {
      annotations?: unknown;
    };
    delete meta.annotations;
    await expect(r.executor.captureSnapshot(WEB_THREAD)).rejects.toThrow(
      'unbound Team',
    );
    expect((await r.acquire(narrowed)).claim.uid).not.toBe(second.claim.uid);
  });

  test('unbound snapshots cannot bypass an unpublished or current Team', async () => {
    const r = workspaces();
    const team = r.publish(OPERATOR);
    await r.threads.open(WEB_THREAD, team.id);
    await r.acquire(team);
    const snapshot = await r.executor.captureSnapshot(WEB_THREAD);
    await r.executor.restoreSnapshot(WEB_THREAD, snapshot.id);
    await r.snapshots.insert({ ...snapshot, teamBinding: undefined });
    r.targets.sync(PROFILES, []);
    await expect(
      r.executor.restoreSnapshot(WEB_THREAD, snapshot.id),
    ).rejects.toThrow('Team coordinator');
    await r.acquire(r.publish(OPERATOR), r.another({ objects: undefined }));
    expect(r.restores).toEqual([]);
  });

  test('rechecks a selected archive immediately before unpacking it', async () => {
    const r = workspaces();
    const team = r.publish(OPERATOR);
    await r.threads.open(WEB_THREAD, team.id);
    await r.acquire(team);
    await r.executor.release(WEB_THREAD, 'quiet');
    const get = r.objects.get.bind(r.objects);
    r.objects.get = async (key) => {
      r.publish(replacement);
      return get(key);
    };
    await expect(r.acquire(team)).rejects.toThrow('Team coordinator');
    expect(r.fake.claims.size).toBe(0);
    expect(r.restores).toEqual([]);
  });

  test('a new coordinator cannot join an in-flight acquisition for the previous turn', async () => {
    const r = workspaces();
    const old = r.acquire(r.publish(OPERATOR));
    const current = r.acquire(r.publish(replacement));
    expect((await current).claim.uid).not.toBe((await old).claim.uid);
  });

  test('matching Teams, Personal chat and named Agents can select and restore snapshots', async () => {
    for (const kind of ['team', 'personal', 'named']) {
      const r = workspaces();
      const team = r.publish(OPERATOR);
      const personal = composePersonalChat(
        { ...OPERATOR, id: 'personal', personalChat: true },
        OPERATOR,
      );
      r.targets.profiles.set(personal.id, personal);
      const profile =
        kind === 'team' ? team : kind === 'personal' ? personal : OPERATOR;
      await r.threads.open(WEB_THREAD, profile.id);
      await r.acquire(profile);
      const checkpoint = await r.executor.captureSnapshot(WEB_THREAD);
      expect(Boolean(checkpoint.teamBinding)).toBe(kind === 'team');
      await r.executor.restoreSnapshot(WEB_THREAD, checkpoint.id);
      await r.acquire(profile, r.another());
      expect(r.restores).toEqual(['saved workspace']);
    }
  });
});

describe('workerTemplate PVC policy and KubeExecutor two-tier lifecycle', () => {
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
    ).toBe(0);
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

  test('Tier 1 suspend on idle/preempt, resume preserves UID & skips git refresh, and Tier 1->2 archives', async () => {
    const clock = new FakeClock(1_000_000);
    const root = tempDir('snap-tier1');
    const podRoot = join(root, 'podfs');
    mkdirSync(join(podRoot, 'workspace'), { recursive: true });
    mkdirSync(join(podRoot, 'home', 'agent'), { recursive: true });
    writeFileSync(join(podRoot, 'workspace', 'work.txt'), 'uncommitted');

    const fake = new FakeKube();
    const scripts: string[] = [];
    fake.execHandler = makeFakeWorkspaceExec(podRoot, scripts, 'gzip');
    const snapshots = new MemorySnapshotStore();
    const objects = new MemorySnapshotObjectStore();
    const threads = new MemoryThreadStore(clock);
    const metrics = new RecordingExecutorInstruments();
    let cap: number | null = 1;

    const config: SandboxConfig = {
      ...SANDBOX_CONFIG,
      snapshots: {
        storageClass: 'local-path',
        homeSize: '2Gi',
        workspaceSize: '10Gi',
        suspendTimeoutMinutes: 15,
        maxSuspendMinutes: 60,
        retentionDays: 30,
        maxSnapshotsPerThread: 2,
        maxArchiveBytes: 10 * 1024 * 1024,
        s3: null,
      },
    };

    const checkpoints: string[] = [];
    const exec = new KubeExecutor(
      {
        profiles: PROFILES,
        kube: new Kube(fake.config()),
        config,
        image: async () => SANDBOX_IMAGE,
        guildId: GUILD,
        capacity: () => cap,
        log: new RecordingLog(),
        clock,
        metrics,
        snapshots,
        objects,
        threadStore: threads,
        checkpoint: async (_, text) => {
          checkpoints.push(text);
        },
      },
      { workspace: WORKSPACE, home: AGENT_HOME, expectHome: null },
    );

    try {
      await threads.open(WEB_THREAD, OPERATOR.id, 'jo');
      await threads.open(SECOND_THREAD, OPERATOR.id, 'jo');
      const h1 = new Hooks();
      const h2 = new Hooks();
      const steps1: MintStep[] = [];
      const claimName = sandboxName(WEB_THREAD);

      const t1 = exec.thread(WEB_THREAD, h1, OPERATOR);
      const l1 = t1.beginTurn({
        signal: new AbortController().signal,
        onEvent: (e) => {
          if (e.kind === 'step') steps1.push(e.step);
        },
      });

      const handle = await (
        exec as unknown as {
          acquire(
            r: ThreadRef,
            p: typeof OPERATOR,
            s: (st: MintStep) => void,
          ): Promise<{ pod: string }>;
        }
      ).acquire(WEB_THREAD, OPERATOR, (st) => steps1.push(st));
      await l1.abandon();
      expect(handle.pod).toBe(claimName);
      expect(fake.pods.has(claimName)).toBe(true);

      await exec.release(WEB_THREAD, 'quiet');
      const sbxAfterSuspend = fake.sandboxes.get(claimName) as {
        spec: { operatingMode?: string };
      };
      expect(sbxAfterSuspend.spec.operatingMode).toBe('Suspended');
      expect(fake.pods.has(claimName)).toBe(false);
      expect(fake.claims.get(claimName)?.metadata).toMatchObject({
        annotations: { [SUSPENDED_AT_ANNOTATION]: String(clock.now()) },
      });
      expect(h1.events.at(-1)).toBe(`suspended:${claimName}:none`);
      expect((await threads.get(threadKey(WEB_THREAD)))?.sandboxState).toBe(
        'suspended',
      );
      expect(
        metrics.snapshotOps.some(
          (op) => op.op === 'suspend' && op.result === 'ok',
        ),
      ).toBe(true);

      const cp = await exec.captureSnapshot(WEB_THREAD, {
        label: 'while paused',
      });
      expect(cp.kind).toBe('checkpoint');
      expect(cp.label).toBe('while paused');
      expect(
        (fake.sandboxes.get(claimName) as { spec: { operatingMode?: string } })
          .spec.operatingMode,
      ).toBe('Suspended');
      expect(fake.pods.has(claimName)).toBe(false);

      const resumeSteps: MintStep[] = [];
      const resumed = await (
        exec as unknown as {
          acquire(
            r: ThreadRef,
            p: typeof OPERATOR,
            s: (st: MintStep) => void,
          ): Promise<{ pod: string }>;
        }
      ).acquire(WEB_THREAD, OPERATOR, (st) => resumeSteps.push(st));
      expect(resumed.pod).toBe(claimName);
      expect(resumeSteps).toContain('resuming');
      expect(fake.pods.has(claimName)).toBe(true);
      expect(
        (fake.sandboxes.get(claimName) as { spec: { operatingMode?: string } })
          .spec.operatingMode,
      ).toBe('Running');

      expect(await exec.suspend(WEB_THREAD)).toBe('suspended');
      expect(checkpoints.at(-1)).toContain('Sandbox suspended');
      await threads.patch(threadKey(WEB_THREAD), { state: 'closed' });
      await threads.patch(threadKey(SECOND_THREAD), { state: 'closed' });
      await threads.touchChat(threadKey(WEB_THREAD));
      const chatAt = clock.now();
      await clock.advance(61 * 60_000);
      await exec.archiveIdleSuspended();
      expect(fake.claims.has(claimName)).toBe(false);
      const webRow = await threads.get(threadKey(WEB_THREAD));
      expect(webRow?.sandboxState).toBe('snapshotted');
      expect(webRow?.archived).toBe(true);
      expect(webRow?.chatAt).toBe(chatAt);
      const otherRow = await threads.get(threadKey(SECOND_THREAD));
      expect(otherRow?.archived).not.toBe(true);
      expect(webRow?.activeSnapshotId).toBeTruthy();
      expect(checkpoints.at(-1)).toContain('Sandbox archived');
      expect(checkpoints.at(-1)).toContain(String(webRow?.activeSnapshotId));

      const restoreSteps: MintStep[] = [];
      writeFileSync(join(podRoot, 'workspace', 'work.txt'), 'wiped-pod');
      const acquireSaved = () =>
        (
          exec as unknown as {
            acquire(
              r: ThreadRef,
              p: typeof OPERATOR,
              s: (st: MintStep) => void,
            ): Promise<{ pod: string }>;
          }
        ).acquire(WEB_THREAD, OPERATOR, (st) => restoreSteps.push(st));
      const key = threadKey(WEB_THREAD);
      await threads.patch(key, { activeSnapshotId: 'missing' });
      await expect(acquireSaved()).rejects.toThrow(
        'Saved workspace unavailable',
      );
      expect(fake.claims.has(claimName)).toBe(false);
      await threads.patch(key, { activeSnapshotId: webRow?.activeSnapshotId });
      const restoredHandle = await acquireSaved();
      expect((await threads.get(key))?.sandboxState).toBe('active');
      expect(restoredHandle.pod).toBe(claimName);
      expect(restoreSteps).toContain('restoring');
      expect(restoreSteps).not.toContain('refreshing');
      expect(readFileSync(join(podRoot, 'workspace', 'work.txt'), 'utf8')).toBe(
        'uncommitted',
      );

      await exec.restoreSnapshot(WEB_THREAD, cp.id);
      expect(fake.claims.has(claimName)).toBe(false);
      expect((await threads.get(threadKey(WEB_THREAD)))?.activeSnapshotId).toBe(
        cp.id,
      );

      expect(await exec.deleteSnapshot(WEB_THREAD, cp.id)).toBe(true);
      expect(checkpoints.at(-1)).toContain('Snapshot deleted');
      expect(checkpoints.at(-1)).toContain(cp.id);
      expect(await objects.exists(cp.s3Key)).toBe(false);

      await expect(
        exec.restoreSnapshot(WEB_THREAD, 'missing-id'),
      ).rejects.toBeInstanceOf(SnapshotError);
      cap = 1;
      void h2;
    } finally {
      fake.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('Tier 2 fallback archives on quiet-idle without PVCs, reconciles start(), and sweeps retention', async () => {
    const clock = new FakeClock(2_000_000);
    const root = tempDir('snap-tier2');
    const podRoot = join(root, 'podfs');
    mkdirSync(join(podRoot, 'workspace'), { recursive: true });
    mkdirSync(join(podRoot, 'home', 'agent'), { recursive: true });
    writeFileSync(join(podRoot, 'workspace', 'cold.txt'), 'cold-data');

    const fake = new FakeKube();
    fake.execHandler = makeFakeWorkspaceExec(podRoot, [], 'gzip');
    const snapshots = new MemorySnapshotStore();
    const objects = new MemorySnapshotObjectStore();
    const threads = new MemoryThreadStore(clock);

    const exec = new KubeExecutor(
      {
        profiles: PROFILES,
        kube: new Kube(fake.config()),
        config: {
          ...SANDBOX_CONFIG,
          snapshots: {
            storageClass: null,
            homeSize: '2Gi',
            workspaceSize: '10Gi',
            suspendTimeoutMinutes: 15,
            maxSuspendMinutes: 60,
            retentionDays: 1,
            maxSnapshotsPerThread: 1,
            maxArchiveBytes: 10 * 1024 * 1024,
            s3: null,
          },
        },
        image: async () => SANDBOX_IMAGE,
        guildId: GUILD,
        log: new RecordingLog(),
        clock,
        snapshots,
        objects,
        threadStore: threads,
      },
      { workspace: WORKSPACE, home: AGENT_HOME, expectHome: null },
    );

    try {
      await threads.open(WEB_THREAD, OPERATOR.id, 'jo');
      const h = new Hooks();
      exec.thread(WEB_THREAD, h, OPERATOR);
      await (
        exec as unknown as {
          acquire(
            r: ThreadRef,
            p: typeof OPERATOR,
            s: (st: MintStep) => void,
          ): Promise<unknown>;
        }
      ).acquire(WEB_THREAD, OPERATOR, () => {});
      await exec.release(WEB_THREAD, 'quiet');
      expect(fake.claims.has(sandboxName(WEB_THREAD))).toBe(false);
      const row = await threads.get(threadKey(WEB_THREAD));
      expect(row?.sandboxState).toBe('snapshotted');
      expect(row?.activeSnapshotId).toBeTruthy();

      const old = makeSampleRecord({
        id: 'expired-cold',
        threadKey: threadKey(WEB_THREAD),
        kind: 'cold',
        s3Key: 'threads/web/expired.tar.gz',
        createdAt: 100,
        expiresAt: 1000,
      });
      await objects.put(old.s3Key, new Uint8Array([1, 2, 3]));
      await snapshots.insert(old);
      await threads.patch(threadKey(WEB_THREAD), { activeSnapshotId: old.id });
      await exec.sweepSnapshots();
      expect(await objects.exists(old.s3Key)).toBe(true);
      await threads.patch(threadKey(WEB_THREAD), {
        activeSnapshotId: row?.activeSnapshotId ?? null,
      });
      await exec.sweepSnapshots();
      expect(await snapshots.get('expired-cold')).toBeUndefined();
      expect(await objects.exists(old.s3Key)).toBe(false);

      await exec.deleteThreadSnapshots(threadKey(WEB_THREAD));
      expect(await snapshots.listForThread(threadKey(WEB_THREAD))).toEqual([]);
      expect(objects.keys()).toEqual([]);

      await threads.patch(threadKey(SECOND_THREAD), {}).catch(() => {});
      await threads.open(SECOND_THREAD, OPERATOR.id, 'jo');
      await threads.patch(threadKey(SECOND_THREAD), {
        sandbox: 'ghost-claim',
        sandboxState: 'suspended',
      });
      await exec.start();
      const reconciled = await threads.get(threadKey(SECOND_THREAD));
      expect(reconciled?.sandbox).toBeNull();
      expect(reconciled?.sandboxState).toBe('none');
      expect(reconciled?.workspaceReset).toBe('lost');
    } finally {
      fake.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('maps oversized archive capture to SnapshotError(413) on suspend', async () => {
    const clock = new FakeClock(2_500_000);
    const root = tempDir('snap-oversize');
    const podRoot = join(root, 'podfs');
    mkdirSync(join(podRoot, 'workspace'), { recursive: true });
    mkdirSync(join(podRoot, 'home', 'agent'), { recursive: true });
    writeFileSync(
      join(podRoot, 'workspace', 'large.txt'),
      'hello-snapshot-payload',
    );

    const fake = new FakeKube();
    fake.execHandler = makeFakeWorkspaceExec(podRoot, [], 'gzip');
    const snapshots = new MemorySnapshotStore();
    const objects = new MemorySnapshotObjectStore();
    const threads = new MemoryThreadStore(clock);

    const exec = new KubeExecutor(
      {
        profiles: PROFILES,
        kube: new Kube(fake.config()),
        config: {
          ...SANDBOX_CONFIG,
          snapshots: {
            storageClass: null,
            homeSize: '2Gi',
            workspaceSize: '10Gi',
            suspendTimeoutMinutes: 15,
            maxSuspendMinutes: 60,
            retentionDays: 1,
            maxSnapshotsPerThread: 2,
            maxArchiveBytes: 8,
            s3: null,
          },
        },
        image: async () => SANDBOX_IMAGE,
        guildId: GUILD,
        log: new RecordingLog(),
        clock,
        snapshots,
        objects,
        threadStore: threads,
      },
      { workspace: WORKSPACE, home: AGENT_HOME, expectHome: null },
    );

    try {
      await threads.open(WEB_THREAD, OPERATOR.id, 'jo');
      exec.thread(WEB_THREAD, new Hooks(), OPERATOR);
      await (
        exec as unknown as {
          acquire(
            r: ThreadRef,
            p: typeof OPERATOR,
            s: (st: MintStep) => void,
          ): Promise<unknown>;
        }
      ).acquire(WEB_THREAD, OPERATOR, () => {});

      const err = await exec.suspend(WEB_THREAD).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SnapshotError);
      expect((err as SnapshotError).status).toBe(413);
      expect((err as SnapshotError).message).toContain('exceeded limit');
    } finally {
      fake.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('automation runProfile preserves shared interactive PVC template and releases without suspending', async () => {
    const clock = new FakeClock(3_000_000);
    const fake = new FakeKube();
    const threads = new MemoryThreadStore(clock);

    const exec = new KubeExecutor(
      {
        profiles: PROFILES,
        kube: new Kube(fake.config()),
        config: {
          ...SANDBOX_CONFIG,
          spares: 1,
          snapshots: {
            storageClass: 'local-path',
            homeSize: '2Gi',
            workspaceSize: '10Gi',
            suspendTimeoutMinutes: 15,
            maxSuspendMinutes: 60,
            retentionDays: 30,
            maxSnapshotsPerThread: 2,
            maxArchiveBytes: 10 * 1024 * 1024,
            s3: null,
          },
        },
        image: async () => SANDBOX_IMAGE,
        guildId: GUILD,
        log: new RecordingLog(),
        clock,
        threadStore: threads,
      },
      { workspace: WORKSPACE, home: AGENT_HOME, expectHome: null },
    );

    try {
      await exec.ensureSpares();
      const tplName = [...fake.templates.keys()].find((name) =>
        name.endsWith('-operator'),
      );
      expect(tplName).toBeDefined();
      const before = fake.templates.get(tplName!) as {
        metadata?: { annotations?: Record<string, string> };
        spec?: { volumeClaimTemplates?: unknown[] };
      };
      expect(before.metadata?.annotations?.['lolwtf.ca/volumes']).toBe(
        'local-path:2Gi:10Gi',
      );
      expect(before.spec?.volumeClaimTemplates).toHaveLength(2);

      await threads.open(WEB_THREAD, OPERATOR.id, 'jo');
      const hooks = new Hooks();
      exec.thread(WEB_THREAD, hooks, SCHEDULED_OPERATOR);
      await (
        exec as unknown as {
          acquire(
            r: ThreadRef,
            p: typeof SCHEDULED_OPERATOR,
            s: (st: MintStep) => void,
          ): Promise<unknown>;
        }
      ).acquire(WEB_THREAD, SCHEDULED_OPERATOR, () => {});

      const after = fake.templates.get(tplName!) as {
        metadata?: { annotations?: Record<string, string> };
        spec?: { volumeClaimTemplates?: unknown[] };
      };
      expect(after.metadata?.annotations?.['lolwtf.ca/volumes']).toBe(
        'local-path:2Gi:10Gi',
      );
      expect(after.spec?.volumeClaimTemplates).toHaveLength(2);

      (exec as unknown as { threads: Map<string, unknown> }).threads.delete(
        threadKey(WEB_THREAD),
      );
      await exec.release(WEB_THREAD, 'quiet');
      expect(fake.claims.has(sandboxName(WEB_THREAD))).toBe(false);
    } finally {
      fake.stop();
    }
  });
});

describe('notice constants', () => {
  test('keeps distinct idle notices for release, suspend, and S3 snapshot', () => {
    expect(SANDBOX_SUSPENDED).not.toBe(SANDBOX_RELEASED);
    expect(SANDBOX_SNAPSHOTTED).not.toBe(SANDBOX_RELEASED);
  });
});
