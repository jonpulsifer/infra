import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import type { Context } from '@earendil-works/chord/context';
import {
  type BinaryReader,
  type DirReader,
  type ExecutionEnv,
  ExecutionError,
  err,
  type FileChange,
  FileError,
  type FileErrorCode,
  type FileInfo,
  type FileWatcher,
  LineScanner,
  ok,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
  type TextLine,
  type TextLineReader,
  type WatchTarget,
} from '@earendil-works/pi-durable/env';
import { AGENT_HOME, WORKSPACE } from './lease.ts';
import {
  type SandboxdClient,
  SandboxdError,
  type SandboxdFileEntry,
} from './sandboxd-client.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();

function toFileError(error: unknown, path?: string): FileError {
  if (error instanceof FileError) return error;
  if (error instanceof SandboxdError) {
    let code: FileErrorCode = 'unknown';
    if (error.status === 404) code = 'not_found';
    else if (error.status === 403 || error.status === 401)
      code = 'permission_denied';
    else if (error.status === 400) code = 'invalid';
    else if (error.status === 409) code = 'is_directory';
    else if (error.status === 499) code = 'aborted';
    return new FileError(code, error.message, path, error);
  }
  const errObj = error instanceof Error ? error : new Error(String(error));
  if (errObj.name === 'AbortError') {
    return new FileError('aborted', errObj.message, path, errObj);
  }
  return new FileError('unknown', errObj.message, path, errObj);
}

function toEntryInfo(basePath: string, entry: SandboxdFileEntry): FileInfo {
  const full =
    basePath === '/' ? `/${entry.name}` : posix.join(basePath, entry.name);
  const mtimeMs = Date.parse(entry.modified_at);
  return {
    name: entry.name,
    path: full,
    kind: entry.type === 'directory' ? 'directory' : 'file',
    size: entry.size,
    mtimeMs: Number.isFinite(mtimeMs) ? mtimeMs : 0,
  };
}

function toBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === 'string' ? enc.encode(content) : content;
}

function contextSignal(context: Context): AbortSignal | undefined {
  return (context as { signal?: AbortSignal }).signal;
}

export interface SandboxdEnvOptions {
  readonly id?: string;
  readonly cwd?: string;
  readonly home?: string;
  readonly getClient: (signal?: AbortSignal) => Promise<SandboxdClient>;
}

export class SandboxdEnv implements ExecutionEnv {
  readonly id: string;
  cwd: string;
  private readonly home: string;

  constructor(private readonly opts: SandboxdEnvOptions) {
    this.id = opts.id ?? `sandboxd:${randomUUID()}`;
    this.cwd = opts.cwd ?? WORKSPACE;
    this.home = opts.home ?? AGENT_HOME;
  }

  private resolve(path: string): string {
    if (path === '~') return this.home;
    if (path.startsWith('~/')) return posix.join(this.home, path.slice(2));
    return posix.isAbsolute(path)
      ? posix.normalize(path)
      : posix.resolve(this.cwd, path);
  }

  private async withClient<T>(
    path: string,
    context: Context,
    fn: (client: SandboxdClient, signal?: AbortSignal) => Promise<T>,
  ): Promise<Result<T, FileError>> {
    const signal = contextSignal(context);
    try {
      const client = await this.opts.getClient(signal);
      return ok(await fn(client, signal));
    } catch (error) {
      return err(toFileError(error, path));
    }
  }

  async absolutePath(
    path: string,
    _context: Context,
  ): Promise<Result<string, FileError>> {
    return ok(this.resolve(path));
  }

  async joinPath(
    parts: string[],
    _context: Context,
  ): Promise<Result<string, FileError>> {
    return ok(posix.join(...parts));
  }

  readTextFile(
    path: string,
    context: Context,
  ): Promise<Result<string, FileError>> {
    const resolved = this.resolve(path);
    return this.withClient(resolved, context, (client, signal) =>
      client.readTextFile(resolved, signal),
    );
  }

  async readTextLines(
    path: string,
    options: { maxLines?: number } | undefined,
    context: Context,
  ): Promise<Result<string[], FileError>> {
    const read = await this.readTextFile(path, context);
    if (!read.ok) return read;
    const lines = read.value.split(/\r?\n/);
    if (lines.length > 0 && lines.at(-1) === '') lines.pop();
    return ok(
      options?.maxLines === undefined
        ? lines
        : lines.slice(0, options.maxLines),
    );
  }

  async openTextLineReader(
    path: string,
    context: Context,
  ): Promise<Result<TextLineReader, FileError>> {
    const read = await this.readTextFile(path, context);
    if (!read.ok) return read;
    const raw = read.value;
    let offset = 0;
    let closed = false;
    return ok({
      async readLine(): Promise<Result<TextLine | undefined, FileError>> {
        if (closed) {
          return err(
            new FileError('invalid', 'Text line reader is closed', path),
          );
        }
        if (offset >= raw.length) return ok(undefined);
        const nl = raw.indexOf('\n', offset);
        if (nl === -1) {
          const text = raw.slice(offset).replace(/\r$/, '');
          offset = raw.length;
          return ok({ text, terminated: false });
        }
        const text = raw.slice(offset, nl).replace(/\r$/, '');
        offset = nl + 1;
        return ok({ text, terminated: true });
      },
      async close() {
        closed = true;
      },
    });
  }

