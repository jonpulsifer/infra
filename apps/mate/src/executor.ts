import {
  type CredRequest,
  type CredResponse,
  HandsError as ExecutorError,
  encode,
  execError,
  fileError,
  type Hello,
  LineSplitter,
  type Method,
  type Notifications,
  type Params,
  PROTOCOL_VERSION,
  protocolError,
  type Result,
  type ShellOutputUpdate,
  type WireError,
} from '@repo/mate-hands/protocol';
import { type Clock, type Handle, systemClock } from './clock.ts';
import { beginCrewObservation, type CrewObserver } from './crew-shadow.ts';
import type { ExecClose, ExecStream } from './kube.ts';
import { type Log, plain } from './log.ts';

export { ExecutorError };

export const EXECUTOR_BINARY = '/usr/local/bin/mate-hands';
export const HARNESS_CONTAINER = 'harness';
const HELLO_TIMEOUT_MS = 30_000;
const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;
const CLOSE_GRACE_MS = 1_000;

export interface ExecutorCommand {
  epoch: number;
  cwd: string;
  watchdogMs?: number;
}

export function executorCommand(opts: ExecutorCommand): string[] {
  return [
    EXECUTOR_BINARY,
    '--epoch',
    String(opts.epoch),
    '--cwd',
    opts.cwd,
    ...(opts.watchdogMs ? ['--watchdog-ms', String(opts.watchdogMs)] : []),
  ];
}

export interface CallOptions {
  signal?: AbortSignal;
  onUpdate?: (update: ShellOutputUpdate) => void;
}

export interface ExecutorOptions {
  epoch: number;
  log: Log;
  clock?: Clock;
  fields?: Record<string, unknown>;
  pingEveryMs?: number;
  helloTimeoutMs?: number;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: ExecutorError): void;
  onUpdate?: (update: ShellOutputUpdate) => void;
  failed?: ExecutorError;
}

function aborted(method: Method): ExecutorError {
  return method === 'exec'
    ? execError('aborted', 'aborted')
    : fileError('aborted', 'aborted');
}

function closedBy(close: ExecClose): ExecutorError {
  const said = close.status?.message ?? close.reason;
  return protocolError(
    'closed',
    `executor stream closed (${close.code}${said ? ` ${said}` : ''})`,
  );
}

export class ExecutorClient {
  readonly closed: Promise<ExecClose>;
  private greeting: Hello | null = null;
  private readonly clock: Clock;
  private readonly fields: Record<string, unknown>;
  private readonly writer: WritableStreamDefaultWriter<Uint8Array>;
  private readonly encoder = new TextEncoder();
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private ended: ExecutorError | null = null;
  private pinger: Handle | null = null;
  private hostRequestHandler: {
    observer?: CrewObserver;
    run: (req: CredRequest) => Promise<CredResponse>;
  } | null = null;

  private constructor(
    private readonly exec: ExecStream,
    private readonly opts: ExecutorOptions,
  ) {
    this.clock = opts.clock ?? systemClock;
    this.fields = opts.fields ?? {};
    this.writer = exec.stdin.getWriter();
    this.closed = exec.closed.then((close) => {
      this.end(closedBy(close));
      return close;
    });
    void this.read();
  }

  static async connect(
    exec: ExecStream,
    opts: ExecutorOptions,
  ): Promise<ExecutorClient> {
    const client = new ExecutorClient(exec, opts);
    try {
      const hello = await client.bounded(
        client.call('hello', {}),
        opts.helloTimeoutMs ?? HELLO_TIMEOUT_MS,
        'hello',
      );
      if (hello.protocol !== PROTOCOL_VERSION) {
        throw protocolError(
          'mismatch',
          `executor speaks protocol ${hello.protocol}, Crew speaks ${PROTOCOL_VERSION}`,
        );
      }
      if (hello.epoch !== opts.epoch) {
        throw protocolError(
          'mismatch',
          `executor answered for epoch ${hello.epoch}, not ${opts.epoch}`,
        );
      }
      client.greeting = hello;
    } catch (error) {
      await client.close();
      throw error;
    }
    client.schedulePing();
    return client;
  }

  get hello(): Hello {
    if (!this.greeting) throw new Error('executor is not connected');
    return this.greeting;
  }

  get isClosed(): boolean {
    return this.ended !== null;
  }

  get failure(): ExecutorError | null {
    return this.ended;
  }

  call<M extends Method>(
    method: M,
    params: Params<M>,
    options: CallOptions = {},
  ): Promise<Result<M>> {
    if (this.ended) return Promise.reject(this.ended);
    const { signal } = options;
    if (signal?.aborted) return Promise.reject(aborted(method));
    const id = this.nextId++;
    const line = encode({ id, method, params });
    const max = this.greeting?.limits.maxRequestBytes;
    if (max !== undefined && Buffer.byteLength(line) > max) {
      return Promise.reject(
        protocolError('too_large', `${method} is over ${max} bytes`),
      );
    }
    return new Promise<Result<M>>((resolve, reject) => {
      const onAbort = () => this.notify('cancel', { id });
      const settled = () => signal?.removeEventListener('abort', onAbort);
      this.pending.set(id, {
        onUpdate: options.onUpdate,
        resolve: (value) => {
          settled();
          resolve(value as Result<M>);
        },
        reject: (error) => {
          settled();
          reject(error);
        },
      });
      signal?.addEventListener('abort', onAbort, { once: true });
      this.write(line);
    });
  }

