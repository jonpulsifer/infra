import { type ThreadRef, threadKey } from './channel.ts';
import type {
  EphemeralSandboxHandle,
  EphemeralSandboxOptions,
  Executor,
  ExecutorInstruments,
  TeardownReason,
  ThreadExecutor,
  ThreadExecutorHooks,
} from './lease.ts';
import { type Log, plain } from './log.ts';
import { LANES, type Lane, type Profile } from './profiles.ts';
import type { SandboxInventoryItem } from './sandboxes.ts';
import type {
  SnapshotKind,
  SnapshotRecord,
  SnapshotTrigger,
} from './snapshot-store.ts';

export interface PoolExecutor extends Executor {
  hasStanding(key: string): boolean;
  claimKeys(): ReadonlySet<string>;
  reconcile(extraLiveKeys?: ReadonlySet<string>): Promise<void>;
  ephemeralSandbox(
    options: EphemeralSandboxOptions,
  ): Promise<EphemeralSandboxHandle>;
  suspend(ref: ThreadRef): Promise<'suspended' | 'snapshotted' | 'none'>;
  captureSnapshot(
    ref: ThreadRef,
    opts?: {
      readonly label?: string | null;
      readonly trigger?: SnapshotTrigger;
      readonly kind?: SnapshotKind;
    },
  ): Promise<SnapshotRecord>;
  restoreSnapshot(ref: ThreadRef, snapshotId: string): Promise<SnapshotRecord>;
  deleteSnapshot(ref: ThreadRef, snapshotId: string): Promise<boolean>;
  deleteThreadSnapshots(key: string): Promise<void>;
  archiveIdleSuspended(): Promise<void>;
  sweepSnapshots(): Promise<void>;
  capacityChanged(): void;
  inventory(): Promise<SandboxInventoryItem[]>;
}

export class PoolMetricsAggregator {
  private readonly live = new Map<string, number>();
  private readonly waiters = new Map<string, Record<Lane, number>>();

  constructor(private readonly target: ExecutorInstruments) {}

  capacity(cap: number | null) {
    return Array.from(this.live, ([pool, used]) => {
      const queue = this.waiters.get(pool);
      return {
        pool,
        used,
        cap,
        queued: (queue?.interactive ?? 0) + (queue?.automation ?? 0),
      };
    });
  }

  setLive(pool: string, count: number): void {
    this.live.set(pool, count);
    let total = 0;
    for (const value of this.live.values()) total += value;
    this.target.sandboxesLive(total);
  }

  setWaiters(pool: string, count: number, lane: Lane): void {
    let entry = this.waiters.get(pool);
    if (!entry) {
      entry = { interactive: 0, automation: 0 };
      this.waiters.set(pool, entry);
    }
    entry[lane] = count;
    let total = 0;
    for (const item of this.waiters.values()) total += item[lane];
    this.target.sandboxWaiters(total, lane);
  }
}

export function scopedPoolMetrics(
  target: ExecutorInstruments,
  pool: string,
  isPrimary: boolean,
  aggregator: PoolMetricsAggregator,
): ExecutorInstruments {
  aggregator.setLive(pool, 0);
  for (const lane of LANES) aggregator.setWaiters(pool, 0, lane);
  return {
    sandboxesLive: (count) => aggregator.setLive(pool, count),
    sandboxWaiters: (count, lane) => aggregator.setWaiters(pool, count, lane),
    spares: (ready, wanted) => {
      if (isPrimary) target.spares(ready, wanted);
    },
    minted: (result, sample) => target.minted(result, sample),
    executorConnected: (result, sample) =>
      target.executorConnected(result, sample),
    executorCall: (method, result, ms) =>
      target.executorCall(method, result, ms),
    executorDropped: (reason) => target.executorDropped(reason),
    crewBrokerDecision: (sample) => target.crewBrokerDecision?.(sample),
    githubTokenMinted: (result) => target.githubTokenMinted(result),
    githubTokenStamped: (result) => target.githubTokenStamped(result),
    teardown: (reason) => target.teardown(reason),
    turnSandbox: (source) => target.turnSandbox(source),
    ...(target.snapshotOp
      ? {
          snapshotOp: (op, result, bytes) =>
            target.snapshotOp?.(op, result, bytes),
        }
      : {}),
  };
}

