import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@earendil-works/chord/context';
import {
  type ExecutionEnv,
  ExecutionError,
  err,
  FileError,
} from '@earendil-works/pi-durable/env';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { type ThreadRef, threadKey } from '../src/channel.ts';
import type {
  EphemeralSandboxHandle,
  EphemeralSandboxOptions,
  Executor,
  LeaseEvent,
  TeardownReason,
  ThreadExecutor,
  ThreadExecutorHooks,
  TurnLease,
  TurnLeaseOptions,
  TurnLeaseSummary,
} from '../src/lease.ts';
import type { Profile } from '../src/profiles.ts';

const LOCAL = new Set(['cwd', 'absolutePath', 'joinPath', 'cleanup']);

export interface LocalExecutorOptions {
  readonly root: string;
  readonly events?: readonly LeaseEvent[];
  readonly hold?: (method: string, args: unknown[]) => Promise<void> | null;
  readonly holdPastAbort?: boolean;
}

async function heldUntilAbort(
  held: Promise<void>,
  context: Context,
): Promise<boolean> {
  const signal = context.abortSignal;
  if (!signal) return held.then(() => true);
  if (signal.aborted) return false;
  let onAbort = () => {};
  const aborted = new Promise<false>((resolve) => {
    onAbort = () => resolve(false);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([held.then(() => true as const), aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export class LocalExecutor implements Executor {
  readonly log: string[] = [];
  readonly calls: { method: string; path: string | null }[] = [];
  readonly released: { key: string; reason: TeardownReason }[] = [];
  readonly profiles: { key: string; profile: string }[] = [];
  readonly ephemerals: {
    parentKey: string;
    subagentId: string;
    profile: string;
    sandboxName: string;
    root: string;
    closed: boolean;
  }[] = [];
  private readonly threads = new Map<string, LocalThreadExecutor>();
  private ephemeralSeq = 0;

  constructor(readonly options: LocalExecutorOptions) {}

  get acquisitions(): number {
    return this.log.filter((entry) => entry === 'acquire').length;
  }

  thread(
    ref: ThreadRef,
    hooks: ThreadExecutorHooks,
    profile: Profile,
  ): ThreadExecutor {
    const key = threadKey(ref);
    this.profiles.push({ key, profile: profile.id });
    const known = this.threads.get(key);
    if (known) {
      known.hooks = hooks;
      return known;
    }
    const made = new LocalThreadExecutor(this, key, hooks);
    this.threads.set(key, made);
    return made;
  }

  of(key: string): LocalThreadExecutor | undefined {
    return this.threads.get(key);
  }

  async ephemeralSandbox(
    options: EphemeralSandboxOptions,
  ): Promise<EphemeralSandboxHandle> {
    const seq = ++this.ephemeralSeq;
    const sandboxName = `local-sub-${seq}`;
    const parentKey = threadKey(options.parentRef);
    const dir = mkdtempSync(join(tmpdir(), `mate-sub-${seq}-`));
    this.log.push(`ephemeral:open:${options.profile.id}`);
    const entry = {
      parentKey,
      subagentId: options.subagentId,
      profile: options.profile.id,
      sandboxName,
      root: dir,
      closed: false,
    };
    this.ephemerals.push(entry);
    options.onEvent?.({
      kind: 'ready',
      sandbox: sandboxName,
      source: 'fresh',
    });
    const envFor = (cwd: string): ExecutionEnv => {
      const node = new NodeExecutionEnv({ cwd });
      return new Proxy(node, {
        get: (target, property, receiver) => {
          if (property === 'id') return sandboxName;
          const value = Reflect.get(target, property, receiver);
          if (typeof value !== 'function' || LOCAL.has(String(property))) {
            return typeof value === 'function' ? value.bind(target) : value;
          }
          const method = String(property);
          return async (...args: unknown[]) => {
            const path = typeof args[0] === 'string' ? args[0] : null;
            if (entry.closed) {
              return method === 'exec'
                ? err(new ExecutionError('unknown', 'ephemeral sandbox closed'))
                : err(
                    new FileError(
                      'unknown',
                      'ephemeral sandbox closed',
                      path ?? undefined,
                    ),
                  );
            }
            this.calls.push({ method, path });
            return value.apply(target, args);
          };
        },
      });
    };
    return {
      sandboxName,
      env: envFor(dir),
      envFor,
      close: async () => {
        if (entry.closed) return;
        entry.closed = true;
        this.log.push(`ephemeral:close:${options.profile.id}`);
        rmSync(dir, { recursive: true, force: true });
      },
    };
  }

  async release(ref: ThreadRef, reason: TeardownReason): Promise<void> {
    const key = threadKey(ref);
    this.released.push({ key, reason });
    this.log.push(`release:${reason}`);
    const thread = this.threads.get(key);
    if (thread?.sandbox) thread.hooks.onSandboxGone(reason);
    this.threads.delete(key);
  }

  async ensureSpares(): Promise<void> {}

  async start(): Promise<readonly ThreadRef[]> {
    return [];
  }

  async shutdown(): Promise<void> {
    for (const thread of this.threads.values()) await thread.lease?.abandon();
  }
}

export class LocalThreadExecutor implements ThreadExecutor {
  readonly env: ExecutionEnv;
  lease: LocalLease | null = null;
  sandbox: string | null = null;
  private readonly envId: string;

  constructor(
    readonly owner: LocalExecutor,
    readonly key: string,
    public hooks: ThreadExecutorHooks,
  ) {
    const base = new NodeExecutionEnv({ cwd: owner.options.root });
    this.envId = base.id;
    this.env = this.facade(base);
  }

  envFor(cwd: string): ExecutionEnv {
    return this.facade(new NodeExecutionEnv({ cwd }));
  }

  beginTurn(options: TurnLeaseOptions): TurnLease {
    if (this.lease && !this.lease.over) {
      throw new Error('a lease is already open for this thread');
    }
    this.lease = new LocalLease(this, options);
    return this.lease;
  }

  private facade(node: NodeExecutionEnv): ExecutionEnv {
    return new Proxy(node, {
      get: (target, property, receiver) => {
        if (property === 'id') return this.envId;
        const value = Reflect.get(target, property, receiver);
        if (typeof value !== 'function' || LOCAL.has(String(property))) {
          return typeof value === 'function' ? value.bind(target) : value;
        }
        const method = String(property);
        return async (...args: unknown[]) => {
          const context = args.at(-1) as Context;
          const path = typeof args[0] === 'string' ? args[0] : null;
          this.owner.calls.push({ method, path });
          const failure = await (this.lease?.client() ?? 'no turn is running');
          if (failure) {
            return method === 'exec'
              ? err(new ExecutionError('unknown', failure))
              : err(new FileError('unknown', failure, path ?? undefined));
          }
          if (method === 'exec') {
            context.abortSignal?.addEventListener('abort', () =>
              this.owner.log.push('exec-aborted'),
            );
          }
          const held = this.owner.options.hold?.(method, args);
          if (
            held &&
            !(await (this.owner.options.holdPastAbort
              ? held.then(() => true)
              : heldUntilAbort(held, context)))
          ) {
            return method === 'exec'
              ? err(new ExecutionError('aborted', 'aborted'))
              : err(new FileError('unknown', 'aborted', path ?? undefined));
          }
          return value.apply(target, args);
        };
      },
    });
  }
}

export class LocalLease implements TurnLease {
  over = false;
  private acquired: Promise<string | null> | null = null;
  private stamped = false;

  constructor(
    private readonly thread: LocalThreadExecutor,
    private readonly options: TurnLeaseOptions,
  ) {}

  client(): Promise<string | null> {
    if (this.over) return Promise.resolve('the lease is over');
    this.acquired ??= this.acquire();
    return this.acquired;
  }

  private async acquire(): Promise<string | null> {
    const { owner } = this.thread;
    owner.log.push('acquire');
    const name = `local-${owner.acquisitions}`;
    const events = owner.options.events ?? [
      { kind: 'connecting' },
      { kind: 'ready', sandbox: name, source: 'fresh' },
    ];
    for (const event of events) {
      this.options.onEvent(event);
      if (event.kind === 'failed') return event.error;
    }
    this.thread.sandbox = name;
    this.stamped = true;
    this.thread.hooks.onSandbox(name);
    return null;
  }

  async warm(): Promise<void> {
    this.thread.owner.log.push('warm');
  }

  async finish(): Promise<TurnLeaseSummary> {
    if (!this.over) {
      this.over = true;
      this.thread.owner.log.push('finish');
    }
    return {
      source: this.acquired ? 'fresh' : 'none',
      sandbox: this.thread.sandbox,
      stamped: this.stamped,
      meter: null,
    };
  }

  async abandon(): Promise<void> {
    if (this.over) return;
    this.over = true;
    this.thread.owner.log.push('abandon');
  }
}
