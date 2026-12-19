import type { SQL } from 'bun';
import { type Outcome, type ToolCall, threadKey } from './channel.ts';
import { type Clock, systemClock } from './clock.ts';
import type { WebImage } from './web-image.ts';

export type WebRole = 'user' | 'assistant' | 'notice';
export type WebMessageKind = 'prompt' | 'note';

export interface WebMessage {
  readonly id: string;
  readonly role: WebRole;
  readonly author: string;
  readonly authorId?: string;
  readonly authorName?: string;
  readonly kind?: WebMessageKind;
  readonly text: string;
  readonly tools: readonly ToolCall[];
  readonly steps: readonly string[];
  readonly outcome: Outcome | null;
  readonly createdAt: string;
  readonly imageName?: string;
  readonly imageNames?: readonly string[];
}

export interface NewWebMessage {
  readonly role: WebRole;
  readonly author: string;
  readonly authorId?: string;
  readonly authorName?: string;
  readonly kind?: WebMessageKind;
  readonly text: string;
  readonly tools?: readonly ToolCall[];
  readonly steps?: readonly string[];
  readonly outcome?: Outcome | null;
  readonly image?: WebImage;
  readonly images?: readonly WebImage[];
}

export interface WebPage {
  readonly limit: number;
  readonly before?: string;
}

export interface WebStore {
  add(thread: string, message: NewWebMessage): Promise<WebMessage>;
  page(thread: string, query: WebPage): Promise<WebMessage[]>;
  image(thread: string, id: string, index?: number): Promise<WebImage | null>;
  waits?(threads: readonly string[]): Promise<Map<string, 'timer' | 'reply'>>;
  pullLinks?(threads: readonly string[]): Promise<Map<string, string[]>>;
  firsts(threads: readonly string[]): Promise<Map<string, string>>;
}

interface Row {
  id: string | number;
  thread: string;
  role: string;
  author: string;
  author_id?: string | null;
  author_name?: string | null;
  kind?: string | null;
  text: string;
  tools: string;
  steps: string;
  outcome: string | null;
  created_at: string | number;
  image_names: string[] | null;
}

function toMessage(row: Row): WebMessage {
  return {
    id: String(row.id),
    role: row.role as WebRole,
    author: row.author,
    ...(row.author_id ? { authorId: row.author_id } : {}),
    ...(row.author_name ? { authorName: row.author_name } : {}),
    ...(row.kind === 'prompt' || row.kind === 'note' ? { kind: row.kind } : {}),
    text: row.text,
    tools: JSON.parse(row.tools) as ToolCall[],
    steps: JSON.parse(row.steps) as string[],
    outcome: row.outcome as Outcome | null,
    createdAt: new Date(Number(row.created_at)).toISOString(),
    ...imageMetadata(row.image_names ?? []),
  };
}

function imageMetadata(names: readonly string[]) {
  return names.length
    ? {
        imageName: names[0],
        ...(names.length > 1 ? { imageNames: names } : {}),
      }
    : {};
}

function keyOf(thread: string): string {
  return threadKey({ channel: 'web', chat: 'web', thread: thread });
}

function cursor(before: string | undefined): number | null {
  if (before === undefined || !/^\d{1,15}$/.test(before)) return null;
  return Number(before);
}

export class PostgresWebStore implements WebStore {
  constructor(
    private readonly sql: SQL,
    private readonly clock: Clock = systemClock,
    private readonly threadKeyOf: (id: string) => string = keyOf,
  ) {}

  async add(thread: string, message: NewWebMessage): Promise<WebMessage> {
    const [row]: Row[] = await this.sql`
      INSERT INTO mate_web_messages (thread, role, author, author_id, author_name, kind, text, tools, steps,
        outcome, created_at, image)
      VALUES (${this.threadKeyOf(thread)}, ${message.role}, ${message.author},
        ${message.authorId ?? null}, ${message.authorName ?? null}, ${message.kind ?? null},
        ${message.text}, ${JSON.stringify(message.tools ?? [])},
        ${JSON.stringify(message.steps ?? [])}, ${message.outcome ?? null},
        ${this.clock.now()}, ${(message.images ?? message.image) ? JSON.stringify(message.images ?? message.image) : null}::text::jsonb)
      RETURNING id, thread, role, author, author_id, author_name, kind, text, tools, steps, outcome, created_at, COALESCE(jsonb_path_query_array(image, '$[*].name'), '[]'::jsonb) AS image_names
    `;
    if (!row) throw new Error('mate_web_messages refused a message');
    return toMessage(row);
  }

  async page(thread: string, query: WebPage): Promise<WebMessage[]> {
    const before = cursor(query.before);
    const rows: Row[] = await this.sql`
      SELECT id, thread, role, author, author_id, author_name, kind, text, tools, steps, outcome, created_at,
        COALESCE(jsonb_path_query_array(image, '$[*].name'), '[]'::jsonb) AS image_names FROM mate_web_messages
      WHERE thread = ${this.threadKeyOf(thread)}
        AND (${before}::bigint IS NULL OR id < ${before})
      ORDER BY id DESC
      LIMIT ${query.limit}
    `;
    return rows.map(toMessage);
  }

