import type { Usage } from '@repo/mate-hands/protocol';
import { prepareAgentWorkspace } from './agent-workspace.ts';
import type { ThreadRef } from './channel.ts';
import type { Clock, Handle } from './clock.ts';
import {
  type Credentials,
  STAMP_TIMEOUT_MS,
  type TurnCredentials,
} from './credentials.ts';
import type { ExecutorClient } from './executor.ts';
import {
  ExecutorEnv,
  ExecutorImageTooOld,
  type ExecutorLink,
  type ExecutorTarget,
  type LeaseAccess,
  LeaseFailure,
  SandboxGone,
} from './executor-env.ts';
import {
  ABANDON_BUDGET_MS,
  type ExecutorDropReason,
  type ExecutorInstruments,
  type LeaseEvent,
  type MintStep,
  type OnMintStep,
  type SandboxSource,
  type ThreadExecutor,
  type ThreadExecutorHooks,
  type TurnLease,
  type TurnLeaseOptions,
  type TurnLeaseSummary,
  type TurnSandboxSource,
} from './lease.ts';
import { type Log, plain } from './log.ts';
import { LANES, type Lane, laneOf, type Profile } from './profiles.ts';
import type { Skill } from './skills.ts';
import {
  type MintSteps,
  type SandboxMeter,
  usageBetween,
} from './turn-meter.ts';

export const PREEMPT_IDLE_MS = 300_000;
export const MAX_ACQUIRES_PER_TURN = 2;
export const STATS_TIMEOUT_MS = 2_000;

export interface ClaimRef {
  readonly name: string;
  readonly uid: string;
}

export interface SandboxHandle extends ExecutorTarget {
  readonly claim: ClaimRef;
  readonly podUid: string;
  readonly source: SandboxSource;
  readonly shape?: string | null;
}

interface Holder {
  readonly lane: Lane;
  busy: number;
  lastUsed: number;
  evicting: boolean;
}

interface Waiter {
  readonly key: string;
  readonly lane: Lane;
  ahead: number;
  resolve(): void;
  reject(reason: unknown): void;
  onWaiting?(ahead: number): void;
  detach(): void;
}

export interface SlotsOptions {
  capacity(): number | null;
  readonly clock: Clock;
  readonly log: Log;
  readonly metrics?: ExecutorInstruments;
  evict(key: string, wanted: () => boolean): Promise<boolean>;
}

const MAX_CHILDREN_PER_THREAD = 3;

export function assertEphemeralCapacity(
  active: ReadonlySet<{ parentKey: string }>,
  parentKey: string,
  poolLimit = 3,
): void {
  if (active.size >= poolLimit) {
    throw new Error(
      `at most ${poolLimit} ephemeral subagent sandboxes may run at once`,
    );
  }
  if (
    [...active].filter((item) => item.parentKey === parentKey).length >=
    MAX_CHILDREN_PER_THREAD
  ) {
    throw new Error(
      `at most ${MAX_CHILDREN_PER_THREAD} ephemeral subagent sandboxes may run per thread at once`,
    );
  }
}

export class SandboxSlots {
  private readonly holders = new Map<string, Holder>();
  private readonly waiters: Waiter[] = [];
  private timer: Handle | null = null;
  private eviction: Promise<void> | null = null;

  constructor(private readonly opts: SlotsOptions) {
    opts.metrics?.sandboxesLive(0);
    for (const lane of LANES) opts.metrics?.sandboxWaiters(0, lane);
  }

  holds(key: string): boolean {
    return this.holders.has(key);
  }

