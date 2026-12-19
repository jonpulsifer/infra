import type { ReplyAuthor, ToolCall } from './channel.ts';
import type { Clock, Handle } from './clock.ts';
import type { SandboxState } from './lease.ts';
import type { ArtifactEventPayload } from './site-tools.ts';
import type { WebMessage } from './web-store.ts';

export const RING_SIZE = 500;
export const BUS_IDLE_MS = 10 * 60_000;

export type WebEventName =
  | 'message'
  | 'working'
  | 'live'
  | 'tool'
  | 'step'
  | 'subagent'
  | 'final'
  | 'notice'
  | 'artifact'
  | 'snapshot'
  | 'presence'
  | 'state'
  | 'reset';

export interface WorkerToolGate {
  readonly run: number;
  readonly revision: number;
  readonly held: boolean;
}

export interface SubagentStreamView {
  readonly stopping?: boolean;
  readonly pendingReview?: readonly string[];
  readonly run?: number;
  readonly lastIntervention?: string;
  readonly toolGate?: WorkerToolGate;
  readonly retryRun?: number;
  readonly maxTurns?: number;
  readonly id: string;
  readonly parentId: string | null;
  readonly role: string;
  readonly agent?: string;
  readonly title: string;
  readonly model: string;
  readonly isolation: 'shared' | 'worktree' | 'ephemeral-sandbox';
  readonly mode: 'foreground' | 'background';
  readonly status: 'running' | 'idle' | 'done' | 'failed' | 'aborted';
  readonly branch?: string | null;
  readonly worktreePath?: string | null;
  readonly currentTool?: string | null;
  readonly liveText?: string;
  readonly toolCount: number;
  readonly turns: number;
  readonly costUsd: number;
  readonly costEstimated?: boolean;
  readonly totalTokens?: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly finishedAt?: string | null;
  readonly handoff?: {
    readonly summary: string;
    readonly status: 'complete' | 'partial' | 'blocked' | 'failed';
    readonly findings?: readonly string[];
    readonly filesChanged?: readonly string[];
    readonly verification?: readonly string[];
    readonly nextSteps?: readonly string[];
    readonly artifacts?: readonly string[];
    readonly rawText?: string;
    readonly source: 'structured' | 'text-fallback';
  } | null;
  readonly error?: string | null;
}

export interface WebEvent {
  readonly id: number;
  readonly event: WebEventName;
  readonly data: unknown;
}

export type Catchup =
  | { readonly reset: false; readonly events: readonly WebEvent[] }
  | { readonly reset: true; readonly head: number };

export class EventBus {
  private readonly ring: WebEvent[] = [];
  private readonly listeners = new Set<(event: WebEvent) => void>();
  private head: number;

  constructor(
    start: number,
    private readonly quiet: () => void = () => {},
  ) {
    this.head = start;
  }

  get listening(): number {
    return this.listeners.size;
  }

  emit(event: WebEventName, data: unknown): void {
    this.head += 1;
    const sent: WebEvent = { id: this.head, event, data };
    if (event === 'live' && this.ring.at(-1)?.event === 'live') this.ring.pop();
    this.ring.push(sent);
    if (this.ring.length > RING_SIZE) this.ring.shift();
    for (const listener of this.listeners) listener(sent);
    if (this.listeners.size === 0) this.quiet();
  }

  emitLive(event: WebEventName, data: unknown): void {
    const sent: WebEvent = { id: 0, event, data };
    for (const listener of this.listeners) listener(sent);
  }

  since(last: number): Catchup {
    if (last === this.head) return { reset: false, events: [] };
    const oldest = this.ring[0]?.id ?? this.head + 1;
    if (last > this.head || last < oldest - 1) {
      return { reset: true, head: this.head };
    }
    return { reset: false, events: this.ring.filter((e) => e.id > last) };
  }

  get last(): number {
    return this.head;
  }

  listen(listener: (event: WebEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      if (this.listeners.delete(listener) && this.listeners.size === 0) {
        this.quiet();
      }
    };
  }
}

export function normalizeThreadKey(idOrKey: string): string {
  if (
    idOrKey.startsWith('web:') ||
    idOrKey.startsWith('discord:') ||
    idOrKey.startsWith('slack:')
  ) {
    return idOrKey;
  }
  return `web:${idOrKey}`;
}

