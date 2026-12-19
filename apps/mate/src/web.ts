import {
  type Canvas,
  type Channel,
  type HistoryMessage,
  type HistoryQuery,
  type Inbound,
  type Notice,
  type Outcome,
  type Person,
  type ReplyAuthor,
  type ThreadRef,
  type ToolCall,
  threadKey,
} from './channel.ts';
import type { Clock } from './clock.ts';
import { type Log, plain } from './log.ts';
import { type People, WEB_ME } from './people.ts';
import { carryInspector } from './private-inspector.ts';
import {
  BUS_IDLE_MS,
  type Catchup,
  EventBus,
  normalizeThreadKey,
  RING_SIZE,
  SessionStreams,
  type WebEvent,
  type WebEventName,
} from './session-stream.ts';
import type { WebMessage, WebStore } from './web-store.ts';

export {
  BUS_IDLE_MS,
  type Catchup,
  EventBus,
  RING_SIZE,
  type WebEvent,
  type WebEventName,
};

export const WEB_CHANNEL = 'web';

export function webRef(id: string): ThreadRef {
  return { channel: 'web', chat: WEB_CHANNEL, thread: id };
}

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

export interface WebChannelDeps {
  readonly people: People;
  readonly store: WebStore;
  readonly clock: Clock;
  readonly log: Log;
  readonly streams?: SessionStreams;
  busy?(threadId: string): boolean;
}

export class WebChannel implements Channel {
  readonly name = 'web' as const;
  readonly me = WEB_ME;
  readonly allowedUserIds: ReadonlySet<string>;
  readonly allowedChannelIds: ReadonlySet<string> = new Set([WEB_CHANNEL]);
  readonly streams: SessionStreams;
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

  constructor(private readonly deps: WebChannelDeps) {
    this.allowedUserIds = deps.people.ids;
    this.streams =
      deps.streams ??
      new SessionStreams({
        clock: deps.clock,
        ...(deps.busy
          ? {
              busy: (key) =>
                deps.busy!(key.startsWith('web:') ? key.slice(4) : key),
            }
          : {}),
      });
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
    return this.streams.bus(normalizeThreadKey(threadId));
  }

  holds(threadId: string): boolean {
    return this.streams.holds(normalizeThreadKey(threadId));
  }

  async store(
    threadId: string,
    message: Parameters<WebStore['add']>[1],
    event: 'message' | 'final' = 'message',
  ): Promise<WebMessage> {
    const stored = await this.deps.store.add(threadId, message);
    const key = normalizeThreadKey(threadId);
    if (event === 'final') {
      carryInspector(message.tools, stored.tools);
      this.streams.final(key, stored);
    } else this.streams.message(key, stored);
    return stored;
  }

  async openThread(message: Inbound): Promise<ThreadRef> {
    return webRef(message.threadId ?? message.id);
  }

  async post(thread: ThreadRef, text: string): Promise<void> {
    await this.store(thread.thread, { role: 'notice', author: WEB_ME, text });
  }

  notice(thread: ThreadRef): Notice {
    const key = threadKey(thread);
    return {
      say: async (text) => this.streams.notice(key, text),
      done: async (text) => {
        this.streams.notice(key, null);
        if (text !== null) await this.post(thread, text);
      },
    };
  }

  async history(
    thread: ThreadRef,
    query: HistoryQuery,
  ): Promise<HistoryMessage[]> {
    const page = await this.deps.store.page(thread.thread, query);
    return page.map((message) => {
      const mine = message.role !== 'user';
      return {
        id: message.id,
        authorId: mine ? WEB_ME : (message.authorId ?? message.author),
        authorName: mine
          ? (message.authorName ?? WEB_ME)
          : (message.authorName ??
            this.deps.people.get(message.author)?.name ??
            message.author),
        authorIsBot: mine,
        content: message.text,
      };
    });
  }

  canvas(thread: ThreadRef, _asker?: string, author?: ReplyAuthor): Canvas {
    return new WebCanvas(this, thread.thread, this.deps.log, author);
  }
}

class WebCanvas implements Canvas {
  readonly draftStatus = 'Writing...';
  private readonly tools = new Map<string, ToolCall>();
  private readonly steps: string[] = [];
  private readonly key: string;
  private worked = false;

  constructor(
    private readonly channel: WebChannel,
    private readonly threadId: string,
    private readonly log: Log,
    private readonly author?: ReplyAuthor,
  ) {
    this.key = normalizeThreadKey(threadId);
  }

  async working(): Promise<void> {
    if (this.worked) return;
    this.worked = true;
    this.channel.streams.working(this.key, this.author);
  }

  async live(text: string, status: string | null): Promise<void> {
    this.channel.streams.liveUpdate(this.key, text, status);
  }

  async tool(call: ToolCall): Promise<void> {
    this.tools.set(call.id, this.channel.streams.tool(this.key, call));
  }

  async model(model: string): Promise<void> {
    await this.step(`Model: ${model}`);
  }

  async step(text: string): Promise<void> {
    this.steps.push(text);
    this.channel.streams.step(this.key, text);
  }

  async final(text: string, outcome: Outcome): Promise<void> {
    try {
      await this.channel.store(
        this.threadId,
        {
          role: 'assistant',
          author: WEB_ME,
          ...this.author,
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
