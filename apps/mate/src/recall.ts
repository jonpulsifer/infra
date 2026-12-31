import type { Message } from '@earendil-works/pi-ai';
import type {
  EntryRecord,
  ToolExecutionResult,
  ToolRegistration,
} from '@earendil-works/pi-durable';
import type { SQL } from 'bun';
import { Type } from 'typebox';
import { plain } from './log.ts';
import { redact } from './redact.ts';
import type { MemberStore, ThreadStore } from './thread-store.ts';
import { candidate, category } from './tool-usage.ts';

export const RECALL_THREADS_TOOL = 'recall_threads';
export const RECALL_THREAD_TOOL = 'recall_thread';
export const RECALL_TOOLS: readonly string[] = [
  RECALL_THREADS_TOOL,
  RECALL_THREAD_TOOL,
];
export const RECALL_LIST_MAX = 50;
export const RECALL_PAGE_CHARS = 24_000;
export const RECALL_WINDOW_MAX_MS = 30 * 86_400_000;
const MESSAGE_CHARS = 2_000;
const ARGS_CHARS = 300;
const RESULT_CHARS = 600;
const TITLE_CHARS = 100;

export interface RecalledThread {
  readonly key: string;
  readonly channel: string;
  readonly profile: string;
  readonly turns: number;
  readonly updatedAt: number;
  title: string;
}

export interface RecallSource {
  forPerson?(person: string): RecallSource;
  threads(
    since: number,
    until: number,
    limit: number,
  ): Promise<RecalledThread[]>;
  messages(key: string): Promise<Message[] | null>;
}

interface ThreadRow {
  key: string;
  surface: string;
  profile: string;
  turns: number;
  updated_at: string | number;
  record: string | null;
}

const TITLE_ENTRIES = 8;
const privateDelivery =
  /\b(kthx_crewGetDelivery|kthx_crewRecordDelivery|kthx_crewFollowDelivery)\b/;
function containsDelivery(messages: readonly Message[]) {
  return messages.some((message) =>
    message.role === 'toolResult'
      ? privateDelivery.test(message.toolName)
      : message.role === 'assistant' &&
        message.content.some(
          (block) =>
            block.type === 'toolCall' && privateDelivery.test(block.name),
        ),
  );
}

export function privateRecall(
  source: RecallSource,
  rows: ThreadStore,
  members: MemberStore | null | undefined,
  key: string,
  requester: () => string | undefined,
  sessionId?: string,
): RecallSource {
  async function authorized() {
    const person = requester();
    if (!person || !members) return;
    const [row, participants] = await Promise.all([
      rows.get(key),
      members.listForThread(key),
    ]);
    if (
      row?.ref.channel !== 'web' ||
      row.visibility !== 'private' ||
      row.spaceId ||
      row.person !== person ||
      row.automationId ||
      row.automationOrigin ||
      row.turn?.team ||
      (sessionId !== undefined && row.sessionId !== sessionId) ||
      participants.some((member) => member.personId !== person) ||
      requester() !== person
    )
      return;
    return source.forPerson?.(person);
  }
  return {
    threads: async (since, until, limit) =>
      (await authorized())?.threads(since, until, limit) ?? [],
    messages: async (id) =>
      (await authorized())?.messages(id === 'current' ? key : id) ?? null,
  };
}

type RecallProfiles = {
  readonly defaultProfile: string;
  readonly exclude: readonly string[];
};

export class PostgresRecallSource implements RecallSource {
  constructor(
    private readonly sql: SQL,
    private readonly options: RecallProfiles | (() => RecallProfiles),
    private readonly person?: string,
  ) {}

  forPerson(person: string): RecallSource {
    return new PostgresRecallSource(this.sql, this.options, person);
  }