  take(
    key: string,
    options: {
      lane?: Lane;
      signal?: AbortSignal;
      onWaiting?(ahead: number): void;
    } = {},
  ): Promise<void> {
    const { signal } = options;
    const lane = options.lane ?? 'interactive';
    if (signal?.aborted) return Promise.reject(signal.reason);
    const held = this.holders.get(key);
    if (held?.evicting && this.eviction) {
      return settledOrAborted(this.eviction, signal).then(() =>
        this.take(key, options),
      );
    }
    if (held) return Promise.resolve();
    if (this.waiters.length === 0 && this.free()) {
      this.hold(key, lane);
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const at = this.waiters.indexOf(waiter);
        if (at >= 0) this.waiters.splice(at, 1);
        reject(signal?.reason);
        this.pump();
      };
      const waiter: Waiter = {
        key,
        lane,
        ahead: -1,
        resolve,
        reject,
        onWaiting: options.onWaiting,
        detach: () => signal?.removeEventListener('abort', onAbort),
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const automation = this.waiters.findIndex((w) => w.lane === 'automation');
      if (lane === 'interactive' && automation >= 0) {
        this.waiters.splice(automation, 0, waiter);
      } else {
        this.waiters.push(waiter);
      }
      this.pump();
    });
  }

  register(key: string, lane: Lane = 'interactive'): void {
    if (this.holders.has(key)) return;
    this.hold(key, lane);
  }

  use(key: string): (() => void) | null {
    const holder = this.holders.get(key);
    if (!holder) return null;
    holder.busy += 1;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      if (this.holders.get(key) !== holder) return;
      holder.busy -= 1;
      if (holder.busy === 0) holder.lastUsed = this.opts.clock.now();
      this.pump();
    };
  }

  release(key: string): void {
    if (!this.holders.delete(key)) return;
    this.pump();
  }

  recheck(): void {
    this.pump();
  }

  private free(): boolean {
    const cap = this.opts.capacity();
    return cap === null || this.holders.size < cap;
  }

  private hold(key: string, lane: Lane): void {
    this.holders.set(key, {
      lane,
      busy: 0,
      lastUsed: this.opts.clock.now(),
      evicting: false,
    });
    this.report();
  }

  private pump(): void {
    if (this.timer) this.opts.clock.cancel(this.timer);
    this.timer = null;
    while (this.waiters.length > 0) {
      const head = this.waiters[0] as Waiter;
      if (!this.holders.has(head.key)) {
        if (!this.free()) {
          if (!this.eviction) this.preempt();
          break;
        }
        this.hold(head.key, head.lane);
      }
      this.waiters.shift();
      head.detach();
      head.resolve();
    }
    this.report();
  }

  private preempt(): void {
    const now = this.opts.clock.now();
    const head = this.waiters[0];
    let victim: [string, Holder] | null = null;
    let soonest = Number.POSITIVE_INFINITY;
    for (const entry of this.holders) {
      const [, holder] = entry;
      if (head?.lane === 'automation' && holder.lane === 'interactive') {
        continue;
      }
      if (holder.busy > 0 || holder.evicting) continue;
      soonest = Math.min(soonest, holder.lastUsed + PREEMPT_IDLE_MS);
      if (now - holder.lastUsed < PREEMPT_IDLE_MS) continue;
      if (!victim || holder.lastUsed < victim[1].lastUsed) victim = entry;
    }
    if (!victim) {
      if (Number.isFinite(soonest)) {
        this.timer = this.opts.clock.after(soonest - now, () => {
          this.timer = null;
          this.pump();
        });
      }
      return;
    }
    const [key, holder] = victim;
    holder.evicting = true;
    const wanted = () => {
      const next = this.waiters[0];
      return (
        Boolean(next) &&
        !(next?.lane === 'automation' && holder.lane === 'interactive')
      );
    };
    this.eviction = this.opts
      .evict(key, wanted)
      .catch((error: unknown) => {
        this.opts.log.warn('could not preempt an idle sandbox', {
          thread: key,
          error: plain(error),
        });
        return false;
      })
      .then((evicted) => {
        this.eviction = null;
        holder.evicting = false;
        if (evicted) {
          if (this.holders.get(key) === holder) this.holders.delete(key);
        } else if (wanted()) {
          holder.lastUsed = this.opts.clock.now();
        }
        this.pump();
      });
  }

  private report(): void {
    this.waiters.forEach((waiter, ahead) => {
      if (waiter.ahead === ahead) return;
      waiter.ahead = ahead;
      try {
        waiter.onWaiting?.(ahead);
      } catch {}
    });
    this.opts.metrics?.sandboxesLive(this.holders.size);
    for (const lane of LANES) {
      this.opts.metrics?.sandboxWaiters(
        this.waiters.filter((waiter) => waiter.lane === lane).length,
        lane,
      );
    }
  }
}

