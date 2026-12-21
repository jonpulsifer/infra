import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import type { Context } from '@earendil-works/chord/context';
import {
  type BinaryReader,
  type DirReader,
  type ExecutionEnv,
  ExecutionError,
  type ExecutionErrorCode,
  err,
  FileError,
  type FileErrorCode,
  type FileInfo,
  type FileWatcher,
  type LineScan,
  LineScanner,
  ok,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
} from '@earendil-works/pi-durable/env';
import {
  HandsError as ExecutorError,
  resolvePath,
  type ShellOutputUpdate,
  type TextLine,
} from '@repo/mate-hands/protocol';
import { type Clock, type Handle, systemClock } from './clock.ts';
import {
  ExecutorClient,
  type ExecutorCommand,
  executorCommand,
  HARNESS_CONTAINER,
} from './executor.ts';
import type { ExecStream, Kube } from './kube.ts';
import {
  AGENT_HOME,
  type ExecutorConnectResult,
  type ExecutorDropReason,
  type ExecutorInstruments,
  WORKSPACE,
} from './lease.ts';
import { type Log, plain } from './log.ts';
import { redact } from './redact.ts';

export const FILE_DEADLINE_MS = 60_000;
export const ABORT_GRACE_MS = 5_000;
export const OPEN_BACKOFF_MS = 3_000;
const STDERR_LINE_LIMIT = 500;
const CLOSE_STATUS_MS = 1_000;

type TextLineReader = Extract<
  Awaited<ReturnType<ExecutionEnv['openTextLineReader']>>,
  { ok: true }
>['value'];

export class SandboxGone extends Error {
  override readonly name = 'SandboxGone';
}

export class ExecutorImageTooOld extends Error {
  override readonly name = 'HandsImageTooOld';
}

class LinkSealed extends Error {
  override readonly name = 'LinkSealed';
}

export function supersededEpoch(error: unknown): number | null {
  return error instanceof ExecutorError ? (error.ownerEpoch ?? null) : null;
}

export class Epochs {
  private last = 0;

  next(now: number, atLeast = 0): number {
    this.last = Math.max(now, this.last + 1, atLeast);
    return this.last;
  }
}

const processEpochs = new Epochs();

export interface ExecutorTarget {
  readonly sandbox: string;
  readonly pod: string;
}

export interface ExecutorLinkOptions {
  readonly kube?: Kube;
  readonly namespace?: string;
  readonly openExec?: (
    target: ExecutorTarget,
    command: ExecutorCommand,
    onStderr: (text: string) => void,
  ) => Promise<ExecStream>;
  readonly log: Log;
  readonly clock?: Clock;
  readonly metrics?: ExecutorInstruments;
  locate(): Promise<ExecutorTarget>;
  readonly cwd?: string;
  readonly expectHome?: string | null;
  readonly epochs?: Epochs;
}

export class ExecutorLink {
  generation = 0;
  private client: ExecutorClient | null = null;
  private target: ExecutorTarget | null = null;
  private opening: Promise<ExecutorClient> | null = null;
  private failed: { error: unknown; until: number } | null = null;
  private sealed = false;
  private readonly closedByCrew = new WeakSet<ExecutorClient>();
  private readonly clock: Clock;
  private readonly epochs: Epochs;

  constructor(private readonly opts: ExecutorLinkOptions) {
    this.clock = opts.clock ?? systemClock;
    this.epochs = opts.epochs ?? processEpochs;
  }

  current(): ExecutorClient | null {
    const client = this.client;
    return client && !client.isClosed ? client : null;
  }

  get(signal?: AbortSignal): Promise<ExecutorClient> {
    if (this.sealed) {
      return Promise.reject(new LinkSealed('the executor link is sealed'));
    }
    const live = this.current();
    if (live) return Promise.resolve(live);
    if (this.failed && this.clock.now() < this.failed.until) {
      return Promise.reject(this.failed.error);
    }
    this.opening ??= this.open().finally(() => {
      this.opening = null;
    });
    return raced(this.opening, signal);
  }

  async close(): Promise<void> {
    const client = this.client;
    this.client = null;
    if (!client) return;
    this.closedByCrew.add(client);
    await client.close();
  }

  drop(client: ExecutorClient, reason: ExecutorDropReason): void {
    if (this.closedByCrew.has(client)) return;
    this.closedByCrew.add(client);
    if (this.client === client) this.client = null;
    this.opts.metrics?.executorDropped(reason);
    this.opts.log.warn('gave up on the executor link', {
      ...this.fields(),
      reason,
    });
    void client.close();
  }

