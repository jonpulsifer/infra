import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GITCONFIG_PATH,
  KUBECONFIG_PATH,
  REPOSITORY_CREDENTIALS_PATH,
  SSH_DIR,
  TALOSCONFIG_PATH,
  TOKEN_PATH,
} from './credentials.ts';
import type { ExecClose, ExecStream, Kube } from './kube.ts';
import { AGENT_HOME, WORKSPACE } from './lease.ts';
import { HARNESS_CONTAINER } from './sandbox-shape.ts';
import type { SnapshotCodec } from './snapshot-store.ts';

const HOME_REL = AGENT_HOME.replace(/^\/+/, '');
const WORKSPACE_REL = WORKSPACE.replace(/^\/+/, '');
const KUBE_DIR = KUBECONFIG_PATH.split('/')[0] ?? '.kube';
const TALOS_DIR = TALOSCONFIG_PATH.split('/')[0] ?? '.talos';
const STREAM_CHUNK_BYTES = 256 * 1024;
const ARCHIVE_TIMEOUT_MS = 180_000;
const GIT_INSPECT_TIMEOUT_MS = 15_000;
const STDERR_LIMIT = 2_000;

export const EXCLUDED_CREDENTIAL_PATHS: readonly string[] = [
  `${HOME_REL}/${TOKEN_PATH}`,
  `${HOME_REL}/${REPOSITORY_CREDENTIALS_PATH}`,
  `${HOME_REL}/${GITCONFIG_PATH}`,
  `${HOME_REL}/.netrc`,
  `${HOME_REL}/${KUBE_DIR}`,
  `${HOME_REL}/${TALOS_DIR}`,
  `${HOME_REL}/${SSH_DIR}`,
  `${HOME_REL}/.mate-hands*`,
  `${HOME_REL}/.cache/chromium*`,
];

export const EXCLUDED_CACHE_PATHS: readonly string[] = [
  `${HOME_REL}/.cache`,
  `${HOME_REL}/.bun/install/cache`,
  `${HOME_REL}/.npm`,
  `${HOME_REL}/.cargo/registry`,
  `${HOME_REL}/.cargo/git`,
  `${WORKSPACE_REL}/.cache`,
  `${WORKSPACE_REL}/.mate-worktrees`,
  `${WORKSPACE_REL}/apps/fml-derive-rs/target`,
  'node_modules',
  '.terraform',
  '.turbo',
  '__pycache__',
  '.venv',
];

export class ArchiveTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`snapshot archive exceeded limit of ${maxBytes} bytes`);
    this.name = 'ArchiveTooLargeError';
  }
}

export interface GitWorkspaceState {
  readonly gitBranch: string | null;
  readonly gitSha: string | null;
  readonly gitDirty: boolean | null;
}

export interface CapturedArchive {
  readonly bytes: Uint8Array;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly codec: SnapshotCodec;
}

export function detectArchiveCodec(
  bytes: Uint8Array,
  fallback: SnapshotCodec = 'tar.zst',
): SnapshotCodec {
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x28 &&
    bytes[1] === 0xb5 &&
    bytes[2] === 0x2f &&
    bytes[3] === 0xfd
  ) {
    return 'tar.zst';
  }
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    return 'tar.gz';
  }
  return fallback;
}

function shellQuote(arg: string): string {
  return `'${arg.replaceAll("'", "'\\''")}'`;
}

function buildCaptureScript(): string {
  const excludes = [...EXCLUDED_CREDENTIAL_PATHS, ...EXCLUDED_CACHE_PATHS]
    .map((entry) => `--exclude=${shellQuote(entry)}`)
    .join(' ');
  const targets = `${shellQuote(HOME_REL)} ${shellQuote(WORKSPACE_REL)}`;
  return [
    'set -eu',
    'mkdir -p /home/agent /workspace',
    `if command -v zstd >/dev/null 2>&1; then tar -C / ${excludes} -cf - ${targets} | zstd -T0 -3 -q -c; else tar -C / ${excludes} -cf - ${targets} | gzip -1 -c; fi`,
  ].join('; ');
}