export interface LeaseDeps {
  idle?(thread: ThreadExecutorImpl): void;
  pendingSuspend?(key: string): Promise<unknown> | undefined;
  readonly skills?: (profile: Profile) => readonly Skill[];
  readonly log: Log;
  readonly clock: Clock;
  readonly metrics?: ExecutorInstruments;
  readonly slots: SandboxSlots;
  readonly credentials: Credentials;
  readonly workspace: string;
  readonly home: string;
  acquire(
    ref: ThreadRef,
    profile: Profile,
    onStep: OnMintStep,
  ): Promise<SandboxHandle>;
  find(ref: ThreadRef, profile: Profile): Promise<SandboxHandle | null>;
  link(handle: SandboxHandle): ExecutorLink;
  slide(claim: ClaimRef): Promise<void>;
  lose(claim: ClaimRef): Promise<void>;
  discard(claim: ClaimRef): Promise<void>;
}

export class ThreadExecutorImpl implements ThreadExecutor {
  readonly env: ExecutorEnv;
  holding: string | null;
  released = false;
  private acquiring: Promise<SandboxHandle> | null = null;
  private lease: TurnLeaseImpl | null = null;

  constructor(
    readonly ref: ThreadRef,
    readonly key: string,
    public hooks: ThreadExecutorHooks,
    private readonly deps: LeaseDeps,
    public profile: Profile,
    holding: string | null = null,
  ) {
    this.holding = holding;
    this.env = new ExecutorEnv({
      cwd: deps.workspace,
      home: deps.home,
      clock: deps.clock,
      metrics: deps.metrics,
      lease: () => this.lease,
    });
  }

  get openLease(): TurnLeaseImpl | null {
    return this.lease;
  }

  get busy(): boolean {
    return this.acquiring !== null;
  }

  beginTurn(
    options: TurnLeaseOptions,
    profile: Profile = this.profile,
  ): TurnLease {
    if (this.lease) {
      throw new Error(`a turn is already running in thread ${this.key}`);
    }
    if (profile.id !== this.profile.id)
      throw new Error('an open thread cannot change agents');
    this.profile = profile;
    const lease = new TurnLeaseImpl(this, options, this.deps);
    this.lease = lease;
    return lease;
  }

  envFor(cwd: string): ExecutorEnv {
    return new ExecutorEnv({
      id: this.env.id,
      cwd,
      home: this.deps.home,
      clock: this.deps.clock,
      metrics: this.deps.metrics,
      lease: () => this.lease,
    });
  }

  ended(lease: TurnLeaseImpl): void {
    if (this.lease !== lease) return;
    this.lease = null;
    if (!this.released && this.holding) this.deps.idle?.(this);
  }

  acquire(onStep: OnMintStep): Promise<SandboxHandle> {
    if (this.acquiring && this.profile.team) {
      return this.acquiring.then(() => this.acquire(onStep));
    }
    this.acquiring ??= this.run(onStep).finally(() => {
      this.acquiring = null;
    });
    return this.acquiring;
  }

  found(handle: SandboxHandle): void {
    this.holding = handle.sandbox;
    this.tell((hooks) => hooks.onSandbox(handle.sandbox, handle.pod));
  }

  gone(name: string): void {
    if (this.holding === name) this.holding = null;
  }

  tell(say: (hooks: ThreadExecutorHooks) => void): void {
    try {
      say(this.hooks);
    } catch (error) {
      this.deps.log.warn('a thread hook threw', {
        thread: this.key,
        error: plain(error),
      });
    }
  }

  private async run(onStep: OnMintStep): Promise<SandboxHandle> {
    const done = this.deps.slots.use(this.key);
    try {
      const handle = await this.deps.acquire(this.ref, this.profile, onStep);
      if (this.released) {
        await this.deps.discard(handle.claim);
        throw new Error('the thread was put away while its sandbox started');
      }
      this.found(handle);
      return handle;
    } catch (error) {
      if (!this.holding) this.deps.slots.release(this.key);
      throw error;
    } finally {
      done?.();
    }
  }
}

type State =
  'idle' | 'acquiring' | 'connecting' | 'stamping' | 'ready' | 'failed';

const TURN_OVER = 'the turn is over';

export class TurnLeaseImpl implements TurnLease, LeaseAccess {
  private state: State = 'idle';
  private closed = false;
  private pending: Promise<ExecutorClient | LeaseFailure> | null = null;
  private target: SandboxHandle | null = null;
  private link: ExecutorLink | null = null;
  private stampedPod: string | null = null;
  private stamping: Promise<void> | null = null;
  private failure: string | null = null;
  private acquisitions = 0;
  private announced = false;
  private source: SandboxSource | null = null;
  private minting: { source: SandboxSource; mintMs: number } | null = null;
  private mint: { mintMs: number; mintSteps: MintSteps } | null = null;
  private before: Usage | null = null;
  private terminal: Promise<TurnLeaseSummary> | null = null;
  private busy: (() => void) | null;
  private readonly creds: TurnCredentials;
  private readonly over = new AbortController();