  seal(): void {
    this.sealed = true;
  }

  private fields(): Record<string, unknown> {
    return {
      sandbox: this.target?.sandbox,
      pod: this.target?.pod,
      generation: this.generation,
    };
  }

  private async open(): Promise<ExecutorClient> {
    try {
      const client = await this.connect();
      this.failed = null;
      return client;
    } catch (error) {
      this.failed = { error, until: this.clock.now() + OPEN_BACKOFF_MS };
      throw error;
    }
  }

  private async connect(): Promise<ExecutorClient> {
    const target = await this.opts.locate();
    const epoch = this.epochs.next(this.clock.now());
    try {
      return await this.attempt(target, epoch);
    } catch (error) {
      const owner = supersededEpoch(error);
      if (owner === null) throw error;
      this.opts.log.info('another daemon owns the sandbox; starting past it', {
        sandbox: target.sandbox,
        pod: target.pod,
        epoch,
        owner,
      });
      return this.attempt(
        target,
        this.epochs.next(this.clock.now(), owner + 1),
      );
    }
  }

  private async attempt(
    target: ExecutorTarget,
    epoch: number,
  ): Promise<ExecutorClient> {
    const { kube, namespace, log, metrics } = this.opts;
    const reconnect = this.generation > 0;
    const fields = { sandbox: target.sandbox, pod: target.pod, epoch };
    const command: ExecutorCommand = { epoch, cwd: this.opts.cwd ?? WORKSPACE };
    const started = this.clock.now();
    let stream: ExecStream;
    try {
      const onStderr = stderrLines(log, fields);
      stream = this.opts.openExec
        ? await this.opts.openExec(target, command, onStderr)
        : await kube!.exec({
            namespace: namespace!,
            pod: target.pod,
            container: HARNESS_CONTAINER,
            command: executorCommand(command),
            onStderr,
          });
    } catch (error) {
      metrics?.executorConnected('failed', { reconnect });
      throw error;
    }
    const execOpenMs = this.clock.now() - started;
    const greeted = this.clock.now();
    let client: ExecutorClient;
    try {
      client = await ExecutorClient.connect(stream, {
        epoch,
        log,
        clock: this.clock,
        fields,
      });
    } catch (error) {
      const result = await connectResult(error, stream);
      metrics?.executorConnected(result, { reconnect, execOpenMs });
      if (result === 'mismatch') {
        throw new ExecutorImageTooOld(
          `sandbox ${target.sandbox} runs no daemon Crew can speak to: ${plain(error)}`,
        );
      }
      throw error;
    }
    const home = this.opts.expectHome;
    if (this.sealed || (home && client.hello.home !== home)) {
      this.closedByCrew.add(client);
      await client.close();
      metrics?.executorConnected('failed', { reconnect, execOpenMs });
      throw this.sealed
        ? new LinkSealed('the executor link is sealed')
        : new Error(
            `the daemon's home is ${client.hello.home}, not ${home}, where credentials go`,
          );
    }
    metrics?.executorConnected('ok', {
      reconnect,
      execOpenMs,
      connectMs: this.clock.now() - greeted,
    });
    this.generation += 1;
    this.client = client;
    this.target = target;
    void client.closed.then((close) => {
      if (this.client === client) this.client = null;
      if (this.closedByCrew.has(client)) return;
      const reason =
        client.failure?.detail.code === 'unresponsive'
          ? 'unresponsive'
          : 'closed';
      metrics?.executorDropped(reason);
      log.warn('the executor link dropped', {
        ...fields,
        reason,
        code: close.code,
        said: close.status?.message ?? close.reason,
      });
    });
    return client;
  }
}

async function connectResult(
  error: unknown,
  stream: ExecStream,
): Promise<ExecutorConnectResult> {
  if (supersededEpoch(error) !== null) return 'superseded';
  if (!(error instanceof ExecutorError) || error.detail.kind !== 'protocol') {
    return 'failed';
  }
  if (error.detail.code === 'mismatch') return 'mismatch';
  if (error.detail.code !== 'closed') return 'failed';
  const close = await Promise.race([
    stream.closed,
    Bun.sleep(CLOSE_STATUS_MS).then(() => null),
  ]);
  return close?.status?.status === 'Failure' ? 'mismatch' : 'failed';
}