  async threads(
    since: number,
    until: number,
    limit: number,
  ): Promise<RecalledThread[]> {
    const { defaultProfile, exclude } =
      typeof this.options === 'function' ? this.options() : this.options;
    const rows: ThreadRow[] = await this.sql`
      SELECT t.key, t.surface, COALESCE(t.profile, ${defaultProfile}) AS profile,
        t.turns, t.updated_at, e.record
      FROM (
        SELECT * FROM mate_threads
        WHERE updated_at >= ${since} AND updated_at < ${until}
          ${this.person !== undefined ? this.sql`AND person = ${this.person}` : this.sql``}
          ${
            exclude.length > 0
              ? this
                  .sql`AND COALESCE(profile, ${defaultProfile}) NOT IN ${this.sql(exclude)}`
              : this.sql``
          }
        ORDER BY updated_at DESC, key
        LIMIT ${limit}
      ) t
      LEFT JOIN LATERAL (
        SELECT record FROM pi_entries
        WHERE session_id = t.session_id AND conversation_id = 1 ORDER BY id LIMIT ${TITLE_ENTRIES}
      ) e ON true
      WHERE NOT EXISTS (
        SELECT 1 FROM pi_entries p WHERE p.session_id=t.session_id AND p.conversation_id=1
        AND (strpos(p.record, '"kthx_crewGetDelivery"') > 0 OR strpos(p.record, '"kthx_crewRecordDelivery"') > 0 OR strpos(p.record, '"kthx_crewFollowDelivery"') > 0)
      )
      ORDER BY t.updated_at DESC, t.key
    `;
    const threads = new Map<string, RecalledThread>();
    for (const row of rows) {
      const thread = threads.get(row.key) ?? {
        key: row.key,
        channel: row.surface,
        profile: row.profile,
        turns: row.turns,
        updatedAt: Number(row.updated_at),
        title: '',
      };
      if (!thread.title && row.record) {
        thread.title = titleOf(entryMessages(row.record));
      }
      threads.set(row.key, thread);
    }
    return [...threads.values()];
  }

  async messages(key: string): Promise<Message[] | null> {
    const [thread]: { session_id: string }[] = await this
      .sql`SELECT session_id FROM mate_threads WHERE key = ${key}
        ${this.person !== undefined ? this.sql`AND person = ${this.person}` : this.sql``}`;
    if (!thread) return null;
    const rows: { record: string }[] = await this.sql`
      SELECT record FROM pi_entries
      WHERE session_id = ${thread.session_id} AND conversation_id = 1 ORDER BY id
    `;
    const messages = rows.flatMap((row) => entryMessages(row.record));
    return containsDelivery(messages) ? null : messages;
  }
}

export function entryMessages(record: string): Message[] {
  try {
    const entry = JSON.parse(record) as Partial<EntryRecord>;
    if (
      entry.kind === 'pi.compaction' ||
      entry.kind === 'pi.reset' ||
      entry.kind === 'mate.wake' ||
      entry.kind === 'mate.resume'
    )
      return [];
    return Array.isArray(entry.model) ? [...entry.model] : [];
  } catch {
    return [];
  }
}

type Block = { type: string; text?: string };

function textOf(content: string | readonly Block[]): string {
  if (typeof content === 'string') return content;
  return content
    .map((block) =>
      block.type === 'text' ? (block.text ?? '') : `[${block.type}]`,
    )
    .filter(Boolean)
    .join('\n');
}

