import type { ThreadRef } from './channel.ts';
import type {
  EphemeralSandboxHandle,
  EphemeralSandboxOptions,
  Executor,
  ExecutorInstruments,
} from './lease.ts';
import { LANES, type Lane } from './profiles.ts';
import type {
  SnapshotKind,
  SnapshotRecord,
  SnapshotTrigger,
} from './snapshot-store.ts';

export class SnapshotError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 413 | 502 | 503,
    message: string,
  ) {
    super(message);
  }
}

export interface SandboxInventoryItem {
  readonly name: string;
  readonly threadId: string | null;
  readonly profile: string;
  readonly runtime: string;
  readonly ready: boolean;
  readonly cluster?: string;
  readonly operatingMode?: 'Running' | 'Suspended';
  readonly storage?: 'pvc' | 'emptyDir';
}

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
  _isPrimary: boolean,
  aggregator: PoolMetricsAggregator,
): ExecutorInstruments {
  aggregator.setLive(pool, 0);
  for (const lane of LANES) aggregator.setWaiters(pool, 0, lane);
  return {
    sandboxesLive: (count) => aggregator.setLive(pool, count),
    sandboxWaiters: (count, lane) => aggregator.setWaiters(pool, count, lane),
    spares: (ready, wanted) => target.spares(ready, wanted),
    minted: (result, sample) => target.minted(result, sample),
    executorConnected: (result, sample) =>
      target.executorConnected(result, sample),
    executorCall: (method, result, ms) =>
      target.executorCall(method, result, ms),
    executorDropped: (reason) => target.executorDropped(reason),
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
