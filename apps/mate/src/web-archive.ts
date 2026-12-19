import type { HistoryMessage } from './channel.ts';
import { type Clock, systemClock } from './clock.ts';
import type { ThreadRow } from './thread-store.ts';
import type { WebMessage } from './web-store.ts';

const OWNS_TTL_MS = 60_000;
const OWNS_CACHE_MAX = 500;

export interface WebArchive {
  owns(row: ThreadRow, personId: string, authorId?: string): Promise<boolean>;
  page(
    row: ThreadRow,
    before: string | undefined,
    limit: number,
  ): Promise<{ messages: WebMessage[]; hasEarlier: boolean }>;
  title(row: ThreadRow): Promise<string>;
  canSend?(row: ThreadRow, personId: string, authorId: string): boolean;
  sendSlack?(
    row: ThreadRow,
    personId: string,
    text: string,
  ): Promise<{ id: string; authorId: string } | null>;
  sendDiscord?(
    row: ThreadRow,
    personId: string,
    text: string,
  ): Promise<{ id: string; authorId: string } | null>;
}

export interface ArchiveSource {
  rootAuthor(row: ThreadRow): Promise<string | null>;
  messages(
    row: ThreadRow,
    before: string | undefined,
    limit: number,
  ): Promise<HistoryMessage[]>;
  title?(row: ThreadRow): string;
  postFromWeb?(row: ThreadRow, authorId: string, text: string): Promise<string>;
  botId: string;
}

export class OwnerArchive implements WebArchive {
  private readonly ownsCache = new Map<string, number>();

  constructor(
    private readonly owner: string,
    private readonly identities: ReadonlyMap<string, string>,
    private readonly sources: ReadonlyMap<string, ArchiveSource>,
    private readonly clock: Clock = systemClock,
  ) {}

  async owns(
    row: ThreadRow,
    personId: string,
    authorId?: string,
  ): Promise<boolean> {
    if (personId !== this.owner || row.ref.channel === 'web') return false;
    const identity = this.identities.get(row.ref.channel);
    if (!identity || (authorId !== undefined && authorId !== identity))
      return false;
    const cacheKey = `${row.key}\0${personId}`;
    const cachedUntil = this.ownsCache.get(cacheKey);
    const now = this.clock.now();
    if (cachedUntil !== undefined && cachedUntil > now) return true;
    const source = this.sources.get(row.ref.channel);
    if (!source) return false;
    try {
      const ok = (await source.rootAuthor(row)) === identity;
      if (ok) {
        if (this.ownsCache.size >= OWNS_CACHE_MAX) {
          this.ownsCache.delete(this.ownsCache.keys().next().value!);
        }
        this.ownsCache.set(cacheKey, now + OWNS_TTL_MS);
      }
      return ok;
    } catch {
      return false;
    }
  }

  canSend(row: ThreadRow, personId: string, authorId: string): boolean {
    const { channel } = row.ref;
    return (
      personId === this.owner &&
      this.identities.get(channel) === authorId &&
      !!this.sources.get(channel)?.postFromWeb
    );
  }

  async sendSlack(
    row: ThreadRow,
    personId: string,
    text: string,
  ): Promise<{ id: string; authorId: string } | null> {
    return this.sendPlatform('slack', row, personId, text);
  }

  async sendDiscord(
    row: ThreadRow,
    personId: string,
    text: string,
  ): Promise<{ id: string; authorId: string } | null> {
    return this.sendPlatform('discord', row, personId, text);
  }

  private async sendPlatform(
    channel: 'slack' | 'discord',
    row: ThreadRow,
    personId: string,
    text: string,
  ): Promise<{ id: string; authorId: string } | null> {
    const source = this.sources.get(channel);
    const authorId = this.identities.get(channel);
    if (
      row.ref.channel !== channel ||
      personId !== this.owner ||
      !source?.postFromWeb ||
      !authorId
    )
      return null;
    const id = await source.postFromWeb(row, authorId, text);
    return { id, authorId };
  }

  async page(
    row: ThreadRow,
    before: string | undefined,
    limit: number,
  ): Promise<{ messages: WebMessage[]; hasEarlier: boolean }> {
    const source = this.sources.get(row.ref.channel);
    const identity = this.identities.get(row.ref.channel);
    if (!source || !identity) return { messages: [], hasEarlier: false };
    const selected: HistoryMessage[] = [];
    let cursor = before;
    let exhausted = false;
    for (let page = 0; page < 20 && selected.length <= limit; page += 1) {
      const batch = await source.messages(row, cursor, 100);
      selected.push(
        ...batch.filter(
          (message) =>
            message.authorId === identity || message.authorId === source.botId,
        ),
      );
      cursor = batch.at(-1)?.id;
      if (batch.length < 100 || !cursor) {
        exhausted = true;
        break;
      }
    }
    const hasEarlier = selected.length > limit || !exhausted;
    const messages = selected
      .slice(0, limit)
      .map((message) => ({
        id: message.id,
        role:
          message.authorId === identity
            ? ('user' as const)
            : ('assistant' as const),
        author: message.authorId === identity ? this.owner : 'mate',
        text: message.content,
        tools: [],
        steps: [],
        outcome: null,
        createdAt:
          row.ref.channel === 'discord'
            ? new Date(
                Number(BigInt(message.id) >> 22n) + 1_420_070_400_000,
              ).toISOString()
            : new Date(Number(message.id) * 1_000).toISOString(),
      }))
      .reverse();
    return { messages, hasEarlier: hasEarlier && messages.length > 0 };
  }

  async title(row: ThreadRow): Promise<string> {
    const source = this.sources.get(row.ref.channel);
    if (!source) return row.ref.channel;
    if (source.title) return source.title(row);
    const messages = await source.messages(row, undefined, 100);
    const identity = this.identities.get(row.ref.channel);
    const first = [...messages]
      .reverse()
      .find((message) => message.authorId === identity);
    return first?.content.slice(0, 60) || `${row.ref.channel} conversation`;
  }
}