  async close(): Promise<void> {
    if (!this.ended) {
      const line = encode({ method: 'shutdown', params: {} });
      await this.bounded(
        this.writer.write(this.encoder.encode(line)),
        CLOSE_GRACE_MS,
        'shutdown',
      ).catch(() => {});
    }
    this.end(protocolError('closed', 'executor closed by Crew'));
    this.exec.close();
  }

  private schedulePing(): void {
    if (this.ended) return;
    const every = Math.min(
      this.opts.pingEveryMs ?? Number.POSITIVE_INFINITY,
      this.hello.watchdogMs / 3,
    );
    this.pinger = this.clock.after(every, () => void this.ping());
  }

  private async ping(): Promise<void> {
    this.pinger = null;
    if (this.ended) return;
    try {
      await this.bounded(this.call('ping', {}), this.hello.watchdogMs, 'ping');
    } catch (error) {
      if (this.ended) return;
      this.opts.log.warn('executor stopped answering pings', {
        ...this.fields,
        error: plain(error),
      });
      this.end(protocolError('unresponsive', plain(error)));
      this.exec.close();
      return;
    }
    this.schedulePing();
  }

  private bounded<T>(request: Promise<T>, ms: number, label: string) {
    let timer: Handle | null = null;
    const timedOut = new Promise<never>((_, reject) => {
      timer = this.clock.after(ms, () =>
        reject(
          protocolError('unresponsive', `${label} got no answer in ${ms}ms`),
        ),
      );
    });
    return Promise.race([request, timedOut]).finally(() => {
      if (timer) this.clock.cancel(timer);
    });
  }

  setHostRequestHandler(
    handler: ((req: CredRequest) => Promise<CredResponse>) | null,
    observer?: CrewObserver,
  ): () => boolean {
    const binding = handler ? { run: handler, observer } : null;
    this.hostRequestHandler = binding;
    return () => !this.ended && this.hostRequestHandler === binding;
  }

  private write(line: string): void {
    this.writer.write(this.encoder.encode(line)).catch((error) => {
      this.end(
        protocolError('closed', `executor stream failed: ${plain(error)}`),
      );
    });
  }

  private notify<N extends keyof Notifications>(
    method: N,
    params: Notifications[N],
  ): void {
    if (!this.ended) this.write(encode({ method, params }));
  }

  private async read(): Promise<void> {
    const splitter = new LineSplitter(
      MAX_MESSAGE_BYTES,
      (line) => this.onLine(line),
      () => {
        this.end(
          protocolError('too_large', 'executor sent an oversized message'),
        );
        this.exec.close();
      },
    );
    const reader = this.exec.stdout.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        splitter.push(value);
      }
    } catch {}
    await Promise.race([this.closed, this.clock.sleep(CLOSE_GRACE_MS)]);
    this.end(protocolError('closed', 'executor output ended'));
  }

  private onLine(line: string): void {
    let message: {
      type?: string;
      req?: string;
      method?: string;
      params?: unknown;
      id?: number;
      result?: unknown;
      error?: WireError;
    };
    try {
      message = JSON.parse(line);
    } catch {
      this.opts.log.warn('executor sent a line that is not JSON', this.fields);
      return;
    }
    if (
      message.type === 'host.request' &&
      message.method === 'cred.request' &&
      typeof message.req === 'string'
    ) {
      const reqId = message.req;
      const req = (message.params ?? {}) as CredRequest;
      const handler = this.hostRequestHandler;
      const finish = beginCrewObservation(
        this.exec,
        handler?.observer,
        req.kind,
      );
      const run = handler
        ? handler.run(req).catch(
            (error: unknown): CredResponse => ({
              ok: false,
              error: plain(error),
            }),
          )
        : Promise.resolve<CredResponse>({
            ok: false,
            error: 'credential broker not attached for this turn',
          });
      void run.then((result) => {
        const current = !this.ended && handler === this.hostRequestHandler;
        if (!this.ended) {
          this.write(
            encode({
              type: 'host.response',
              req: reqId,
              result: current
                ? result
                : { ok: false, error: 'credential lease has ended' },
            }),
          );
        }
        finish?.(current && result.ok);
      });
      return;
    }
    if (message.method === 'exec.update') {
      const updateParams = message.params as
        | { id?: number; update?: ShellOutputUpdate }
        | undefined;
      this.onUpdate(updateParams?.id, updateParams?.update);
      return;
    }
    const pending =
      message.id === undefined ? undefined : this.pending.get(message.id);
    if (!pending || message.id === undefined) {
      this.opts.log.warn('executor answered an unknown call', {
        ...this.fields,
        id: message.id ?? null,
      });
      return;
    }
    this.pending.delete(message.id);
    if (pending.failed) pending.reject(pending.failed);
    else if (message.error) pending.reject(new ExecutorError(message.error));
    else pending.resolve(message.result);
  }

  private onUpdate(id: number | undefined, update?: ShellOutputUpdate): void {
    const pending = id === undefined ? undefined : this.pending.get(id);
    if (!pending?.onUpdate || pending.failed || !update || id === undefined) {
      return;
    }
    try {
      pending.onUpdate(update);
    } catch (error) {
      pending.failed = execError('callback_error', plain(error));
      this.notify('cancel', { id });
    }
  }

  private end(error: ExecutorError): void {
    if (this.ended) return;
    this.ended = error;
    if (this.pinger) this.clock.cancel(this.pinger);
    this.pinger = null;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}