  constructor(
    private readonly thread: ThreadExecutorImpl,
    private readonly options: TurnLeaseOptions,
    private readonly deps: LeaseDeps,
  ) {
    this.busy = deps.slots.use(thread.key);
    this.creds = deps.credentials.turn(
      thread.profile,
      options.turnContext,
      options,
    );
  }

  client(
    signal: AbortSignal | undefined,
  ): Promise<ExecutorClient | LeaseFailure> {
    if (this.closed) return Promise.resolve(new LeaseFailure(TURN_OVER));
    if (this.failure) return Promise.resolve(new LeaseFailure(this.failure));
    const live = this.state === 'ready' ? this.link?.current() : null;
    if (live) return Promise.resolve(live);
    const signals = [signal, this.options.signal];
    if (signals.some((s) => s?.aborted)) {
      return Promise.resolve(new LeaseFailure('aborted', true));
    }
    this.pending ??= this.advance().finally(() => {
      this.pending = null;
    });
    return raceAborts(this.pending, signals);
  }

  current(): ExecutorClient | null {
    return this.link?.current() ?? null;
  }

  drop(client: ExecutorClient, reason: ExecutorDropReason): void {
    this.link?.drop(client, reason);
  }

  async warm(): Promise<void> {
    if (this.closed || this.target) return;
    const { deps, thread } = this;
    try {
      const found = await deps.find(thread.ref, thread.profile);
      if (!found || this.closed || this.target) return;
      deps.slots.register(thread.key, laneOf(thread.profile));
      this.markBusy();
      thread.found(found);
      this.target = found;
      this.source = found.source;
      this.link = deps.link(found);
      await this.link.get();
    } catch (error) {
      if (this.closed) return;
      deps.log.warn('could not reconnect to the sandbox before a resume', {
        thread: thread.key,
        error: plain(error),
      });
      const link = this.link;
      this.target = null;
      this.link = null;
      await link?.close();
    }
  }

  finish(): Promise<TurnLeaseSummary> {
    this.close();
    this.terminal ??= this.wrapUp();
    return this.terminal;
  }

  abandon(): Promise<void> {
    this.close();
    this.terminal ??= this.giveUp();
    return within(
      this.deps.clock,
      this.terminal.then(() => {}),
      ABANDON_BUDGET_MS,
    );
  }

  private close(): void {
    this.closed = true;
    this.link?.seal();
    this.creds.seal();
    this.over.abort(new Error(TURN_OVER));
  }

  private markBusy(): void {
    const was = this.busy;
    this.busy = this.deps.slots.use(this.thread.key);
    was?.();
  }

  private async advance(): Promise<ExecutorClient | LeaseFailure> {
    try {
      if (!this.target) {
        const failed = await this.acquire();
        if (failed) return failed;
      }
      const target = this.target as SandboxHandle;
      const link = this.link as ExecutorLink;
      if (!this.announced) this.emit({ kind: 'connecting' });
      this.state = 'connecting';
      let client: ExecutorClient;
      try {
        client = await link.get();
      } catch (error) {
        return this.unreachable(error);
      }
      if (this.minting) {
        this.deps.metrics?.minted('ok', this.minting);
        this.minting = null;
      }
      if (this.closed) return new LeaseFailure(TURN_OVER);
      const workspace = this.thread.profile.workspace;
      try {
        await this.stamp(target, client);
        if (this.closed) return new LeaseFailure(TURN_OVER);
        if (workspace && !this.announced) {
          await prepareAgentWorkspace(
            client,
            this.creds,
            workspace,
            this.deps.skills?.(this.thread.profile) ?? [],
            AbortSignal.any([this.over.signal, this.options.signal]),
          );
        }
      } catch (error) {
        if (!workspace) throw error;
        this.creds.seal();
        await this.creds.revoke();
        this.thread.gone(target.sandbox);
        await this.deps.discard(target.claim);
        this.thread.tell((hooks) => hooks.onSandboxGone('lost'));
        return this.fail(plain(error));
      }
      if (this.closed) return new LeaseFailure(TURN_OVER);
      if (!this.announced) this.before ??= await this.sample(client);
      if (this.closed) return new LeaseFailure(TURN_OVER);
      this.state = 'ready';
      if (!this.announced) {
        this.announced = true;
        this.source = target.source;
        this.emit({
          kind: 'ready',
          sandbox: target.sandbox,
          source: target.source,
        });
      }
      return client;
    } catch (error) {
      this.deps.log.error('the lease failed unexpectedly', {
        thread: this.thread.key,
        error: plain(error),
      });
      return new LeaseFailure(plain(error));
    }
  }