function stderrLines(
  log: Log,
  fields: Record<string, unknown>,
): (text: string) => void {
  let pending = '';
  return (text) => {
    pending += text;
    const lines = pending.split('\n');
    pending = (lines.pop() ?? '').slice(-STDERR_LINE_LIMIT);
    for (const raw of lines) {
      const line = redact(raw).trim().slice(0, STDERR_LINE_LIMIT);
      if (!line) continue;
      const level = /"level":"(warn|error)"/.test(line) ? 'warn' : 'info';
      log[level]('executor said', { ...fields, line });
    }
  };
}

function raced<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export class LeaseFailure {
  constructor(
    readonly message: string,
    readonly aborted = false,
  ) {}
}

export interface LeaseAccess {
  client(
    signal: AbortSignal | undefined,
  ): Promise<ExecutorClient | LeaseFailure>;
  current(): ExecutorClient | null;
  drop(client: ExecutorClient, reason: ExecutorDropReason): void;
}

export interface ExecutorEnvOptions {
  readonly id?: string;
  readonly cwd?: string;
  readonly home?: string;
  lease(): LeaseAccess | null;
  readonly clock?: Clock;
  readonly metrics?: ExecutorInstruments;
}

type Kind = 'file' | 'exec';

interface Failure {
  code: FileErrorCode | ExecutionErrorCode;
  message: string;
  path?: string;
}

type Outcome<T> = { ok: true; value: T } | { ok: false; failure: Failure };

type Settled<T> =
  | { value: T }
  | { error: unknown }
  | { deadline: true }
  | { graced: true };

type Call<T> = (client: ExecutorClient, signal?: AbortSignal) => Promise<T>;

const ABORTED: Failure = { code: 'aborted', message: 'aborted' };
const READER_CLOSED = 'Text line reader is closed';

export class ExecutorEnv implements ExecutionEnv {
  readonly id: string;
  cwd: string;
  private readonly home: string;
  private readonly clock: Clock;

  constructor(private readonly opts: ExecutorEnvOptions) {
    this.id = opts.id ?? `mate-hands:${randomUUID()}`;
    this.cwd = opts.cwd ?? WORKSPACE;
    this.home = opts.home ?? AGENT_HOME;
    this.clock = opts.clock ?? systemClock;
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
    return this.file('readTextFile', resolved, context, (client, signal) =>
      client.call('readTextFile', { path: resolved }, { signal }),
    );
  }

  openTextLineReader(
    path: string,
    context: Context,
  ): Promise<Result<TextLineReader, FileError>> {
    const resolved = this.resolve(path);
    return this.file(
      'reader.open',
      resolved,
      context,
      async (client, signal) => {
        const { reader } = await client.call(
          'reader.open',
          { path: resolved },
          { signal },
        );
        return new ExecutorLineReader(this, client, reader, resolved);
      },
    );
  }

  readTextLines(
    path: string,
    options: { maxLines?: number } | undefined,
    context: Context,
  ): Promise<Result<string[], FileError>> {
    const resolved = this.resolve(path);
    const maxLines = wireLines(options?.maxLines);
    return this.file('readTextLines', resolved, context, (client, signal) =>
      client.call(
        'readTextLines',
        { path: resolved, ...(maxLines === undefined ? {} : { maxLines }) },
        { signal },
      ),
    );
  }

  readBinaryFile(
    path: string,
    context: Context,
  ): Promise<Result<Uint8Array, FileError>> {
    const resolved = this.resolve(path);
    return this.file('readBinaryFile', resolved, context, async (c, signal) =>
      Uint8Array.from(
        Buffer.from(
          await c.call('readBinaryFile', { path: resolved }, { signal }),
          'base64',
        ),
      ),
    );
  }

  async openBinaryReader(
    path: string,
    options: { noFollow?: boolean } | undefined,
    context: Context,
  ): Promise<Result<BinaryReader, FileError>> {
    const resolved = this.resolve(path);
    let info = await this.fileInfo(resolved, context);
    if (info.ok && info.value.kind === 'symlink') {
      if (options?.noFollow) {
        return err(
          new FileError('invalid', 'Path is a symbolic link', resolved),
        );
      }
      const target = await this.canonicalPath(resolved, context);
      if (!target.ok) return err(target.error);
      info = await this.fileInfo(target.value, context);
    }
    if (!info.ok) return err(info.error);
    if (info.value.kind === 'directory') {
      return err(
        new FileError('is_directory', 'Path is a directory', resolved),
      );
    }
    const bytes = await this.readBinaryFile(resolved, context);
    if (!bytes.ok) return err(bytes.error);
    const opened = { ...info.value, size: bytes.value.byteLength };
    return ok(new BufferedBinaryReader(opened, bytes.value, resolved));
  }