function buildRestoreScript(codec: SnapshotCodec): string {
  const scrub = EXCLUDED_CREDENTIAL_PATHS.map((entry) =>
    shellQuote(`/${entry}`),
  ).join(' ');
  const decompress = codec === 'tar.zst' ? 'zstd -dc' : 'gzip -dc';
  return [
    'set -eu',
    'mkdir -p /home/agent /workspace',
    'find /workspace /home/agent -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +',
    `head -c "$1" | ${decompress} | tar -C / -xf -`,
    `rm -rf -- ${scrub}`,
  ].join('; ');
}

function execSucceeded(closed: ExecClose): boolean {
  return closed.status?.status === 'Success';
}

function execErrorMessage(closed: ExecClose, stderr: string): string {
  const detail = stderr.trim() || closed.status?.message || closed.reason;
  return detail || `exec exited with status ${closed.code}`;
}

function bindExecLifetime(
  stream: ExecStream,
  timeoutMs: number,
  signal?: AbortSignal,
): () => void {
  const timer = setTimeout(() => stream.close(), timeoutMs);
  const onAbort = () => stream.close();
  signal?.addEventListener('abort', onAbort, { once: true });
  return () => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  };
}

export async function inspectGitState(
  kube: Kube,
  pod: string,
  namespace?: string,
  signal?: AbortSignal,
): Promise<GitWorkspaceState> {
  if (signal?.aborted) {
    return { gitBranch: null, gitSha: null, gitDirty: null };
  }
  const script = [
    `if [ -d ${shellQuote(`${WORKSPACE}/.git`)} ]; then`,
    `git -C ${shellQuote(WORKSPACE)} rev-parse --abbrev-ref HEAD 2>/dev/null || echo '';`,
    `git -C ${shellQuote(WORKSPACE)} rev-parse HEAD 2>/dev/null || echo '';`,
    `if [ -n "$(git -C ${shellQuote(WORKSPACE)} status --porcelain 2>/dev/null)" ]; then echo dirty; else echo clean; fi;`,
    'fi',
  ].join(' ');
  try {
    const stream = await kube.exec({
      pod,
      container: HARNESS_CONTAINER,
      ...(namespace ? { namespace } : {}),
      command: ['/bin/sh', '-c', script],
      timeoutMs: GIT_INSPECT_TIMEOUT_MS,
    });
    const release = bindExecLifetime(stream, GIT_INSPECT_TIMEOUT_MS, signal);
    try {
      const [out, closed] = await Promise.all([
        new Response(stream.stdout).text(),
        stream.closed,
      ]);
      if (!execSucceeded(closed)) {
        return { gitBranch: null, gitSha: null, gitDirty: null };
      }
      const lines = out
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      if (lines.length < 2) {
        return { gitBranch: null, gitSha: null, gitDirty: null };
      }
      return {
        gitBranch: lines[0] || null,
        gitSha: lines[1] || null,
        gitDirty: lines[2] === 'dirty',
      };
    } finally {
      release();
      stream.close();
    }
  } catch {
    return { gitBranch: null, gitSha: null, gitDirty: null };
  }
}