export interface LiveTurnSnapshot {
  readonly working: boolean;
  readonly text: string;
  readonly status: string | null;
  readonly tools: readonly ToolCall[];
  readonly steps: readonly string[];
  readonly notice: string | null;
}

interface MutableSnapshot {
  author?: ReplyAuthor;
  working: boolean;
  text: string;
  status: string | null;
  tools: Map<string, ToolCall>;
  steps: string[];
  notice: string | null;
}

interface Held {
  readonly bus: EventBus;
  quietAt: number;
  evict: Handle | null;
}

export interface SessionStreamsDeps {
  readonly clock: Clock;
  busy?(key: string): boolean;
}

export class SessionStreams {
  private readonly buses = new Map<string, Held>();
  private readonly live = new Map<string, MutableSnapshot>();
  private readonly workerMetrics = new Map<string, string>();
  private readonly sandboxes = new Map<string, string | null>();
  private readonly sandboxStates = new Map<string, SandboxState>();
  private readonly activeSnapshots = new Map<string, string | null>();
  private readonly subagents = new Map<
    string,
    Map<string, SubagentStreamView>
  >();
  private readonly lastBusy = new Map<string, boolean>();
  private busyCheck: (key: string) => boolean;

  constructor(private readonly deps: SessionStreamsDeps) {
    this.busyCheck = deps.busy ?? (() => false);
  }

  setBusy(fn: (key: string) => boolean): void {
    this.busyCheck = fn;
  }

  bus(key: string): EventBus {
    const held = this.buses.get(key);
    if (held) return held.bus;
    const { clock } = this.deps;
    const made: Held = {
      bus: new EventBus(clock.now() * 1000, () => {
        made.quietAt = clock.now();
        if (!made.evict) this.armEviction(key, made, BUS_IDLE_MS);
      }),
      quietAt: clock.now(),
      evict: null,
    };
    this.buses.set(key, made);
    this.armEviction(key, made, BUS_IDLE_MS);
    return made.bus;
  }

  holds(key: string): boolean {
    return this.buses.has(key);
  }

  snapshot(key: string): LiveTurnSnapshot | null {
    const snap = this.live.get(key);
    if (!snap) return null;
    return {
      working: snap.working,
      text: snap.text,
      status: snap.status,
      tools: [...snap.tools.values()],
      steps: [...snap.steps],
      notice: snap.notice,
    };
  }

  sandboxOf(key: string, fallback: string | null = null): string | null {
    const name = this.sandboxes.get(key);
    return name === undefined ? fallback : name;
  }

  sandboxStateOf(key: string, fallback: SandboxState = 'none'): SandboxState {
    return this.sandboxStates.get(key) ?? fallback;
  }

  activeSnapshotOf(key: string, fallback: string | null = null): string | null {
    const id = this.activeSnapshots.get(key);
    return id === undefined ? fallback : id;
  }

  workerMetricsOf(key: string): string | null {
    return this.workerMetrics.get(key) ?? null;
  }

  setSandbox(
    key: string,
    name: string | null,
    workerMetricsUrl: string | null = null,
    sandboxState?: SandboxState,
    activeSnapshotId?: string | null,
  ): void {
    if (workerMetricsUrl) this.workerMetrics.set(key, workerMetricsUrl);
    else this.workerMetrics.delete(key);
    this.sandboxes.set(key, name);
    const nextState: SandboxState = sandboxState ?? (name ? 'active' : 'none');
    this.sandboxStates.set(key, nextState);
    if (activeSnapshotId !== undefined) {
      this.activeSnapshots.set(key, activeSnapshotId);
    } else if (nextState === 'active' || nextState === 'none') {
      this.activeSnapshots.set(key, null);
    }
    if (this.holds(key)) {
      const busy = this.busyCheck(key);
      this.lastBusy.set(key, busy);
      const snapId = this.activeSnapshots.get(key) ?? null;
      this.bus(key).emitLive('state', {
        busy,
        sandbox: name,
        workerMetricsUrl,
        ...(nextState === 'suspended' || nextState === 'snapshotted'
          ? { sandboxState: nextState }
          : {}),
        ...(snapId ? { activeSnapshotId: snapId } : {}),
      });
    }
  }

