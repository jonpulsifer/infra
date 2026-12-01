/**
 * The web surface's transcript in `mate_web_messages`: what a person said,
 * mate's answers with their tool calls and steps, and mate's notices. Each
 * message belongs to its thread's `mate_threads` row and goes when it does. The web
 * has no history of its own, so `Surface.history` and the browser both read it.
 */
import type { SQL } from 'bun';
import { type Clock, systemClock } from './clock.ts';
import { type Outcome, type ToolCall, threadKey } from './surface.ts';

export type WebRole = 'user' | 'assistant' | 'notice';

/** As the API answers it. */
export interface WebMessage {
  /** A decimal string, ordered: a later message has a larger id. */
  readonly id: string;
  readonly role: WebRole;
  /** The person's id, or mate's own. */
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
  /** Only messages older than this id. */
  readonly before?: string;
}

export interface WebStore {
  add(thread: string, message: NewWebMessage): Promise<WebMessage>;
  /** The thread's messages, newest first. */
  page(thread: string, query: WebPage): Promise<WebMessage[]>;
  /** The first user message's text of each thread that has one. */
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

/** The column holds the row's key, which its foreign key cascades from. */
function keyOf(thread: string): string {
  return threadKey({ surface: 'web', channelId: 'web', id: thread });
}

/** A `before` that is not a whole number pages from the newest. */
function cursor(before: string | undefined): number | null {
  if (before === undefined || !/^\d{1,15}$/.test(before)) return null;
  return Number(before);
}

export class PostgresWebStore implements WebStore {
  constructor(
    private readonly sql: SQL,
    private readonly clock: Clock = systemClock,
  ) {}

  async add(thread: string, message: NewWebMessage): Promise<WebMessage> {
    const [row]: Row[] = await this.sql`
      INSERT INTO mate_web_messages (thread, role, author, text, tools, steps,
        outcome, created_at)
      VALUES (${keyOf(thread)}, ${message.role}, ${message.author}, ${message.text},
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
      WHERE thread = ${keyOf(thread)}
        AND (${before}::bigint IS NULL OR id < ${before})
      ORDER BY id DESC
      LIMIT ${query.limit}
    `;
    return rows.map(toMessage);
  }

  async firsts(threads: readonly string[]): Promise<Map<string, string>> {
    if (threads.length === 0) return new Map();
    const byKey = new Map(threads.map((thread) => [keyOf(thread), thread]));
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

/** The same contract in memory: mate with no database, and the web tests. */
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
