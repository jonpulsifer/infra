import type { SQL } from 'bun';
import { type Clock, systemClock } from './clock.ts';
import { type Outcome, type ToolCall, threadKey } from './surface.ts';

export type WebRole = 'user' | 'assistant' | 'notice';

export interface WebMessage {
  readonly id: string;
  readonly role: WebRole;
  readonly author: string;
  readonly text: string;
  readonly tools: readonly ToolCall[];
  readonly steps: readonly string[];
  readonly outcome: Outcome | null;
  readonly createdAt: string;
}

export interface NewWebMessage {
  readonly role: WebRole;
  readonly author: string;
  readonly text: string;
  readonly tools?: readonly ToolCall[];
  readonly steps?: readonly string[];
  readonly outcome?: Outcome | null;
}

export interface WebPage {
  readonly limit: number;
  readonly before?: string;
}

export interface WebStore {
  add(thread: string, message: NewWebMessage): Promise<WebMessage>;
  page(thread: string, query: WebPage): Promise<WebMessage[]>;
  firsts(threads: readonly string[]): Promise<Map<string, string>>;
}

interface Row {
  id: string | number;
  thread: string;
  role: string;
  author: string;
  text: string;
  tools: string;
  steps: string;
  outcome: string | null;
  created_at: string | number;
}

function toMessage(row: Row): WebMessage {
  return {
    id: String(row.id),
    role: row.role as WebRole,
    author: row.author,
    text: row.text,
    tools: JSON.parse(row.tools) as ToolCall[],
    steps: JSON.parse(row.steps) as string[],
    outcome: row.outcome as Outcome | null,
    createdAt: new Date(Number(row.created_at)).toISOString(),
  };
}

function keyOf(thread: string): string {
  return threadKey({ surface: 'web', channelId: 'web', id: thread });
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
      INSERT INTO mate_web_messages (thread, role, author, text, tools, steps,
        outcome, created_at)
      VALUES (${this.threadKeyOf(thread)}, ${message.role}, ${message.author}, ${message.text},
        ${JSON.stringify(message.tools ?? [])},
        ${JSON.stringify(message.steps ?? [])}, ${message.outcome ?? null},
        ${this.clock.now()})
      RETURNING *
    `;
    if (!row) throw new Error('mate_web_messages refused a message');
    return toMessage(row);
  }

  async page(thread: string, query: WebPage): Promise<WebMessage[]> {
    const before = cursor(query.before);
    const rows: Row[] = await this.sql`
      SELECT * FROM mate_web_messages
      WHERE thread = ${this.threadKeyOf(thread)}
        AND (${before}::bigint IS NULL OR id < ${before})
      ORDER BY id DESC
      LIMIT ${query.limit}
    `;
    return rows.map(toMessage);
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
  private readonly rows: { thread: string; message: WebMessage }[] = [];
  private serial = 0;

  constructor(private readonly clock: Clock = systemClock) {}

  async add(thread: string, message: NewWebMessage): Promise<WebMessage> {
    const stored: WebMessage = {
      id: String(++this.serial),
      role: message.role,
      author: message.author,
      text: message.text,
      tools: message.tools ?? [],
      steps: message.steps ?? [],
      outcome: message.outcome ?? null,
      createdAt: new Date(this.clock.now()).toISOString(),
    };
    this.rows.push({ thread, message: stored });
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