  async openDirReader(
    path: string,
    context: Context,
  ): Promise<Result<DirReader, FileError>> {
    const listed = await this.listDir(path, context);
    return listed.ok
      ? ok(new ListedDirReader(listed.value))
      : err(listed.error);
  }

  async watch(): Promise<Result<FileWatcher, FileError>> {
    return err(
      new FileError('not_supported', 'the sandbox daemon has no watch'),
    );
  }

  writeFile(
    path: string,
    content: string | Uint8Array,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const resolved = this.resolve(path);
    return this.file('writeFile', resolved, context, async (client, signal) => {
      await client.call(
        'writeFile',
        { path: resolved, ...wireContent(content) },
        { signal },
      );
    });
  }

  appendFile(
    path: string,
    content: string | Uint8Array,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const resolved = this.resolve(path);
    return this.file(
      'appendFile',
      resolved,
      context,
      async (client, signal) => {
        await client.call(
          'appendFile',
          { path: resolved, ...wireContent(content) },
          { signal },
        );
      },
    );
  }

  async truncateFile(
    path: string,
    _size: number,
    _context: Context,
  ): Promise<Result<void, FileError>> {
    return notSupported('truncateFile', this.resolve(path));
  }

  async flushFile(
    path: string,
    _context: Context,
  ): Promise<Result<void, FileError>> {
    return notSupported('flushFile', this.resolve(path));
  }

  async flushDir(
    path: string,
    _context: Context,
  ): Promise<Result<void, FileError>> {
    return notSupported('flushDir', this.resolve(path));
  }

  renameFile(
    sourcePath: string,
    destinationPath: string,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const from = this.resolve(sourcePath);
    const to = this.resolve(destinationPath);
    return this.file('renameFile', from, context, async (client, signal) => {
      await client.call('renameFile', { from, to }, { signal });
    });
  }

  fileInfo(
    path: string,
    context: Context,
  ): Promise<Result<FileInfo, FileError>> {
    const resolved = this.resolve(path);
    return this.file('fileInfo', resolved, context, (client, signal) =>
      client.call('fileInfo', { path: resolved }, { signal }),
    );
  }

  listDir(
    path: string,
    context: Context,
  ): Promise<Result<FileInfo[], FileError>> {
    const resolved = this.resolve(path);
    return this.file('listDir', resolved, context, (client, signal) =>
      client.call('listDir', { path: resolved }, { signal }),
    );
  }

  canonicalPath(
    path: string,
    context: Context,
  ): Promise<Result<string, FileError>> {
    const resolved = this.resolve(path);
    return this.file('canonicalPath', resolved, context, (client, signal) =>
      client.call('canonicalPath', { path: resolved }, { signal }),
    );
  }

  exists(path: string, context: Context): Promise<Result<boolean, FileError>> {
    const resolved = this.resolve(path);
    return this.file('exists', resolved, context, (client, signal) =>
      client.call('exists', { path: resolved }, { signal }),
    );
  }

  createDir(
    path: string,
    options: { recursive?: boolean } | undefined,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const resolved = this.resolve(path);
    const recursive = options?.recursive ?? true;
    return this.file('createDir', resolved, context, async (client, signal) => {
      await client.call('createDir', { path: resolved, recursive }, { signal });
    });
  }

  remove(
    path: string,
    options: { recursive?: boolean; force?: boolean } | undefined,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const resolved = this.resolve(path);
    const params = {
      path: resolved,
      recursive: options?.recursive ?? false,
      force: options?.force ?? false,
    };
    return this.file('remove', resolved, context, async (client, signal) => {
      await client.call('remove', params, { signal });
    });
  }

  createTempDir(
    prefix: string | undefined,
    context: Context,
  ): Promise<Result<string, FileError>> {
    return this.file('createTempDir', undefined, context, (client, signal) =>
      client.call('createTempDir', prefix === undefined ? {} : { prefix }, {
        signal,
      }),
    );
  }

