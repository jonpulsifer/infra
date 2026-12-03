import type { Clock } from './clock.ts';
import { type Log, plain } from './log.ts';

export interface SocketLike {
  addEventListener(type: string, listener: (event: unknown) => void): void;
  send(data: string): void;
  ping(): void;
  close(code?: number, reason?: string): void;
}

export interface EventPayload {
  event_id?: string;
  event_time?: number;
  team_id?: string;
  event?: Record<string, unknown>;
}

export interface SocketModeDeps {
  open(): Promise<string>;
  connect(url: string): SocketLike;
  clock: Clock;
  log: Log;
  onEvent(payload: EventPayload): void;
  claim?(eventId: string, eventTime: number): Promise<boolean>;
  answers?(payload: EventPayload): boolean;
  since: number;
  onStale?(payload: EventPayload): void;
  expected?: number;
}

export const SEEN_LIMIT = 512;
export const RECONNECT_MS = 1_000;
export const RECONNECT_MAX_MS = 30_000;
export const REPLAY_WINDOW_MS = 60 * 60_000;
export const CLAIM_TIMEOUT_MS = 3_000;
export const PING_MS = 30_000;

export class SocketMode {
  private readonly seen = new Set<string>();
  private readonly order: string[] = [];
  private socket: SocketLike | null = null;
  private admitting = Promise.resolve();
  private stopped = false;
  private backoff = RECONNECT_MS;

  constructor(private readonly deps: SocketModeDeps) {}

  async run(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.session();
      } catch (error) {
        this.deps.log.warn('slack socket failed', { error: plain(error) });
      }
      if (this.stopped) return;
      await this.deps.clock.sleep(this.backoff).catch(() => {});
      this.backoff = Math.min(this.backoff * 2, RECONNECT_MAX_MS);
    }
  }

  stop(): void {
    this.stopped = true;
    this.socket?.close(1000, 'shutting down');
  }

  private async session(): Promise<void> {
    const url = await this.deps.open();
    const socket = this.deps.connect(url);
    this.socket = socket;
    const ended = Promise.withResolvers<void>();
    socket.addEventListener('message', (event) => {
      if (this.socket !== socket) return;
      this.frame(String((event as { data?: unknown }).data));
    });
    socket.addEventListener('close', () => ended.resolve());
    socket.addEventListener('error', (event) => {
      this.deps.log.warn('slack socket error', {
        error: String((event as { message?: unknown }).message ?? 'unknown'),
      });
      ended.resolve();
    });
    let answered = true;
    socket.addEventListener('pong', () => {
      answered = true;
    });
    const { clock, log } = this.deps;
    const beat = () => {
      if (answered) {
        answered = false;
        if (this.ping(socket)) {
          timer = clock.after(PING_MS, beat);
          return;
        }
      }
      log.warn('slack socket stopped answering pings; reconnecting');
      socket.close(4000, 'no pong');
      ended.resolve();
    };
    let timer = clock.after(PING_MS, beat);
    await ended.promise;
    clock.cancel(timer);
    this.socket = null;
  }

  private ping(socket: SocketLike): boolean {
    try {
      socket.ping();
      return true;
    } catch {
      return false;
    }
  }

  private frame(raw: string): void {
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      this.deps.log.warn('slack sent a frame that is not json');
      return;
    }
    if (frame.type === 'hello') {
      this.hello(frame);
      return;
    }
    if (frame.type === 'disconnect') {
      this.deps.log.info('slack asked for a reconnect', {
        reason: frame.reason,
      });
      this.socket?.close(1000, 'reconnecting');
      return;
    }
    if (typeof frame.envelope_id === 'string') this.ack(frame.envelope_id);
    if (frame.type === 'events_api') this.event(frame.payload as EventPayload);
  }

  private hello(frame: Record<string, unknown>): void {
    this.backoff = RECONNECT_MS;
    const connections = Number(frame.num_connections ?? 0);
    const info = frame.connection_info as { app_id?: string } | undefined;
    this.deps.log.info('slack socket ready', {
      connections,
      appId: info?.app_id ?? null,
    });
    const expected = this.deps.expected ?? 1;
    if (connections !== expected) {
      this.deps.log.warn('slack is splitting events across connections', {
        connections,
        expected,
      });
    }
  }

  private event(payload: EventPayload | undefined): void {
    const id = payload?.event_id;
    if (!payload || !id || this.remember(id)) return;
    if (this.deps.answers && !this.deps.answers(payload)) {
      this.deps.onEvent(payload);
      return;
    }
    this.admitting = this.admitting
      .then(() => this.admit(payload, id))
      .catch((error) =>
        this.deps.log.warn('a slack event could not be handled', {
          eventId: id,
          error: plain(error),
        }),
      );
  }

  private async admit(payload: EventPayload, id: string): Promise<void> {
    const { clock, log } = this.deps;
    const at = (payload.event_time ?? 0) * 1000;
    if (at < clock.now() - REPLAY_WINDOW_MS) {
      this.stale(
        payload,
        id,
        'slack delivered an event past the replay window',
      );
      return;
    }
    const first = await this.claim(id, at);
    if (first === false) {
      log.info('slack redelivered an event already handled', { eventId: id });
      return;
    }
    if (first === null && at < this.deps.since) {
      this.stale(
        payload,
        id,
        'slack replayed an event from before this process',
      );
      return;
    }
    this.deps.onEvent(payload);
  }

  private async claim(id: string, at: number): Promise<boolean | null> {
    const { claim, clock, log } = this.deps;
    if (!claim) return null;
    const timer = new AbortController();
    try {
      return await Promise.race([
        claim(id, at),
        clock.sleep(CLAIM_TIMEOUT_MS, timer.signal).then(() => {
          throw new Error(`no answer in ${CLAIM_TIMEOUT_MS} ms`);
        }),
      ]);
    } catch (error) {
      log.warn('a slack event could not be claimed', {
        eventId: id,
        error: plain(error),
      });
      return null;
    } finally {
      timer.abort();
    }
  }

  private stale(payload: EventPayload, id: string, msg: string): void {
    this.deps.log.info(msg, { eventId: id });
    this.deps.onStale?.(payload);
  }

  private remember(id: string): boolean {
    if (this.seen.has(id)) return true;
    this.seen.add(id);
    this.order.push(id);
    while (this.order.length > SEEN_LIMIT) {
      const oldest = this.order.shift();
      if (oldest) this.seen.delete(oldest);
    }
    return false;
  }

  private ack(envelopeId: string): void {
    try {
      this.socket?.send(JSON.stringify({ envelope_id: envelopeId }));
    } catch (error) {
      this.deps.log.warn('slack ack failed', { error: plain(error) });
    }
  }
}