export interface PooledExecutorOptions {
  readonly primaryName: string;
  readonly primary: PoolExecutor;
  readonly peers: ReadonlyMap<string, PoolExecutor>;
  readonly defaultPool: () => string | null;
  readonly log: Log;
}

export class PooledExecutor implements PoolExecutor {
  private readonly primaryName: string;
  private readonly primary: PoolExecutor;
  private readonly peers: ReadonlyMap<string, PoolExecutor>;
  private readonly defaultPool: () => string | null;
  private readonly log: Log;
  private readonly threadPool = new Map<string, string>();

  constructor(options: PooledExecutorOptions) {
    this.primaryName = options.primaryName;
    this.primary = options.primary;
    this.peers = options.peers;
    this.defaultPool = options.defaultPool;
    this.log = options.log;
  }

  poolNames(): readonly string[] {
    return [this.primaryName, ...this.peers.keys()];
  }

  resolvePool(profile: Profile): string {
    const wanted =
      profile.sandbox.pool ?? this.defaultPool() ?? this.primaryName;
    return this.peers.has(wanted) ? wanted : this.primaryName;
  }

  private byName(name: string): PoolExecutor {
    return this.peers.get(name) ?? this.primary;
  }

  private findExistingPool(key: string): string | null {
    const pinned = this.threadPool.get(key);
    if (pinned) return pinned;
    if (this.primary.hasStanding(key)) {
      this.threadPool.set(key, this.primaryName);
      return this.primaryName;
    }
    for (const [name, peer] of this.peers) {
      if (peer.hasStanding(key)) {
        this.threadPool.set(key, name);
        return name;
      }
    }
    return null;
  }

  private executorForThreadKey(key: string): PoolExecutor {
    const name = this.findExistingPool(key) ?? this.primaryName;
    return this.byName(name);
  }

  claimKeys(): ReadonlySet<string> {
    const keys = new Set<string>(this.primary.claimKeys());
    for (const peer of this.peers.values()) {
      for (const key of peer.claimKeys()) keys.add(key);
    }
    return keys;
  }

  hasStanding(key: string): boolean {
    return this.findExistingPool(key) !== null;
  }

  async reconcile(extraLiveKeys?: ReadonlySet<string>): Promise<void> {
    await this.primary.reconcile(extraLiveKeys);
  }

  thread(
    ref: ThreadRef,
    hooks: ThreadExecutorHooks,
    profile: Profile,
  ): ThreadExecutor {
    const key = threadKey(ref);
    const existing = this.findExistingPool(key);
    const poolName = existing ?? this.resolvePool(profile);
    this.threadPool.set(key, poolName);
    return this.byName(poolName).thread(ref, hooks, profile);
  }

  ephemeralSandbox(
    options: EphemeralSandboxOptions,
  ): Promise<EphemeralSandboxHandle> {
    const poolName = this.resolvePool(options.profile);
    return this.byName(poolName).ephemeralSandbox(options);
  }

  async release(ref: ThreadRef, reason: TeardownReason): Promise<void> {
    const key = threadKey(ref);
    const known = this.findExistingPool(key);
    this.threadPool.delete(key);
    if (known) {
      await this.byName(known).release(ref, reason);
      return;
    }
    const results = await Promise.allSettled([
      this.primary.release(ref, reason),
      ...[...this.peers.entries()].map(async ([pool, executor]) => {
        try {
          await executor.release(ref, reason);
        } catch (error) {
          this.log.warn('peer pool release failed', {
            pool,
            thread: key,
            error: plain(error),
          });
        }
      }),
    ]);
    const primaryResult = results[0];
    if (primaryResult?.status === 'rejected') throw primaryResult.reason;
  }