  createTempFile(
    options: { prefix?: string; suffix?: string } | undefined,
    context: Context,
  ): Promise<Result<string, FileError>> {
    const params = {
      ...(options?.prefix === undefined ? {} : { prefix: options.prefix }),
      ...(options?.suffix === undefined ? {} : { suffix: options.suffix }),
    };
    return this.file('createTempFile', undefined, context, (client, signal) =>
      client.call('createTempFile', params, { signal }),
    );
  }

  async exec(
    command: string | readonly string[],
    options: ShellExecOptions | undefined,
    context: Context,
  ): Promise<Result<ShellExecResult, ExecutionError>> {
    const { onOutput, spill } = options ?? {};
    let spillPath: string | undefined;
    let tail = '';
    const onUpdate = (update: ShellOutputUpdate) => {
      const view = update.kind === 'replace' ? update.output : update.metadata;
      spillPath = view.spillPath ?? spillPath;
      const text =
        update.kind === 'replace'
          ? unseen(tail, update.output.text)
          : outputText(update);
      tail = update.kind === 'replace' ? update.output.text : tail + text;
      if (tail.length > TAIL_KEPT) tail = tail.slice(-TAIL_KEPT);
      if (text !== '') onOutput?.(text, context, { stream: 'stdout' });
    };
    const params = {
      command: typeof command === 'string' ? command : shellWords(command),
      cwd: options?.cwd ? this.resolve(options.cwd) : this.cwd,
      ...(options?.env === undefined ? {} : { env: options.env }),
      ...(options?.inheritEnv === undefined
        ? {}
        : { inheritEnv: options.inheritEnv }),
      ...(options?.timeout === undefined ? {} : { timeout: options.timeout }),
      ...(spill === undefined
        ? {}
        : {
            capture: {
              limits: {
                maxBytes: wireLimit(spill.afterBytes),
                maxLines: wireLimit(spill.afterLines),
                retain: 'tail' as const,
              },
              spill: true,
            },
          }),
      updates: Boolean(onOutput || spill),
    };
    const outcome = await this.invoke(
      'exec',
      'exec',
      context,
      (client, signal) => client.call('exec', params, { signal, onUpdate }),
    );
    if (outcome.ok) {
      const path = outcome.value.spillPath ?? spillPath;
      const result: ShellExecResult = { exitCode: outcome.value.exitCode };
      if (path !== undefined) result.spillPath = path;
      return ok(result);
    }
    const { code, message } = outcome.failure;
    const error = new ExecutionError(code as ExecutionErrorCode, message);
    if (spillPath !== undefined) error.spillPath = spillPath;
    return err(error);
  }

  async cleanup(_context: Context): Promise<void> {
    const client = this.opts.lease()?.current();
    if (!client) return;
    let timer: Handle | null = null;
    const grace = new Promise<void>((resolve) => {
      timer = this.clock.after(ABORT_GRACE_MS, resolve);
    });
    await Promise.race([client.call('cleanup', {}).catch(() => {}), grace]);
    if (timer) this.clock.cancel(timer);
  }

  readerCall<T>(
    client: ExecutorClient,
    method: 'reader.readLine' | 'reader.close',
    path: string,
    context: Context,
    call: Call<T>,
  ): Promise<Result<T, FileError>> {
    return this.file(method, path, context, call, client);
  }

  private resolve(path: string): string {
    return resolvePath(path, this.cwd, this.home);
  }

  private async file<T>(
    method: string,
    path: string | undefined,
    context: Context,
    call: Call<T>,
    bound?: ExecutorClient,
  ): Promise<Result<T, FileError>> {
    const outcome = await this.invoke('file', method, context, call, bound);
    if (outcome.ok) return ok(outcome.value);
    const failure = outcome.failure;
    return err(
      new FileError(
        failure.code as FileErrorCode,
        failure.message,
        failure.path ?? path,
      ),
    );
  }