function clip(text: string, max: number): string {
  const one = redact(text).trim();
  const cut = one.length > max ? `${one.slice(0, max - 1)}…` : one;
  return cut.replaceAll('\n', '\n  ');
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function titleOf(messages: readonly Message[]): string {
  const first = messages.find((message) => message.role === 'user');
  if (first?.role !== 'user') return '';
  return clip(oneLine(textOf(first.content)), TITLE_CHARS);
}

export function renderTranscript(messages: readonly Message[]): string {
  if (containsDelivery(messages)) return '';
  const lines: string[] = [];
  for (const message of messages) {
    switch (message.role) {
      case 'user': {
        const text = textOf(message.content);
        const author = /^⏰ (wake|PR)\b/.test(text) ? 'reminder' : 'owner';
        lines.push(`${author}: ${clip(text, MESSAGE_CHARS)}`);
        break;
      }
      case 'assistant':
        for (const block of message.content) {
          if (block.type === 'text') {
            const text = clip(block.text, MESSAGE_CHARS);
            if (text) lines.push(`you: ${text}`);
          } else if (block.type === 'toolCall') {
            lines.push(
              `→ ${block.name} ${clip(JSON.stringify(block.arguments), ARGS_CHARS)}`,
            );
          }
        }
        break;
      case 'toolResult':
        lines.push(
          `← ${message.toolName}${message.isError ? ' (error)' : ''}: ${clip(textOf(message.content), RESULT_CHARS)}`,
        );
        break;
      default:
        break;
    }
  }
  return redact(lines.join('\n'));
}

export function pageOf(
  text: string,
  page: number,
): { text: string; pages: number } {
  const pages: string[] = [];
  let current = '';
  for (const line of text.split('\n')) {
    if (current && current.length + line.length + 1 > RECALL_PAGE_CHARS) {
      pages.push(current);
      current = '';
    }
    current = current ? `${current}\n${line}` : line;
  }
  if (current || pages.length === 0) pages.push(current);
  return { text: pages[page - 1] ?? '', pages: pages.length };
}

async function toolUsage(source: RecallSource, threads: RecalledThread[]) {
  const counts = new Map<string, number>();
  const pairs = new Map<string, number>();
  const opportunities = new Map<string, number>();
  const sessions = [];
  const increment = (map: Map<string, number>, key: string) =>
    map.set(key, (map.get(key) ?? 0) + 1);
  let missing = 0;
  for (const thread of threads) {
    const messages = await source.messages(thread.key);
    if (!messages) {
      missing++;
      continue;
    }
    const reads = new Set<string>();
    const failures = new Set<string>();
    const callsById = new Map<string, string>();
    let previous = '';
    let calls = 0;
    let errors = 0;
    let resultChars = 0;
    let duplicateReads = 0;
    let retries = 0;
    for (const message of messages) {
      if (message.role === 'toolResult') {
        resultChars += textOf(message.content).length;
        if (message.isError) {
          errors++;
          const signature = callsById.get(message.toolCallId);
          if (signature) failures.add(signature);
        }
      }
      if (message.role !== 'assistant') continue;
      for (const block of message.content) {
        if (block.type !== 'toolCall') continue;
        const label = category(block.name, block.arguments);
        const signature = JSON.stringify([block.name, block.arguments]);
        callsById.set(block.id, signature);
        if (failures.delete(signature)) retries++;
        if (label === 'read') {
          if (reads.has(signature)) duplicateReads++;
          reads.add(signature);
        }
        increment(counts, label);
        calls++;
        const opportunity = candidate(previous, label);
        if (opportunity) increment(opportunities, opportunity);
        if (previous) increment(pairs, `${previous} → ${label}`);
        previous = label;
      }
    }
    sessions.push({
      profile: thread.profile,
      updatedAt: iso(thread.updatedAt),
      calls,
      errors,
      retries,
      duplicateReads,
      resultChars,
      approxTextTokens: Math.ceil(resultChars / 4),
    });
  }
  const ranked = (map: Map<string, number>) =>
    [...map].sort((a, b) => b[1] - a[1]).slice(0, 25);
  return {
    sessions,
    missing,
    commands: ranked(counts),
    candidateAdjacentCalls: ranked(opportunities),
    adjacentPairs: ranked(pairs).filter(([, n]) => n > 1),
  };
}
const THREADS_PARAMETERS = Type.Object({
  report: Type.Optional(
    Type.Literal('tool_usage', {
      description:
        'Aggregate full visible thread histories, not just calls in the window. Adjacent pairs are opportunities, not guaranteed savings.',
    }),
  ),
  since: Type.String({
    description:
      'Start of the window, an ISO 8601 instant such as 2026-10-12T03:00:00Z.',
  }),
  until: Type.Optional(
    Type.String({
      description:
        'End of the window, ISO 8601; now when left out. At most 30 days after since.',
    }),
  ),
  limit: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: RECALL_LIST_MAX,
      description: `How many threads, newest first; ${RECALL_LIST_MAX} when left out.`,
    }),
  ),
});

