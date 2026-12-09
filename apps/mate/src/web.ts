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
  | 'presence'
  | 'reset';

export interface PresenceParticipant {
  readonly personId: string;
  readonly name: string;
  readonly joinedAt: number;
}

export interface PresenceSnapshot {
  readonly participants: readonly PresenceParticipant[];
  readonly typing: readonly {
    readonly personId: string;
    readonly name: string;
  }[];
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
  private readonly watchers = new Map<
    string,
    Map<
      symbol,
      { personId: string; name: string; joinedAt: number; typingUntil: number }
    >
  >();
  private readonly typingState = new Map<
    string,
    Map<string, { name: string; until: number }>
  >();

  constructor(private readonly deps: WebSurfaceDeps) {
    this.allowedUserIds = deps.people.ids;
  }

  presenceSnapshot(threadId: string): PresenceSnapshot {
    const now = this.deps.clock.now();
    const byPerson = new Map<string, PresenceParticipant>();
    for (const entry of this.watchers.get(threadId)?.values() ?? []) {
      const existing = byPerson.get(entry.personId);
      if (!existing || entry.joinedAt < existing.joinedAt) {
        byPerson.set(entry.personId, {
          personId: entry.personId,
          name: entry.name,
          joinedAt: entry.joinedAt,
        });
      }
    }
    const typingMap = this.typingState.get(threadId);
    const typing: { personId: string; name: string }[] = [];
    if (typingMap) {
      for (const [personId, info] of typingMap) {
        if (info.until > now) typing.push({ personId, name: info.name });
        else typingMap.delete(personId);
      }
    }
    return { participants: [...byPerson.values()], typing };
  }

  emitPresence(threadId: string): void {
    this.bus(threadId).emitLive('presence', this.presenceSnapshot(threadId));
  }

  watchPresence(
    threadId: string,
    person: { readonly id: string; readonly name: string },
    emitInitial = true,
  ): () => void {
    const key = Symbol(person.id);
    let room = this.watchers.get(threadId);
    if (!room) {
      room = new Map();
      this.watchers.set(threadId, room);
    }
    room.set(key, {
      personId: person.id,
      name: person.name,
      joinedAt: this.deps.clock.now(),
      typingUntil: 0,
    });
    if (emitInitial || room.size > 1) {
      this.emitPresence(threadId);
    }
    return () => {
      const active = this.watchers.get(threadId);
      if (!active) return;
      active.delete(key);
      if (active.size === 0) {
        this.watchers.delete(threadId);
      } else {
        this.emitPresence(threadId);
      }
    };
  }

  setTyping(
    threadId: string,
    person: { readonly id: string; readonly name: string },
    typing: boolean,
  ): void {
    let map = this.typingState.get(threadId);
    if (!map) {
      map = new Map();
      this.typingState.set(threadId, map);
    }
    if (typing) {
      map.set(person.id, {
        name: person.name,
        until: this.deps.clock.now() + 5_000,
      });
    } else {
      map.delete(person.id);
    }
    this.emitPresence(threadId);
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
        authorId: mine ? WEB_ME : (message.authorId ?? message.author),
        authorName: mine
          ? WEB_ME
          : (message.authorName ??
            this.deps.people.get(message.author)?.name ??
            message.author),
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