  private async invoke<T>(
    kind: Kind,
    method: string,
    context: Context,
    call: Call<T>,
    bound?: ExecutorClient,
  ): Promise<Outcome<T>> {
    const { metrics } = this.opts;
    const signal = context.abortSignal;
    const began = this.clock.now();
    const failed = (result: 'aborted' | 'lost', failure: Failure) => {
      metrics?.executorCall(method, result, this.clock.now() - began);
      return { ok: false as const, failure };
    };
    if (signal?.aborted) return failed('aborted', ABORTED);
    const lease = this.opts.lease();
    if (bound && (!lease || bound.isClosed)) {
      return failed('lost', { code: 'invalid', message: READER_CLOSED });
    }
    if (!lease) {
      return failed('lost', { code: 'unknown', message: 'no turn is running' });
    }
    const got = bound ?? (await lease.client(signal));
    if (got instanceof LeaseFailure) {
      return got.aborted || signal?.aborted
        ? failed('aborted', ABORTED)
        : failed('lost', { code: 'unknown', message: got.message });
    }
    const start = this.clock.now();
    const settled = await this.race(kind, got, lease, signal, call);
    const ms = this.clock.now() - start;
    if ('value' in settled) {
      metrics?.executorCall(method, 'ok', ms);
      return { ok: true, value: settled.value };
    }
    if ('deadline' in settled) {
      metrics?.executorCall(method, 'deadline', ms);
      const seconds = FILE_DEADLINE_MS / 1000;
      return {
        ok: false,
        failure: { code: 'unknown', message: `no answer in ${seconds}s` },
      };
    }
    if ('graced' in settled) {
      metrics?.executorCall(method, 'aborted', ms);
      return { ok: false, failure: ABORTED };
    }
    const failure = mapError(kind, settled.error, Boolean(signal?.aborted));
    metrics?.executorCall(method, callResult(settled.error, failure), ms);
    return { ok: false, failure };
  }

  private race<T>(
    kind: Kind,
    client: ExecutorClient,
    lease: LeaseAccess,
    signal: AbortSignal | undefined,
    call: Call<T>,
  ): Promise<Settled<T>> {
    return new Promise((resolve) => {
      const timers: Handle[] = [];
      let done = false;
      const giveUp =
        (reason: ExecutorDropReason, settled: Settled<T>) => () => {
          if (done) return;
          lease.drop(client, reason);
          finish(settled);
        };
      const onAbort = () => {
        timers.push(
          this.clock.after(
            ABORT_GRACE_MS,
            giveUp('abort-grace', { graced: true }),
          ),
        );
      };
      const finish = (settled: Settled<T>) => {
        if (done) return;
        done = true;
        for (const timer of timers) this.clock.cancel(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(settled);
      };
      if (kind === 'file') {
        timers.push(
          this.clock.after(
            FILE_DEADLINE_MS,
            giveUp('deadline', { deadline: true }),
          ),
        );
      }
      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }
      let request: Promise<T>;
      try {
        request = call(client, signal);
      } catch (error) {
        request = Promise.reject(error);
      }
      request.then(
        (value) => finish({ value }),
        (error: unknown) => finish({ error }),
      );
    });
  }
}

class ExecutorLineReader implements TextLineReader {
  private closed = false;

  constructor(
    private readonly env: ExecutorEnv,
    private readonly client: ExecutorClient,
    private readonly reader: number,
    private readonly path: string,
  ) {}

  async readLine(
    context: Context,
  ): Promise<Result<TextLine | undefined, FileError>> {
    if (this.closed || this.client.isClosed) {
      return err(new FileError('invalid', READER_CLOSED, this.path));
    }
    const read = await this.env.readerCall(
      this.client,
      'reader.readLine',
      this.path,
      context,
      (client, signal) =>
        client.call('reader.readLine', { reader: this.reader }, { signal }),
    );
    return read.ok ? ok(read.value ?? undefined) : read;
  }

  async close(_context: Context): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.client.isClosed) return;
    await this.client
      .call('reader.close', { reader: this.reader })
      .catch(() => {});
  }
}

class BufferedBinaryReader implements BinaryReader {
  private closed = false;

  constructor(
    private readonly opened: FileInfo,
    private readonly bytes: Uint8Array,
    private readonly path: string,
  ) {}

  async info(context: Context): Promise<Result<FileInfo, FileError>> {
    return this.usable(context) ?? ok({ ...this.opened });
  }

  async read(
    offset: number,
    length: number,
    context: Context,
  ): Promise<Result<Uint8Array, FileError>> {
    return (
      this.usable(context) ??
      ok(this.bytes.slice(offset, offset + Math.max(0, length)))
    );
  }

  async scanLines(
    options: { startLine: number; endLine?: number },
    context: Context,
  ): Promise<Result<LineScan, FileError>> {
    const unusable = this.usable(context);
    if (unusable) return unusable;
    try {
      const scanner = new LineScanner(options.startLine, options.endLine);
      scanner.push(this.bytes);
      return ok(scanner.finish());
    } catch (error) {
      return err(new FileError('invalid', plain(error), this.path));
    }
  }