  readBinaryFile(
    path: string,
    context: Context,
  ): Promise<Result<Uint8Array, FileError>> {
    const resolved = this.resolve(path);
    return this.withClient(resolved, context, (client, signal) =>
      client.readFile(resolved, signal),
    );
  }

  async openBinaryReader(
    path: string,
    _options: { noFollow?: boolean } | undefined,
    context: Context,
  ): Promise<Result<BinaryReader, FileError>> {
    const resolved = this.resolve(path);
    const loaded = await this.withClient(
      resolved,
      context,
      async (client, signal) => {
        const entry = await client.stat(resolved, signal);
        if (!entry)
          throw new FileError('not_found', 'file not found', resolved);
        if (entry.type === 'directory') {
          throw new FileError('is_directory', 'path is a directory', resolved);
        }
        const bytes = await client.readFile(resolved, signal);
        return { info: toEntryInfo(posix.dirname(resolved), entry), bytes };
      },
    );
    if (!loaded.ok) return loaded;
    const { info, bytes } = loaded.value;
    let closed = false;
    return ok({
      async info() {
        if (closed) {
          return err(
            new FileError('invalid', 'Binary reader is closed', resolved),
          );
        }
        return ok(info);
      },
      async read(offset, length) {
        if (closed) {
          return err(
            new FileError('invalid', 'Binary reader is closed', resolved),
          );
        }
        return ok(bytes.subarray(offset, offset + length));
      },
      async scanLines(options) {
        if (closed) {
          return err(
            new FileError('invalid', 'Binary reader is closed', resolved),
          );
        }
        const scanner = new LineScanner(options.startLine, options.endLine);
        scanner.push(bytes);
        return ok(scanner.finish());
      },
      async close() {
        closed = true;
      },
    });
  }

  writeFile(
    path: string,
    content: string | Uint8Array,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const resolved = this.resolve(path);
    return this.withClient(resolved, context, (client, signal) =>
      client.writeFile(resolved, toBytes(content), {}, signal),
    );
  }

  appendFile(
    path: string,
    content: string | Uint8Array,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const resolved = this.resolve(path);
    return this.withClient(resolved, context, (client, signal) =>
      client.writeFile(resolved, toBytes(content), { append: true }, signal),
    );
  }

  async truncateFile(
    path: string,
    size: number,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const resolved = this.resolve(path);
    return this.withClient(resolved, context, async (client, signal) => {
      const existing = await client.readFile(resolved, signal);
      const next =
        size <= existing.length
          ? existing.subarray(0, size)
          : (() => {
              const out = new Uint8Array(size);
              out.set(existing);
              return out;
            })();
      await client.writeFile(resolved, next, {}, signal);
    });
  }

  async flushFile(
    _path: string,
    _context: Context,
  ): Promise<Result<void, FileError>> {
    return ok(undefined);
  }

  async flushDir(
    _path: string,
    _context: Context,
  ): Promise<Result<void, FileError>> {
    return ok(undefined);
  }

  async renameFile(
    sourcePath: string,
    destinationPath: string,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const src = this.resolve(sourcePath);
    const dst = this.resolve(destinationPath);
    return this.withClient(src, context, async (client, signal) => {
      const res = await client.execute(
        { command: ['mv', '--', src, dst] },
        signal,
      );
      if (res.exitCode !== 0) {
        throw new FileError(
          'unknown',
          dec.decode(res.stderr).trim() || `mv exited ${res.exitCode}`,
          src,
        );
      }
    });
  }

  fileInfo(
    path: string,
    context: Context,
  ): Promise<Result<FileInfo, FileError>> {
    const resolved = this.resolve(path);
    return this.withClient(resolved, context, async (client, signal) => {
      const entry = await client.stat(resolved, signal);
      if (!entry) throw new FileError('not_found', 'path not found', resolved);
      return toEntryInfo(posix.dirname(resolved), entry);
    });
  }

  listDir(
    path: string,
    context: Context,
  ): Promise<Result<FileInfo[], FileError>> {
    const resolved = this.resolve(path);
    return this.withClient(resolved, context, async (client, signal) => {
      const listing = await client.listDir(resolved, {}, signal);
      return listing.entries.map((entry) => toEntryInfo(resolved, entry));
    });
  }