  private async acquire(): Promise<LeaseFailure | null> {
    const { deps, thread } = this;
    if (this.acquisitions >= MAX_ACQUIRES_PER_TURN) {
      return this.fail(
        'the sandbox was lost twice this turn; the next turn starts a fresh one',
      );
    }
    this.acquisitions += 1;
    this.state = 'acquiring';
    try {
      const pending = deps.pendingSuspend?.(thread.key);
      if (pending) await pending.catch(() => {});
      await deps.slots.take(thread.key, {
        lane: laneOf(thread.profile),
        signal: AbortSignal.any([this.options.signal, this.over.signal]),
        onWaiting: (ahead) => this.emit({ kind: 'waiting', ahead }),
      });
    } catch {
      return new LeaseFailure(TURN_OVER);
    }
    if (this.closed) return new LeaseFailure(TURN_OVER);
    this.markBusy();
    const started = deps.clock.now();
    const steps: MintSteps = {};
    let step: MintStep | null = null;
    let stepAt = started;
    const mark = (next: MintStep | null) => {
      const now = deps.clock.now();
      if (step) steps[step] = (steps[step] ?? 0) + now - stepAt;
      step = next;
      stepAt = now;
    };
    let handle: SandboxHandle;
    try {
      handle = await thread.acquire((next) => {
        mark(next);
        this.emit({ kind: 'step', step: next });
      });
    } catch (error) {
      deps.metrics?.minted('mint-failed');
      return this.fail(`could not start a sandbox: ${plain(error)}`);
    }
    mark(null);
    const minted = {
      source: handle.source,
      mintMs: deps.clock.now() - started,
    };
    this.mint = { mintMs: minted.mintMs, mintSteps: steps };
    if (this.closed) {
      deps.metrics?.minted('ok', minted);
      return new LeaseFailure(TURN_OVER);
    }
    this.target = handle;
    this.link = deps.link(handle);
    this.announced = false;
    this.minting = minted;
    return null;
  }

  private unreachable(error: unknown): LeaseFailure {
    if (error instanceof SandboxGone || error instanceof ExecutorImageTooOld) {
      return this.lose(error);
    }
    if (this.closed) return new LeaseFailure(TURN_OVER);
    const message = `could not reach the sandbox: ${plain(error)}`;
    if (this.announced) return new LeaseFailure(message);
    if (this.minting) {
      this.deps.metrics?.minted('connect-failed', this.minting);
      this.minting = null;
    }
    return this.fail(message);
  }

  private lose(error: unknown): LeaseFailure {
    const { deps, thread } = this;
    const target = this.target as SandboxHandle;
    if (this.minting) {
      deps.metrics?.minted('connect-failed', this.minting);
      this.minting = null;
    }
    const link = this.link;
    this.target = null;
    this.link = null;
    this.stampedPod = null;
    this.announced = false;
    this.before = null;
    this.mint = null;
    this.state = 'idle';
    void link?.close();
    thread.gone(target.sandbox);
    void deps.lose(target.claim);
    deps.log.warn('the sandbox is gone', {
      thread: thread.key,
      sandbox: target.sandbox,
      error: plain(error),
    });
    thread.tell((hooks) => hooks.onSandboxGone('lost'));
    this.emit({ kind: 'lost', sandbox: target.sandbox, error: plain(error) });
    return new LeaseFailure(
      `the sandbox ${target.sandbox} is gone, and every file in it; the next command starts a fresh sandbox`,
    );
  }

  private fail(message: string): LeaseFailure {
    this.failure = message;
    this.state = 'failed';
    this.emit({ kind: 'failed', error: message });
    return new LeaseFailure(message);
  }