export async function captureWorkspaceArchive(opts: {
  readonly kube: Kube;
  readonly pod: string;
  readonly namespace?: string;
  readonly maxBytes: number;
  readonly signal?: AbortSignal;
}): Promise<CapturedArchive> {
  if (opts.signal?.aborted) {
    throw opts.signal.reason ?? new Error('snapshot capture aborted');
  }
  const dir = mkdtempSync(join(tmpdir(), 'mate-snap-'));
  const filePath = join(dir, 'archive.bin');
  const writer = Bun.file(filePath).writer();
  const hasher = createHash('sha256');
  let sizeBytes = 0;
  let writerEnded = false;
  let stderr = '';
  let releaseLifetime: (() => void) | null = null;
  let stream: ExecStream | null = null;

  try {
    stream = await opts.kube.exec({
      pod: opts.pod,
      container: HARNESS_CONTAINER,
      ...(opts.namespace ? { namespace: opts.namespace } : {}),
      command: ['/bin/sh', '-c', buildCaptureScript()],
      onStderr: (text) => {
        if (stderr.length < STDERR_LIMIT) {
          stderr = `${stderr}${text}`.slice(0, STDERR_LIMIT);
        }
      },
      timeoutMs: ARCHIVE_TIMEOUT_MS,
    });
    releaseLifetime = bindExecLifetime(stream, ARCHIVE_TIMEOUT_MS, opts.signal);

    const reader = stream.stdout.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        sizeBytes += value.byteLength;
        if (sizeBytes > opts.maxBytes) {
          stream.close();
          throw new ArchiveTooLargeError(opts.maxBytes);
        }
        hasher.update(value);
        writer.write(value);
      }
    } finally {
      reader.releaseLock();
    }
    await Promise.resolve(writer.end());
    writerEnded = true;

    const closed = await stream.closed;
    if (!execSucceeded(closed)) {
      throw new Error(
        `snapshot capture failed: ${execErrorMessage(closed, stderr)}`,
      );
    }
    if (sizeBytes === 0) {
      throw new Error('snapshot capture produced an empty archive');
    }

    const bytes = new Uint8Array(await Bun.file(filePath).bytes());
    const codec = detectArchiveCodec(bytes);
    return {
      bytes,
      sizeBytes,
      sha256: hasher.digest('hex'),
      codec,
    };
  } finally {
    releaseLifetime?.();
    stream?.close();
    if (!writerEnded) {
      await Promise.resolve(writer.end()).catch(() => {});
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function restoreWorkspaceArchive(opts: {
  readonly kube: Kube;
  readonly pod: string;
  readonly namespace?: string;
  readonly bytes: Uint8Array;
  readonly expectedSha256?: string | null;
  readonly codec?: SnapshotCodec;
  readonly signal?: AbortSignal;
}): Promise<void> {
  if (opts.signal?.aborted) {
    throw opts.signal.reason ?? new Error('snapshot restore aborted');
  }
  if (opts.expectedSha256) {
    const actual = createHash('sha256').update(opts.bytes).digest('hex');
    if (actual !== opts.expectedSha256) {
      throw new Error(
        `snapshot checksum mismatch: expected ${opts.expectedSha256}, got ${actual}`,
      );
    }
  }
  const codec = detectArchiveCodec(opts.bytes, opts.codec ?? 'tar.zst');
  let stderr = '';
  const stream = await opts.kube.exec({
    pod: opts.pod,
    container: HARNESS_CONTAINER,
    ...(opts.namespace ? { namespace: opts.namespace } : {}),
    command: [
      '/bin/sh',
      '-c',
      buildRestoreScript(codec),
      'mate-restore',
      String(opts.bytes.byteLength),
    ],
    onStderr: (text) => {
      if (stderr.length < STDERR_LIMIT) {
        stderr = `${stderr}${text}`.slice(0, STDERR_LIMIT);
      }
    },
    timeoutMs: ARCHIVE_TIMEOUT_MS,
  });
  const releaseLifetime = bindExecLifetime(
    stream,
    ARCHIVE_TIMEOUT_MS,
    opts.signal,
  );
  const writer = stream.stdin.getWriter();
  const writeInput = async () => {
    for (let offset = 0; offset < opts.bytes.byteLength; ) {
      const end = Math.min(offset + STREAM_CHUNK_BYTES, opts.bytes.byteLength);
      await writer.write(opts.bytes.subarray(offset, end));
      offset = end;
    }
    await writer.close().catch(() => {});
  };

  try {
    const [, , closed] = await Promise.all([
      writeInput(),
      new Response(stream.stdout).text(),
      stream.closed,
    ]);
    if (!execSucceeded(closed)) {
      throw new Error(
        `snapshot restore failed: ${execErrorMessage(closed, stderr)}`,
      );
    }
  } finally {
    releaseLifetime();
    writer.releaseLock();
    stream.close();
  }
}