  async close(_context: Context): Promise<void> {
    this.closed = true;
  }

  private usable(context: Context): Result<never, FileError> | undefined {
    if (context.abortSignal?.aborted) {
      return err(new FileError('aborted', 'aborted', this.path));
    }
    if (this.closed) {
      return err(
        new FileError('invalid', 'Binary reader is closed', this.path),
      );
    }
    return undefined;
  }
}

class ListedDirReader implements DirReader {
  private at = 0;

  constructor(private readonly entries: FileInfo[]) {}

  async next(
    maxEntries: number,
    context: Context,
  ): Promise<Result<{ entries: FileInfo[]; done: boolean }, FileError>> {
    if (context.abortSignal?.aborted) {
      return err(new FileError('aborted', 'aborted'));
    }
    const page = this.entries.slice(this.at, this.at + Math.max(0, maxEntries));
    this.at += page.length;
    return ok({ entries: page, done: this.at >= this.entries.length });
  }

  async close(_context: Context): Promise<void> {}
}

export function shellWords(argv: readonly string[]): string {
  return argv.map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(' ');
}

function notSupported(method: string, path: string): Result<never, FileError> {
  return err(
    new FileError('not_supported', `the sandbox daemon has no ${method}`, path),
  );
}

function outputText(update: ShellOutputUpdate): string {
  return update.kind === 'replace'
    ? update.output.text
    : 'text' in update
      ? update.text
      : '';
}

const TAIL_KEPT = 256 * 1024;

export function unseen(tail: string, text: string): string {
  const probe = text.slice(0, 32);
  if (!probe) return text;
  for (
    let at = tail.indexOf(probe, Math.max(0, tail.length - text.length));
    at >= 0;
    at = tail.indexOf(probe, at + 1)
  ) {
    if (text.startsWith(tail.slice(at))) return text.slice(tail.length - at);
  }
  for (let size = Math.min(probe.length - 1, tail.length); size > 0; size--) {
    if (tail.endsWith(text.slice(0, size))) return text.slice(size);
  }
  return text;
}

function wireLimit(limit: number): number {
  return Number.isFinite(limit)
    ? Math.max(1, Math.floor(limit))
    : Number.MAX_SAFE_INTEGER;
}

function wireLines(maxLines: number | undefined): number | undefined {
  if (maxLines === undefined || maxLines === Number.POSITIVE_INFINITY) {
    return undefined;
  }
  return Number.isFinite(maxLines) ? Math.ceil(maxLines) : 0;
}

function wireContent(content: string | Uint8Array): {
  content: string;
  encoding?: 'base64';
} {
  return typeof content === 'string'
    ? { content }
    : { content: Buffer.from(content).toString('base64'), encoding: 'base64' };
}

function mapError(kind: Kind, error: unknown, aborted: boolean): Failure {
  if (!(error instanceof ExecutorError)) {
    return { code: 'unknown', message: plain(error) };
  }
  const { detail } = error;
  if (detail.kind === 'file') {
    return kind === 'file'
      ? { code: detail.code, message: detail.message, path: detail.path }
      : { code: 'unknown', message: detail.message };
  }
  if (detail.kind === 'exec') {
    return kind === 'exec'
      ? { code: detail.code, message: detail.message }
      : { code: 'unknown', message: detail.message };
  }
  if (detail.code === 'closed' || detail.code === 'unresponsive') {
    if (aborted) return ABORTED;
    return {
      code: 'unknown',
      message: `the sandbox connection dropped (${detail.message}); the next call reconnects`,
    };
  }
  if (kind === 'file') {
    if (detail.code === 'bad_request' || detail.code === 'too_large') {
      return { code: 'invalid', message: detail.message };
    }
    if (detail.code === 'unknown_method') {
      return { code: 'not_supported', message: detail.message };
    }
  }
  return { code: 'unknown', message: detail.message };
}

function callResult(
  error: unknown,
  failure: Failure,
): 'error' | 'aborted' | 'lost' {
  if (failure.code === 'aborted') return 'aborted';
  if (
    error instanceof ExecutorError &&
    error.detail.kind === 'protocol' &&
    (error.detail.code === 'closed' || error.detail.code === 'unresponsive')
  ) {
    return 'lost';
  }
  return 'error';
}