  private async stamp(target: SandboxHandle, client: ExecutorClient) {
    const pod = `${target.sandbox}/${target.pod}`;
    if (this.stampedPod === pod) return;
    this.state = 'stamping';
    this.stamping = this.creds.stamp(target, client);
    try {
      await this.stamping;
    } finally {
      this.stamping = null;
    }
    this.stampedPod = pod;
  }

  private async wrapUp(): Promise<TurnLeaseSummary> {
    const { deps } = this;
    if (this.stamping) {
      await within(deps.clock, this.stamping, STAMP_TIMEOUT_MS);
    }
    const { target, link } = this;
    const usage = await this.usage(link?.current() ?? null);
    if (target) await this.creds.retire(target, link?.current() ?? null);
    await this.creds.revoke();
    await link?.close();
    if (target) {
      await deps.slide(target.claim).catch((error: unknown) =>
        deps.log.warn('shutdownTime slide failed', {
          sandbox: target.sandbox,
          error: plain(error),
        }),
      );
    }
    return this.settle(usage);
  }

  private async sample(client: ExecutorClient | null): Promise<Usage | null> {
    if (!client) return null;
    const { clock } = this.deps;
    let timer: Handle | null = null;
    const expired = new Promise<null>((resolve) => {
      timer = clock.after(STATS_TIMEOUT_MS, () => resolve(null));
    });
    try {
      return await Promise.race([
        client.call('stats', {}).catch(() => null),
        expired,
      ]);
    } finally {
      if (timer) clock.cancel(timer);
    }
  }

  private async usage(client: ExecutorClient | null) {
    if (!this.before) return null;
    const after = await this.sample(client);
    return after ? usageBetween(this.before, after) : null;
  }

  private async giveUp(): Promise<TurnLeaseSummary> {
    const { deps } = this;
    await this.creds.revoke();
    if (this.stamping) {
      await within(deps.clock, this.stamping, ABANDON_BUDGET_MS);
    }
    const { target, link } = this;
    if (target) await this.creds.retire(target, link?.current() ?? null);
    await link?.close();
    return this.settle();
  }

  private settle(usage: SandboxMeter['usage'] = null): TurnLeaseSummary {
    const { deps, thread, target, mint } = this;
    const summary: TurnLeaseSummary = {
      source: this.summarySource(),
      sandbox: target?.sandbox ?? null,
      stamped: this.creds.stamped,
      meter: target
        ? {
            shape: target.shape ?? null,
            mintMs: mint?.mintMs ?? null,
            mintSteps: mint?.mintSteps ?? {},
            usage,
          }
        : null,
    };
    deps.metrics?.turnSandbox(summary.source);
    this.busy?.();
    this.busy = null;
    if (!thread.holding && !thread.busy) deps.slots.release(thread.key);
    thread.ended(this);
    return summary;
  }

  private summarySource(): TurnSandboxSource {
    if (this.announced && this.source) return this.source;
    return this.acquisitions > 0 ? 'failed' : 'none';
  }

  private emit(event: LeaseEvent): void {
    if (this.closed) return;
    try {
      this.options.onEvent(event);
    } catch (error) {
      this.deps.log.warn('a lease listener threw', {
        thread: this.thread.key,
        error: plain(error),
      });
    }
  }
}

function raceAborts<T>(
  promise: Promise<T>,
  signals: (AbortSignal | undefined)[],
): Promise<T | LeaseFailure> {
  const live = signals.filter((s): s is AbortSignal => s !== undefined);
  if (live.length === 0) return promise;
  return new Promise((resolve) => {
    const onAbort = () => {
      cleanup();
      resolve(new LeaseFailure('aborted', true));
    };
    const cleanup = () => {
      for (const signal of live) signal.removeEventListener('abort', onAbort);
    };
    for (const signal of live) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        resolve(new LeaseFailure(plain(error)));
      },
    );
  });
}

function settledOrAborted(
  promise: Promise<unknown>,
  signal: AbortSignal | undefined,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal?.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    const done = () => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    promise.then(done, done);
  });
}

async function within(
  clock: Clock,
  promise: Promise<unknown>,
  ms: number,
): Promise<void> {
  let timer: Handle | null = null;
  const expired = new Promise<void>((resolve) => {
    timer = clock.after(ms, resolve);
  });
  try {
    await Promise.race([
      promise.then(
        () => {},
        () => {},
      ),
      expired,
    ]);
  } finally {
    if (timer) clock.cancel(timer);
  }
}