const THREAD_PARAMETERS = Type.Object({
  key: Type.String({
    description:
      'A thread key from recall_threads, or current to check original messages in this private thread.',
  }),
  page: Type.Optional(
    Type.Integer({
      minimum: 1,
      description:
        'Which page of the transcript; 1 when left out. The first line says how many there are.',
    }),
  ),
});

function said(text: string, isError = false): ToolExecutionResult {
  return { output: [{ type: 'text', text }], ...(isError ? { isError } : {}) };
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

function line(thread: RecalledThread): string {
  const title = thread.title ? ` · ${thread.title}` : '';
  return `- ${thread.key} · ${thread.channel} · ${thread.profile} · ${count(thread.turns, 'turn')} · last ${iso(thread.updatedAt)}${title}`;
}

export function recallTools(
  source: RecallSource,
  now: () => number,
): ToolRegistration[] {
  const threads: ToolRegistration<typeof THREADS_PARAMETERS> = {
    name: RECALL_THREADS_TOOL,
    description:
      "List Crew's threads whose last message falls in a window: every matching thread, newest first, each with the key recall_thread reads it by, its profile, its turns and its opening ask.",
    parameters: THREADS_PARAMETERS,
    replay: 'safe',
    execute: async (args) => {
      const since = Date.parse(args.since);
      const until = args.until === undefined ? now() : Date.parse(args.until);
      if (Number.isNaN(since) || Number.isNaN(until)) {
        return said('since and until must be ISO 8601 instants.', true);
      }
      if (until <= since) return said('until must be after since.', true);
      if (until - since > RECALL_WINDOW_MAX_MS) {
        return said('The window is at most 30 days.', true);
      }
      try {
        const found = await source.threads(
          since,
          until,
          args.limit ?? RECALL_LIST_MAX,
        );
        if (args.report) {
          const report = await toolUsage(source, found);
          return said(
            JSON.stringify({
              ...report,
              atLimit: found.length === (args.limit ?? RECALL_LIST_MAX),
            }),
          );
        }
        const window = `from ${iso(since)} to ${iso(until)}`;
        if (found.length === 0) {
          return said(`No thread was active ${window}.`);
        }
        return said(
          [
            `${count(found.length, 'thread')} active ${window}:`,
            ...found.map(line),
          ].join('\n'),
        );
      } catch (error) {
        return said(
          `The threads could not be read: ${redact(plain(error))}`,
          true,
        );
      }
    },
  };
  const thread: ToolRegistration<typeof THREAD_PARAMETERS> = {
    name: RECALL_THREAD_TOOL,
    description:
      "Read one of Crew's threads as a transcript: the owner's messages, your replies, your tool calls and their results, each clipped. A long transcript comes in pages.",
    parameters: THREAD_PARAMETERS,
    replay: 'safe',
    execute: async (args) => {
      const page = args.page ?? 1;
      try {
        const messages = await source.messages(args.key);
        if (!messages) return said(`Crew has no thread ${args.key}.`, true);
        const rendered = renderTranscript(messages);
        if (!rendered) return said(`Thread ${args.key} holds no messages.`);
        const { text, pages } = pageOf(rendered, page);
        if (!text) {
          return said(
            `Thread ${args.key} has ${count(pages, 'page')}; page ${page} is past the end.`,
            true,
          );
        }
        return said(`[${args.key}, page ${page} of ${pages}]\n${text}`);
      } catch (error) {
        return said(
          `The thread could not be read: ${redact(plain(error))}`,
          true,
        );
      }
    },
  };
  return [threads, thread];
}