  async image(
    thread: string,
    id: string,
    index?: number,
  ): Promise<WebImage | null> {
    const [row]: { image: WebImage | null }[] = await this.sql`
      SELECT CASE WHEN jsonb_typeof(image) = 'array' THEN image -> ${index ?? 0}::int
        WHEN ${index ?? 0}::int = 0 THEN image END AS image FROM mate_web_messages WHERE thread = ${this.threadKeyOf(thread)} AND id = ${id}::bigint
    `;
    return row?.image ?? null;
  }

  async pullLinks(threads: readonly string[]): Promise<Map<string, string[]>> {
    const ids = new Map(threads.map((id) => [this.threadKeyOf(id), id]));
    const links = new Map<string, string[]>();
    if (!ids.size) return links;
    const rows: { thread: string; url: string }[] = await this.sql`
      SELECT thread, url FROM mate_thread_pulls WHERE thread IN ${this.sql([...ids.keys()])}
      ORDER BY thread, url`;
    for (const row of rows) {
      const id = ids.get(row.thread)!;
      const list = links.get(id) ?? [];
      list.push(row.url);
      links.set(id, list);
    }
    return links;
  }

  async waits(threads: readonly string[]) {
    const waits = new Map<string, 'timer' | 'reply'>();
    if (!threads.length) return waits;
    const ids = new Map(threads.map((id) => [this.threadKeyOf(id), id]));
    const marker = '\r?\n\r?\nYour move\\s*$';
    const rows: { key: string; timer: boolean; reply: boolean }[] = await this
      .sql`
      SELECT t.key, w.key IS NOT NULL AS timer,
        COALESCE(last_message.role = 'assistant' AND last_message.text ~ ${marker}, false) AS reply
      FROM mate_threads t LEFT JOIN mate_wakes w ON w.key = t.key
      LEFT JOIN LATERAL (
          SELECT role, text FROM mate_web_messages
          WHERE thread = t.key AND role <> 'notice' AND kind IS DISTINCT FROM 'note'
          ORDER BY id DESC LIMIT 1
      ) last_message ON true
      WHERE t.key IN ${this.sql([...ids.keys()])}`;
    for (const row of rows) {
      if (row.timer || row.reply)
        waits.set(ids.get(row.key)!, row.timer ? 'timer' : 'reply');
    }
    return waits;
  }

  async firsts(threads: readonly string[]): Promise<Map<string, string>> {
    if (threads.length === 0) return new Map();
    const byKey = new Map(
      threads.map((thread) => [this.threadKeyOf(thread), thread]),
    );
    const rows: { thread: string; text: string }[] = await this.sql`
      SELECT DISTINCT ON (thread) thread, text FROM mate_web_messages
      WHERE thread IN ${this.sql([...byKey.keys()])} AND role = 'user'
      ORDER BY thread, id
    `;
    return new Map(
      rows.map((row) => [byKey.get(row.thread) ?? row.thread, row.text]),
    );
  }
}

export class MemoryWebStore implements WebStore {
  private readonly rows: {
    thread: string;
    message: WebMessage;
    images: readonly WebImage[];
  }[] = [];
  private serial = 0;

  constructor(private readonly clock: Clock = systemClock) {}

  async add(thread: string, message: NewWebMessage): Promise<WebMessage> {
    const images = message.images ?? (message.image ? [message.image] : []);
    const stored: WebMessage = {
      id: String(++this.serial),
      role: message.role,
      author: message.author,
      ...(message.authorId ? { authorId: message.authorId } : {}),
      ...(message.authorName ? { authorName: message.authorName } : {}),
      ...(message.kind ? { kind: message.kind } : {}),
      text: message.text,
      tools: message.tools ?? [],
      steps: message.steps ?? [],
      outcome: message.outcome ?? null,
      createdAt: new Date(this.clock.now()).toISOString(),
      ...imageMetadata(images.map((image) => image.name)),
    };
    this.rows.push({ thread, message: stored, images });
    return stored;
  }

  async page(thread: string, query: WebPage): Promise<WebMessage[]> {
    const before = cursor(query.before);
    return this.rows
      .filter(
        (row) =>
          row.thread === thread &&
          (before === null || Number(row.message.id) < before),
      )
      .map((row) => row.message)
      .reverse()
      .slice(0, query.limit);
  }

  async image(
    thread: string,
    id: string,
    index?: number,
  ): Promise<WebImage | null> {
    return (
      this.rows.find((row) => row.thread === thread && row.message.id === id)
        ?.images[index ?? 0] ?? null
    );
  }

  async firsts(threads: readonly string[]): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    for (const row of this.rows) {
      if (
        row.message.role === 'user' &&
        threads.includes(row.thread) &&
        !found.has(row.thread)
      ) {
        found.set(row.thread, row.message.text);
      }
    }
    return found;
  }
}