  suspend(ref: ThreadRef): Promise<'suspended' | 'snapshotted' | 'none'> {
    return this.executorForThreadKey(threadKey(ref)).suspend(ref);
  }

  captureSnapshot(
    ref: ThreadRef,
    opts?: {
      readonly label?: string | null;
      readonly trigger?: SnapshotTrigger;
      readonly kind?: SnapshotKind;
    },
  ): Promise<SnapshotRecord> {
    return this.executorForThreadKey(threadKey(ref)).captureSnapshot(ref, opts);
  }

  restoreSnapshot(ref: ThreadRef, snapshotId: string): Promise<SnapshotRecord> {
    return this.executorForThreadKey(threadKey(ref)).restoreSnapshot(
      ref,
      snapshotId,
    );
  }

  deleteSnapshot(ref: ThreadRef, snapshotId: string): Promise<boolean> {
    return this.executorForThreadKey(threadKey(ref)).deleteSnapshot(
      ref,
      snapshotId,
    );
  }

  async deleteThreadSnapshots(key: string): Promise<void> {
    await this.primary.deleteThreadSnapshots(key);
  }

  async ensureSpares(): Promise<void> {
    await this.primary.ensureSpares();
    for (const [pool, executor] of this.peers) {
      try {
        await executor.ensureSpares();
      } catch (error) {
        this.log.warn('peer pool spare sweep failed', {
          pool,
          error: plain(error),
        });
      }
    }
  }

  async archiveIdleSuspended(): Promise<void> {
    await this.primary.archiveIdleSuspended();
    for (const [pool, executor] of this.peers) {
      try {
        await executor.archiveIdleSuspended();
      } catch (error) {
        this.log.warn('peer pool suspend archive sweep failed', {
          pool,
          error: plain(error),
        });
      }
    }
  }

  async sweepSnapshots(): Promise<void> {
    await this.primary.sweepSnapshots();
  }

  async start(): Promise<readonly ThreadRef[]> {
    const interrupted: ThreadRef[] = [...(await this.primary.start())];
    for (const key of this.primary.claimKeys()) {
      this.threadPool.set(key, this.primaryName);
    }
    const extraLiveKeys = new Set<string>();
    let allPeersListed = true;
    for (const [pool, executor] of this.peers) {
      try {
        interrupted.push(...(await executor.start()));
        for (const key of executor.claimKeys()) {
          this.threadPool.set(key, pool);
          extraLiveKeys.add(key);
        }
      } catch (error) {
        allPeersListed = false;
        this.log.warn('peer sandbox pool could not be listed at boot', {
          pool,
          error: plain(error),
        });
      }
    }
    if (allPeersListed) {
      await this.primary.reconcile(extraLiveKeys);
    }
    return interrupted;
  }

  async shutdown(): Promise<void> {
    await Promise.allSettled([
      this.primary.shutdown(),
      ...[...this.peers.entries()].map(async ([pool, executor]) => {
        try {
          await executor.shutdown();
        } catch (error) {
          this.log.warn('peer pool shutdown failed', {
            pool,
            error: plain(error),
          });
        }
      }),
    ]);
  }

  capacityChanged(): void {
    this.primary.capacityChanged();
    for (const executor of this.peers.values()) executor.capacityChanged();
  }

  async inventory(): Promise<SandboxInventoryItem[]> {
    const primaryItems = await this.primary.inventory();
    const peerLists = await Promise.all(
      [...this.peers.entries()].map(async ([pool, executor]) => {
        try {
          return await executor.inventory();
        } catch (error) {
          this.log.warn('peer sandbox inventory unavailable', {
            pool,
            error: plain(error),
          });
          return [];
        }
      }),
    );
    return [...primaryItems, ...peerLists.flat()];
  }
}