  async openDirReader(
    path: string,
    context: Context,
  ): Promise<Result<DirReader, FileError>> {
    const list = await this.listDir(path, context);
    if (!list.ok) return list;
    let index = 0;
    let closed = false;
    return ok({
      async next(maxEntries) {
        if (closed) {
          return err(new FileError('invalid', 'Dir reader is closed', path));
        }
        const entries = list.value.slice(index, index + maxEntries);
        index += entries.length;
        return ok({ entries, done: index >= list.value.length });
      },
      async close() {
        closed = true;
      },
    });
  }

  async watch(
    _targets: readonly WatchTarget[],
    _onChange: (change: FileChange) => void,
    _context: Context,
  ): Promise<Result<FileWatcher, FileError>> {
    return err(
      new FileError('not_supported', 'sandboxd file watch is not enabled'),
    );
  }

  async canonicalPath(
    path: string,
    _context: Context,
  ): Promise<Result<string, FileError>> {
    return ok(this.resolve(path));
  }

  exists(path: string, context: Context): Promise<Result<boolean, FileError>> {
    const resolved = this.resolve(path);
    return this.withClient(resolved, context, (client, signal) =>
      client.exists(resolved, signal),
    );
  }

  createDir(
    path: string,
    options: { recursive?: boolean } | undefined,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const resolved = this.resolve(path);
    return this.withClient(resolved, context, (client, signal) =>
      client.mkdir(resolved, options?.recursive ?? true, signal),
    );
  }

  remove(
    path: string,
    options: { recursive?: boolean; force?: boolean } | undefined,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const resolved = this.resolve(path);
    return this.withClient(resolved, context, async (client, signal) => {
      try {
        await client.deletePath(
          resolved,
          { recursive: options?.recursive },
          signal,
        );
      } catch (error) {
        if (
          options?.force &&
          error instanceof SandboxdError &&
          error.status === 404
        ) {
          return;
        }
        throw error;
      }
    });
  }

  async createTempDir(
    prefix: string | undefined,
    _context: Context,
  ): Promise<Result<string, FileError>> {
    const path = `/tmp/${prefix ?? 'mate-'}${randomUUID().slice(0, 8)}`;
    const created = await this.createDir(path, { recursive: true }, _context);
    return created.ok ? ok(path) : created;
  }

  async createTempFile(
    options: { prefix?: string; suffix?: string } | undefined,
    context: Context,
  ): Promise<Result<string, FileError>> {
    const path = `/tmp/${options?.prefix ?? 'mate-'}${randomUUID().slice(0, 8)}${options?.suffix ?? ''}`;
    const wrote = await this.writeFile(path, '', context);
    return wrote.ok ? ok(path) : wrote;
  }

  async cleanup(_context: Context): Promise<void> {}

  async exec(
    command: string | readonly string[],
    options: ShellExecOptions | undefined,
    context: Context,
  ): Promise<Result<ShellExecResult, ExecutionError>> {
    const parent = contextSignal(context);
    const timeoutMs =
      options?.timeout !== undefined
        ? Math.max(1000, options.timeout * 1000)
        : undefined;
    const timeout =
      timeoutMs !== undefined ? AbortSignal.timeout(timeoutMs) : undefined;
    const signal =
      parent && timeout
        ? AbortSignal.any([parent, timeout])
        : (parent ?? timeout);
    const cwd = options?.cwd ? this.resolve(options.cwd) : this.cwd;
    const stdoutDecoder = new TextDecoder('utf-8', { fatal: false });
    const stderrDecoder = new TextDecoder('utf-8', { fatal: false });
    const argv = Array.isArray(command)
      ? [...command]
      : ['bash', '-lc', String(command)];
    try {
      const client = await this.opts.getClient(signal);
      const exitCode = await client.start(
        {
          command: argv,
          cwd,
          ...(options?.env ? { env: options.env } : {}),
        },
        (event) => {
          if (event.kind === 'stdout') {
            const text = stdoutDecoder.decode(event.data, { stream: true });
            if (text) {
              options?.onOutput?.(text, context, { stream: 'stdout' });
            }
          } else if (event.kind === 'stderr') {
            const text = stderrDecoder.decode(event.data, { stream: true });
            if (text) {
              options?.onOutput?.(text, context, { stream: 'stderr' });
            }
          }
        },
        signal,
      );
      const tailOut = stdoutDecoder.decode();
      if (tailOut) options?.onOutput?.(tailOut, context, { stream: 'stdout' });
      const tailErr = stderrDecoder.decode();
      if (tailErr) options?.onOutput?.(tailErr, context, { stream: 'stderr' });
      return ok({ exitCode });
    } catch (error) {
      if (timeout?.aborted && !parent?.aborted) {
        return err(
          new ExecutionError(
            'timeout',
            `command timed out after ${options?.timeout}s`,
          ),
        );
      }
      if (parent?.aborted) {
        return err(new ExecutionError('aborted', 'command aborted'));
      }
      const errObj = error instanceof Error ? error : new Error(String(error));
      return err(new ExecutionError('spawn_error', errObj.message, errObj));
    }
  }
}
