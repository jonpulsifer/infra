import type { HistoryMessage } from './surface.ts';
import type { ThreadRow } from './thread-store.ts';
import type { WebMessage } from './web-store.ts';

export interface WebArchive {
  owns(row: ThreadRow, personId: string): Promise<boolean>;
  page(
    row: ThreadRow,
    before: string | undefined,
    limit: number,
  ): Promise<{ messages: WebMessage[]; hasEarlier: boolean }>;
  title(row: ThreadRow): Promise<string>;
  sendSlack?(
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
  constructor(
    private readonly owner: string,
    private readonly identities: ReadonlyMap<string, string>,
    private readonly sources: ReadonlyMap<string, ArchiveSource>,
  ) {}

  async owns(row: ThreadRow, personId: string): Promise<boolean> {
    if (personId !== this.owner || row.ref.surface === 'web') return false;
    const source = this.sources.get(row.ref.surface);
    const identity = this.identities.get(row.ref.surface);
    if (!source || !identity) return false;
    try {
      return (await source.rootAuthor(row)) === identity;
    } catch {
      return false;
    }
  }

  async sendSlack(
    row: ThreadRow,
    personId: string,
    text: string,
  ): Promise<{ id: string; authorId: string } | null> {
    const source = this.sources.get('slack');
    const authorId = this.identities.get('slack');
    if (
      row.ref.surface !== 'slack' ||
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
    const source = this.sources.get(row.ref.surface);
    const identity = this.identities.get(row.ref.surface);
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
          row.ref.surface === 'discord'
            ? new Date(
                Number(BigInt(message.id) >> 22n) + 1_420_070_400_000,
              ).toISOString()
            : new Date(Number(message.id) * 1_000).toISOString(),
      }))
      .reverse();
    return { messages, hasEarlier: hasEarlier && messages.length > 0 };
  }

  async title(row: ThreadRow): Promise<string> {
    const source = this.sources.get(row.ref.surface);
    if (!source) return row.ref.surface;
    if (source.title) return source.title(row);
    const messages = await source.messages(row, undefined, 100);
    const identity = this.identities.get(row.ref.surface);
    const first = [...messages]
      .reverse()
      .find((message) => message.authorId === identity);
    return first?.content.slice(0, 60) || `${row.ref.surface} conversation`;
  }
}
