import type { Clock, Handle } from './clock.ts';
import { type Log, plain } from './log.ts';
import { type People, WEB_ME } from './people.ts';
import type {
  Canvas,
  HistoryMessage,
  HistoryQuery,
  Inbound,
  Notice,
  Outcome,
  Person,
  Surface,
  ThreadRef,
  ToolCall,
} from './surface.ts';
import type { WebMessage, WebStore } from './web-store.ts';

export const WEB_CHANNEL = 'web';
export const RING_SIZE = 500;
export const BUS_IDLE_MS = 10 * 60_000;

export function webRef(id: string): ThreadRef {
  return { surface: 'web', channelId: WEB_CHANNEL, id };
}

export type WebEventName =
  | 'message'
  | 'working'
  | 'live'
  | 'tool'
  | 'step'
  | 'final'
  | 'notice'
  | 'artifact'
  | 'reset';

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

export interface WebSurfaceDeps {
  readonly people: People;
  readonly store: WebStore;
  readonly clock: Clock;
  readonly log: Log;
  busy?(threadId: string): boolean;
}

interface Held {
  readonly bus: EventBus;
  quietAt: number;
  evict: Handle | null;
}

export class WebSurface implements Surface {
  readonly name = 'web' as const;
  readonly me = WEB_ME;
  readonly allowedUserIds: ReadonlySet<string>;
  readonly allowedChannelIds: ReadonlySet<string> = new Set([WEB_CHANNEL]);
  private readonly buses = new Map<string, Held>();

  constructor(private readonly deps: WebSurfaceDeps) {
    this.allowedUserIds = deps.people.ids;
  }

  person(userId: string): Person | undefined {
    return this.deps.people.get(userId);
  }

  bus(threadId: string): EventBus {
    const held = this.buses.get(threadId);
    if (held) return held.bus;
    const { clock } = this.deps;
    const made: Held = {
      bus: new EventBus(clock.now() * 1000, () => {
        made.quietAt = clock.now();
        if (!made.evict) this.armEviction(threadId, made, BUS_IDLE_MS);
      }),
      quietAt: clock.now(),
      evict: null,
    };
    this.buses.set(threadId, made);
    this.armEviction(threadId, made, BUS_IDLE_MS);
    return made.bus;
  }

  holds(threadId: string): boolean {
    return this.buses.has(threadId);
  }

  private armEviction(threadId: string, held: Held, ms: number): void {
    const { clock } = this.deps;
    held.evict = clock.after(ms, () => {
      held.evict = null;
      if (held.bus.listening > 0) return;
      const left = held.quietAt + BUS_IDLE_MS - clock.now();
      if (left > 0 || this.deps.busy?.(threadId)) {
        this.armEviction(threadId, held, Math.max(left, BUS_IDLE_MS / 10));
        return;
      }
      if (this.buses.get(threadId) === held) this.buses.delete(threadId);
    });
  }

  async store(
    threadId: string,
    message: Parameters<WebStore['add']>[1],
    event: 'message' | 'final' = 'message',
  ): Promise<WebMessage> {
    const stored = await this.deps.store.add(threadId, message);
    this.bus(threadId).emit(event, stored);
    return stored;
  }

  async openThread(message: Inbound): Promise<ThreadRef> {
    return webRef(message.threadId ?? message.id);
  }

  async post(thread: ThreadRef, text: string): Promise<void> {
    await this.store(thread.id, { role: 'notice', author: WEB_ME, text });
  }

  notice(thread: ThreadRef): Notice {
    const bus = this.bus(thread.id);
    return {
      say: async (text) => bus.emit('notice', { text }),
      done: async (text) => {
        bus.emit('notice', { text: null });
        if (text !== null) await this.post(thread, text);
      },
    };
  }

  async history(
    thread: ThreadRef,
    query: HistoryQuery,
  ): Promise<HistoryMessage[]> {
    const page = await this.deps.store.page(thread.id, query);
    return page.map((message) => {
      const mine = message.role !== 'user';
      return {
        id: message.id,
        authorId: mine ? WEB_ME : message.author,
        authorName: mine
          ? WEB_ME
          : (this.deps.people.get(message.author)?.name ?? message.author),
        authorIsBot: mine,
        content: message.text,
      };
    });
  }

  canvas(thread: ThreadRef): Canvas {
    return new WebCanvas(this, thread.id, this.deps.log);
  }
}

class WebCanvas implements Canvas {
  private readonly tools = new Map<string, ToolCall>();
  private readonly steps: string[] = [];
  private worked = false;

  constructor(
    private readonly surface: WebSurface,
    private readonly threadId: string,
    private readonly log: Log,
  ) {}

  private emit(event: 'working' | 'live' | 'tool' | 'step', data: unknown) {
    this.surface.bus(this.threadId).emit(event, data);
  }

  async working(): Promise<void> {
    if (this.worked) return;
    this.worked = true;
    this.emit('working', {});
  }

  async live(text: string, status: string | null): Promise<void> {
    this.emit('live', { text, status });
  }

  async tool(call: ToolCall): Promise<void> {
    this.tools.set(call.id, call);
    this.emit('tool', call);
  }

  async model(model: string): Promise<void> {
    await this.step(`Model: ${model}`);
  }

  async step(text: string): Promise<void> {
    this.steps.push(text);
    this.emit('step', { text });
  }

  async final(text: string, outcome: Outcome): Promise<void> {
    try {
      await this.surface.store(
        this.threadId,
        {
          role: 'assistant',
          author: WEB_ME,
          text,
          tools: [...this.tools.values()],
          steps: this.steps,
          outcome,
        },
        'final',
      );
    } catch (error) {
      this.log.warn('a web answer could not be stored', {
        threadId: this.threadId,
        error: plain(error),
      });
      throw error;
    }
  }
}