  emitState(key: string, busy: boolean, sandbox?: string | null): void {
    if (!this.holds(key)) return;
    if (sandbox === undefined && this.lastBusy.get(key) === busy) return;
    this.lastBusy.set(key, busy);
    const sandboxState = this.sandboxStates.get(key);
    const activeSnapshotId = this.activeSnapshots.get(key);
    this.bus(key).emitLive(
      'state',
      sandbox !== undefined
        ? {
            busy,
            sandbox,
            ...(sandboxState === 'suspended' || sandboxState === 'snapshotted'
              ? { sandboxState }
              : {}),
            ...(activeSnapshotId ? { activeSnapshotId } : {}),
          }
        : { busy },
    );
  }

  replyAuthor(key: string): ReplyAuthor | undefined {
    return this.live.get(key)?.author;
  }

  working(key: string, author?: ReplyAuthor): void {
    const prev = this.live.get(key);
    this.live.set(key, {
      author,
      working: true,
      text: '',
      status: null,
      tools: new Map(),
      steps: [],
      notice: prev?.notice ?? null,
    });
    this.bus(key).emit('working', {});
  }

  liveUpdate(key: string, text: string, status: string | null): void {
    const snap = this.ensureSnapshot(key);
    snap.text = text;
    snap.status = status;
    this.bus(key).emit('live', { text, status });
  }

  tool(key: string, call: ToolCall): ToolCall {
    const snap = this.ensureSnapshot(key);
    const ordered = {
      ...call,
      afterSteps: snap.tools.get(call.id)?.afterSteps ?? snap.steps.length,
    };
    snap.tools.set(call.id, ordered);
    this.bus(key).emit('tool', ordered);
    return ordered;
  }

  step(key: string, text: string): void {
    const snap = this.ensureSnapshot(key);
    snap.steps.push(text);
    this.bus(key).emit('step', { text });
  }

  notice(key: string, text: string | null): void {
    if (text === null) {
      const snap = this.live.get(key);
      if (snap) {
        snap.notice = null;
        if (!snap.working) this.live.delete(key);
      }
    } else {
      const snap = this.ensureSnapshot(key, false);
      snap.notice = text;
    }
    this.bus(key).emit('notice', { text });
  }

  message(key: string, msg: WebMessage): void {
    this.bus(key).emit('message', msg);
  }

  final(key: string, msg: WebMessage): void {
    this.live.delete(key);
    this.bus(key).emit('final', msg);
  }

  artifact(key: string, payload: ArtifactEventPayload): void {
    this.bus(key).emit('artifact', payload);
  }

  snapshotEvent(key: string, payload: unknown): void {
    this.bus(key).emit('snapshot', payload);
  }

  subagent(key: string, view: SubagentStreamView): void {
    let map = this.subagents.get(key);
    if (!map) {
      map = new Map<string, SubagentStreamView>();
      this.subagents.set(key, map);
    }
    map.set(view.id, view);
    this.bus(key).emit('subagent', view);
  }

  subagentsOf(key: string): SubagentStreamView[] {
    return [...(this.subagents.get(key)?.values() ?? [])];
  }

  clearLive(key: string): void {
    this.live.delete(key);
  }

  private ensureSnapshot(key: string, working = true): MutableSnapshot {
    let snap = this.live.get(key);
    if (!snap) {
      snap = {
        working,
        text: '',
        status: null,
        tools: new Map(),
        steps: [],
        notice: null,
      };
      this.live.set(key, snap);
    } else if (working) {
      snap.working = true;
    }
    return snap;
  }

  private armEviction(key: string, held: Held, ms: number): void {
    const { clock } = this.deps;
    held.evict = clock.after(ms, () => {
      held.evict = null;
      if (held.bus.listening > 0) return;
      const left = held.quietAt + BUS_IDLE_MS - clock.now();
      if (left > 0 || this.busyCheck(key) || this.live.has(key)) {
        this.armEviction(key, held, Math.max(left, BUS_IDLE_MS / 10));
        return;
      }
      if (this.buses.get(key) === held) {
        this.buses.delete(key);
        this.lastBusy.delete(key);
        this.subagents.delete(key);
      }
    });
  }
}
