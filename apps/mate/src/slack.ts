import {
  type Canvas,
  type Channel,
  type HistoryMessage,
  type Inbound,
  type InboundDropReason,
  type Inbox,
  type Mark,
  type Notice,
  type Outcome,
  type ThreadRef,
  type ToolCall,
  type ToolState,
  threadKey,
  withAttachments,
} from './channel.ts';
import { type Clock, duration, type Handle } from './clock.ts';
import { SANDBOX_CARD_ID } from './lease.ts';
import { type Log, plain } from './log.ts';
import { type Instruments, inboundIgnored } from './metrics.ts';
import { NO_REPLY, oneLine, STOPPED, splitAt } from './reply.ts';
import type { EventPayload } from './socket.ts';

export const SLACK_API = 'https://slack.com/api/';
export const CALL_TIMEOUT_MS = 15_000;
export const RETRY_LIMIT = 3;
const RETRY_FLOOR_MS = 1_000;
export const STREAM_CAP = 12_000;
export const PROCESSING_RENEW_MS = 1_800_000;
const REPLIES_PAGE = 200;
const REPLIES_PAGES = 5;
export const PLAN_ROWS = 49;
export const TITLE_CADENCE_MS = 3_000;

const REACTION: Record<Mark, string> = {
  seen: 'eyes',
  done: 'white_check_mark',
  failed: 'warning',
  stopped: 'black_square_for_stop',
};

export class SlackError extends Error {
  constructor(
    readonly method: string,
    readonly code: string,
  ) {
    super(`${method}: ${code}`);
    this.name = 'SlackError';
  }
}

export function alreadyOver(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return (
    code === 'stopped_by_user' || code === 'message_not_in_streaming_state'
  );
}

export function escapeSlack(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function escapeMentions(text: string): string {
  return text
    .replaceAll('<!', '&lt;!')
    .replaceAll('<@', '&lt;@')
    .replaceAll('<#', '&lt;#');
}

export function decodeSlack(text: string): string {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

export interface RichElement {
  type: string;
  text?: string;
  url?: string;
  name?: string;
  range?: string;
  user_id?: string;
  channel_id?: string;
  usergroup_id?: string;
  unicode?: string;
  style?: unknown;
  elements?: RichElement[];
}

export interface SlackTask {
  title?: unknown;
  status?: unknown;
  details?: unknown;
  [field: string]: unknown;
}

export interface SlackBlock {
  type: string;
  text?: unknown;
  elements?: RichElement[];
  title?: unknown;
  tasks?: SlackTask[];
}

export interface SlackFile {
  name?: string;
  title?: string;
  mimetype?: string;
  size?: number;
}

export function slackFiles(files: readonly SlackFile[] | undefined) {
  return (files ?? []).map((file) => ({
    name: file.name ?? file.title ?? '',
    type: file.mimetype ?? null,
    bytes: typeof file.size === 'number' ? file.size : null,
  }));
}

const WEB_REPLY_EVENT = 'mate_web_reply';
const WEB_REPLY_LABEL = '*Sent from Crew web by the thread owner*\n';
const OLD_WEB_REPLY_LABEL = '*Sent from mate web by the thread owner*\n';
export const SLACK_WEB_REPLY_MAX = 4_000 - WEB_REPLY_LABEL.length;

export function slackWebReply(message: SlackMessage, botId: string) {
  const metadata = message.metadata;
  const label = [WEB_REPLY_LABEL, OLD_WEB_REPLY_LABEL].find((value) =>
    message.text?.startsWith(value),
  );
  const authorId = metadata?.event_payload?.author;
  if (
    message.bot_id !== botId ||
    metadata?.event_type !== WEB_REPLY_EVENT ||
    typeof authorId !== 'string' ||
    !/^U[A-Z0-9]+$/.test(authorId) ||
    !message.text ||
    !label
  )
    return null;
  return {
    authorId,
    content: decodeSlack(message.text.slice(label.length)),
  };
}

export interface SlackMessage {
  ts: string;
  text?: string;
  files?: SlackFile[];
  user?: string;
  bot_id?: string;
  username?: string;
  subtype?: string;
  thread_ts?: string;
  blocks?: SlackBlock[];
  metadata?: { event_type?: string; event_payload?: { author?: unknown } };
}

export function spokenSlack(message: SlackMessage): string {
  const blocks = message.blocks ?? [];
  if (blocks.length === 0) return decodeSlack(message.text ?? '');
  return blocks.map(blockText).join('');
}

function blockText(block: SlackBlock): string {
  if (block.type === 'markdown') {
    return typeof block.text === 'string' ? block.text : '';
  }
  if (block.type !== 'rich_text') return '';
  return (block.elements ?? []).map(richText).join('');
}

function richText(element: RichElement): string {
  const inner = element.elements ?? [];
  const flat = () => inner.map(inline).join('');
  switch (element.type) {
    case 'rich_text_section':
      return flat();
    case 'rich_text_list':
      return `${inner
        .map(
          (item, i) =>
            `${element.style === 'ordered' ? `${i + 1}.` : '-'} ${richText(item)}`,
        )
        .join('\n')}\n`;
    case 'rich_text_preformatted':
      return `\`\`\`\n${flat()}\n\`\`\`\n`;
    case 'rich_text_quote':
      return `> ${flat()}\n`;
    default:
      return inline(element);
  }
}

function inline(element: RichElement): string {
  switch (element.type) {
    case 'text':
      return styled(element.text ?? '', element.style);
    case 'link':
      return element.text
        ? `[${element.text}](${element.url})`
        : (element.url ?? '');
    case 'user':
      return `<@${element.user_id}>`;
    case 'channel':
      return `<#${element.channel_id}>`;
    case 'usergroup':
      return `<!subteam^${element.usergroup_id}>`;
    case 'broadcast':
      return `<!${element.range}>`;
    case 'emoji':
      return emoji(element);
    default:
      return element.text ?? '';
  }
}

function emoji(element: RichElement): string {
  try {
    return String.fromCodePoint(
      ...(element.unicode ?? '')
        .split('-')
        .map((hex) => Number.parseInt(hex, 16)),
    );
  } catch {
    return `:${element.name}:`;
  }
}

function styled(text: string, style: unknown): string {
  const on = (style ?? {}) as Record<string, unknown>;
  let out = text;
  if (on.code) out = `\`${out}\``;
  if (on.italic) out = `*${out}*`;
  if (on.bold) out = `**${out}**`;
  if (on.strike) out = `~~${out}~~`;
  return out;
}

export type StreamChunk =
  | { type: 'markdown_text'; text: string }
  | { type: 'plan_update'; title: string }
  | {
      type: 'task_update';
      id: string;
      title: string;
      status: ToolState;
      details?: string;
    };

export interface StreamStart {
  channel: string;
  threadTs: string;
  userId: string;
  teamId: string;
  chunks: StreamChunk[];
}

export type SessionStatus = 'processing' | 'active' | 'closed';

export interface SlackApi {
  post(
    channel: string,
    threadTs: string,
    text: string,
    webAuthor?: string,
  ): Promise<string>;
  postRoot(channel: string, text: string): Promise<string>;
  whisper(channel: string, user: string, text: string): Promise<void>;
  edit(
    channel: string,
    ts: string,
    text: string,
    blocks?: SlackBlock[],
  ): Promise<void>;
  remove(channel: string, ts: string): Promise<void>;
  react(channel: string, ts: string, name: string): Promise<void>;
  unreact(channel: string, ts: string, name: string): Promise<void>;
  startStream(args: StreamStart): Promise<string>;
  appendStream(
    channel: string,
    ts: string,
    chunks: StreamChunk[],
  ): Promise<void>;
  stopStream(
    channel: string,
    ts: string,
    chunks?: StreamChunk[],
  ): Promise<void>;
  session(
    channel: string,
    threadTs: string,
    status: SessionStatus,
  ): Promise<void>;
  replies(channel: string, threadTs: string): Promise<SlackMessage[]>;
  rootMessage(channel: string, ts: string): Promise<SlackMessage | null>;
  message(
    channel: string,
    threadTs: string,
    ts: string,
  ): Promise<SlackMessage | null>;
  userName(userId: string): Promise<string>;
  identity(): Promise<{ userId: string; teamId: string; appBotId: string }>;
}

export function slackWeb(
  token: string,
  deps: { clock: Clock; log: Log },
): SlackApi {
  const names = new Map<string, string>();
  const warned = new Set<string>();

  async function send(
    method: string,
    body: string,
    contentType: string,
  ): Promise<Record<string, unknown>> {
    for (let attempt = 0; ; attempt += 1) {
      const response = await fetch(`${SLACK_API}${method}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': contentType,
        },
        body,
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      if (response.status === 429 && attempt < RETRY_LIMIT) {
        await response.text().catch(() => '');
        const after = Number(response.headers.get('retry-after') ?? '1');
        const waitMs = Math.max(after * 1_000, RETRY_FLOOR_MS);
        deps.log.warn('slack rate limited', { method, waitMs });
        await deps.clock.sleep(waitMs);
        continue;
      }
      if (!response.ok) {
        await response.text().catch(() => '');
        throw new SlackError(method, `HTTP ${response.status}`);
      }
      const payload = (await response.json()) as Record<string, unknown>;
      if (payload.ok !== true) {
        throw new SlackError(method, String(payload.error ?? response.status));
      }
      return payload;
    }
  }

  async function call(
    method: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return send(
      method,
      JSON.stringify(body),
      'application/json; charset=utf-8',
    );
  }

  async function read(
    method: string,
    args: Record<string, string | number>,
  ): Promise<Record<string, unknown>> {
    const form = new URLSearchParams();
    for (const [key, value] of Object.entries(args)) {
      form.set(key, String(value));
    }
    return send(
      method,
      form.toString(),
      'application/x-www-form-urlencoded; charset=utf-8',
    );
  }

  return {
    async post(channel, threadTs, text, webAuthor) {
      const sent = await call('chat.postMessage', {
        channel,
        thread_ts: threadTs,
        text: webAuthor ? WEB_REPLY_LABEL + escapeSlack(text) : text,
        ...(webAuthor
          ? {
              metadata: {
                event_type: WEB_REPLY_EVENT,
                event_payload: { author: webAuthor },
              },
              unfurl_links: false,
              unfurl_media: false,
            }
          : {}),
      });
      return String(sent.ts);
    },
    async postRoot(channel, text) {
      const sent = await call('chat.postMessage', { channel, text });
      return String(sent.ts);
    },
    async whisper(channel, user, text) {
      await call('chat.postEphemeral', { channel, user, text });
    },
    async edit(channel, ts, text, blocks) {
      await call('chat.update', {
        channel,
        ts,
        text,
        ...(blocks ? { blocks } : {}),
      });
    },
    async remove(channel, ts) {
      await call('chat.delete', { channel, ts });
    },
    async react(channel, ts, name) {
      await call('reactions.add', { channel, timestamp: ts, name }).catch(
        tolerate('already_reacted'),
      );
    },
    async unreact(channel, ts, name) {
      await call('reactions.remove', { channel, timestamp: ts, name }).catch(
        tolerate('no_reaction'),
      );
    },
    async startStream(args) {
      const started = await call('chat.startStream', {
        channel: args.channel,
        thread_ts: args.threadTs,
        recipient_user_id: args.userId,
        recipient_team_id: args.teamId,
        task_display_mode: 'plan',
        chunks: args.chunks,
      });
      return String(started.ts);
    },
    async appendStream(channel, ts, chunks) {
      await call('chat.appendStream', { channel, ts, chunks });
    },
    async stopStream(channel, ts, chunks = []) {
      await call('chat.stopStream', {
        channel,
        ts,
        ...(chunks.length > 0 ? { chunks } : {}),
      });
    },
    async session(channel, threadTs, status) {
      const set = await call('agents.sessions.setStatus', {
        status,
        channel_id: channel,
        thread_ts: threadTs,
      });
      const warning = set.warning ? String(set.warning) : '';
      if (warning && !warned.has(warning)) {
        warned.add(warning);
        deps.log.warn('slack agent session', { warning });
      }
    },
    async replies(channel, threadTs) {
      const all: SlackMessage[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < REPLIES_PAGES; page += 1) {
        const got = await read('conversations.replies', {
          channel,
          ts: threadTs,
          limit: REPLIES_PAGE,
          include_all_metadata: 'true',
          ...(cursor ? { cursor } : {}),
        });
        all.push(...((got.messages ?? []) as SlackMessage[]));
        const meta = got.response_metadata as
          | { next_cursor?: string }
          | undefined;
        cursor = meta?.next_cursor || undefined;
        if (!cursor) break;
      }
      return all;
    },
    async rootMessage(channel, ts) {
      const got = await read('conversations.history', {
        channel,
        oldest: ts,
        latest: ts,
        inclusive: 'true',
        limit: 1,
      });
      const messages = (got.messages ?? []) as SlackMessage[];
      return messages.find((message) => message.ts === ts) ?? null;
    },
    async message(channel, threadTs, ts) {
      const got = await read('conversations.replies', {
        channel,
        ts: threadTs,
        oldest: ts,
        latest: ts,
        inclusive: 'true',
      });
      const messages = (got.messages ?? []) as SlackMessage[];
      return messages.find((message) => message.ts === ts) ?? null;
    },
    async userName(userId) {
      const known = names.get(userId);
      if (known) return known;
      try {
        const got = await read('users.info', { user: userId });
        const user = got.user as
          | { profile?: { display_name?: string }; real_name?: string }
          | undefined;
        const name = user?.profile?.display_name || user?.real_name || userId;
        names.set(userId, name);
        return name;
      } catch (error) {
        deps.log.warn('slack user lookup failed', {
          userId,
          error: plain(error),
        });
        return userId;
      }
    },
    async identity() {
      const auth = await read('auth.test', {});
      return {
        userId: String(auth.user_id),
        teamId: String(auth.team_id),
        appBotId: String(auth.bot_id),
      };
    },
  };
}

export async function openSocket(appToken: string): Promise<string> {
  const opened = await fetch(`${SLACK_API}apps.connections.open`, {
    method: 'POST',
    headers: { authorization: `Bearer ${appToken}` },
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  });
  const payload = (await opened.json()) as {
    ok?: boolean;
    url?: string;
    error?: string;
  };
  if (!payload.ok || !payload.url) {
    throw new Error(`apps.connections.open: ${payload.error ?? opened.status}`);
  }
  return payload.url;
}

interface Row {
  readonly id: string;
  title: string;
  status: ToolState;
  failed: boolean;
  running: number;
}

interface Running {
  row: Row | null;
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

function taskChunk(row: Row, details: string): StreamChunk {
  return {
    type: 'task_update',
    id: row.id,
    title: escapeMentions(row.title),
    status: row.status,
    ...(details ? { details } : {}),
  };
}

function quiet(value: unknown): unknown {
  return typeof value === 'string' ? escapeMentions(value) : value;
}

function stoppedPlan(plan: SlackBlock, title: string): SlackBlock {
  if (!plan.tasks) return { ...plan, title };
  const tasks = plan.tasks.map((task) => ({
    ...task,
    title: quiet(task.title),
    details: quiet(task.details),
    status: task.status === 'in_progress' ? 'error' : task.status,
  }));
  return { ...plan, title, tasks };
}

function subagentSlackDetail(call: ToolCall): string {
  const sub = call.subagent;
  if (!sub) return '';
  const parts = [
    sub.agent ? `${sub.role}/${sub.agent}` : sub.role,
    sub.model,
    sub.branch,
    sub.status === 'running'
      ? (sub.currentTool ?? 'working')
      : (sub.summary ?? sub.status),
  ].filter((value): value is string => Boolean(value));
  return parts.length > 0
    ? escapeMentions(oneLine(parts.join(' · '), 120))
    : '';
}

class Phases {
  private rows: Row[] = [];
  private current: Row | null = null;
  private carried: string | null = null;
  private readonly running = new Map<string, Running>();
  private readonly commands = new Set<string>();
  private steps = 0;
  private readonly touched = new Map<Row, string>();
  private readonly shown = new Map<string, ToolState>();
  private readonly subagentNotes = new Map<string, string>();

  step(text: string): StreamChunk[] {
    this.carried = null;
    this.open(oneLine(text));
    return this.flush();
  }

  tool(call: ToolCall): StreamChunk[] {
    if (call.id !== SANDBOX_CARD_ID) this.commands.add(call.id);
    const known = this.running.get(call.id);
    const note = subagentSlackDetail(call);
    const nextNote =
      note && this.subagentNotes.get(call.id) !== note ? note : '';
    if (nextNote) this.subagentNotes.set(call.id, nextNote);
    if (call.state === 'in_progress') {
      if (!known) {
        const row = this.phase();
        row.running += 1;
        this.running.set(call.id, { row });
        if (nextNote) this.touch(row, `${nextNote}\n`);
      } else if (nextNote && known.row) {
        this.touch(known.row, `${nextNote}\n`);
      }
      return this.flush();
    }
    this.running.delete(call.id);
    const row = known?.row ?? this.phase();
    if (known?.row) row.running -= 1;
    if (call.state === 'error') row.failed = true;
    if (nextNote) this.touch(row, `${nextNote}\n`);
    this.release(row);
    return this.flush();
  }

  close(outcome: Outcome | null): StreamChunk[] {
    if (outcome) {
      if (outcome !== 'done') {
        for (const call of this.running.values()) {
          (call.row ?? this.phase()).failed = true;
        }
      }
      this.running.clear();
    }
    for (const row of this.rows) {
      const open = row.status === 'in_progress';
      const failed =
        (open && outcome !== null && outcome !== 'done') ||
        (outcome === 'failed' && row.failed);
      const status = failed ? 'error' : open ? 'complete' : row.status;
      if (status !== this.shown.get(row.id)) {
        this.settle(row, status);
      }
    }
    if (outcome) this.current = null;
    return this.flush();
  }

  took(chunks: StreamChunk[]): void {
    for (const chunk of chunks) {
      if (chunk.type === 'task_update') this.shown.set(chunk.id, chunk.status);
    }
  }

  reset(): void {
    this.carried = this.current?.title ?? this.carried;
    this.rows = [];
    this.current = null;
    this.touched.clear();
    this.shown.clear();
    this.subagentNotes.clear();
    for (const call of this.running.values()) call.row = null;
  }

  live(): string {
    return `Working · ${this.tally()}…`;
  }

  summary(outcome: Outcome | null, ms: number): string {
    if (outcome === null) return `${this.tally()} so far · ${duration(ms)}`;
    const facts = `${this.tally()} · ${duration(ms)}`;
    if (outcome === 'stopped') return `⏹️ Stopped · ${facts}`;
    if (outcome === 'failed') return `⚠️ Failed · ${facts}`;
    return this.commands.size > 0 ? `Ran ${facts}` : facts;
  }

  private tally(): string {
    const steps = count(this.steps, 'step');
    return this.commands.size > 0
      ? `${count(this.commands.size, 'command')} in ${steps}`
      : steps;
  }

  private phase(): Row {
    if (this.current) return this.current;
    const carried = this.carried;
    this.carried = null;
    return carried === null ? this.open('Working') : this.row(carried);
  }

  private open(title: string): Row {
    this.steps += 1;
    return this.row(title);
  }

  private row(title: string): Row {
    const last = this.rows.at(-1);
    if (last && this.rows.length >= PLAN_ROWS) {
      last.title = title;
      last.status = 'in_progress';
      this.current = last;
      this.touch(last);
      return last;
    }
    const previous = this.current;
    const row: Row = {
      id: `phase-${this.rows.length + 1}`,
      title,
      status: 'in_progress',
      failed: false,
      running: 0,
    };
    this.rows.push(row);
    this.current = row;
    if (previous) this.release(previous);
    this.touch(row);
    return row;
  }

  private release(row: Row): void {
    if (row === this.current || row.running > 0) return;
    if (row.status === 'in_progress') this.settle(row, 'complete');
  }

  private settle(row: Row, status: ToolState): void {
    row.status = status;
    this.touch(row);
  }

  private touch(row: Row, details = ''): void {
    this.touched.set(row, `${this.touched.get(row) ?? ''}${details}`);
  }

  private flush(): StreamChunk[] {
    const chunks = [...this.touched].map(([row, details]) =>
      taskChunk(row, details),
    );
    this.touched.clear();
    return chunks;
  }
}

export class SlackCanvas implements Canvas {
  private streamTs: string | null = null;
  private lastTs: string | null = null;
  private sent = 0;
  private painted = 0;
  private over = false;
  private cut: string | null = null;
  private renewing: Handle | null = null;
  private readonly phases = new Phases();
  private planned = false;
  private title: string | null = null;
  private titledAt = Number.NEGATIVE_INFINITY;
  private retitling: Handle | null = null;
  private ending = false;
  private queue: Promise<void> = Promise.resolve();
  private readonly startedAt: number;

  constructor(
    private readonly api: SlackApi,
    private readonly log: Log,
    private readonly clock: Clock,
    private readonly thread: ThreadRef,
    private readonly recipient: { userId: string; teamId: string },
    private readonly cap = STREAM_CAP,
  ) {
    this.startedAt = clock.now();
  }

  lastMessageId(): string | null {
    return this.lastTs;
  }

  async working(): Promise<void> {
    this.renew();
    await this.api.session(this.thread.chat, this.thread.thread, 'processing');
  }

  private renew(): void {
    if (this.renewing) return;
    const tick = () => {
      this.renewing = this.clock.after(PROCESSING_RENEW_MS, tick);
      void this.api
        .session(this.thread.chat, this.thread.thread, 'processing')
        .catch((error) =>
          this.log.warn('the agent session could not be held processing', {
            threadId: this.thread.thread,
            error: plain(error),
          }),
        );
    };
    this.renewing = this.clock.after(PROCESSING_RENEW_MS, tick);
  }

  private rest(): void {
    if (this.renewing) this.clock.cancel(this.renewing);
    this.renewing = null;
  }

  async live(text: string, _status: string | null): Promise<void> {
    await this.serial(() => this.stream(text));
  }

  async tool(call: ToolCall): Promise<void> {
    await this.serial(() => this.send(this.phases.tool(call)));
  }

  async step(text: string): Promise<void> {
    await this.serial(() => this.send(this.phases.step(text)));
  }

  async final(text: string, outcome: Outcome): Promise<void> {
    await this.serial(() => this.finish(text, outcome));
  }

  private serial(work: () => Promise<void>): Promise<void> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => {});
    return run;
  }

  private async finish(text: string, outcome: Outcome): Promise<void> {
    this.ending = true;
    this.unschedule();
    try {
      await this.stream(
        outcome === 'stopped' ? `${text}${text ? '\n\n' : ''}${STOPPED}` : text,
        true,
      );
      if (this.sent === 0 && outcome !== 'failed' && !this.over) {
        await this.nothing();
      }
    } finally {
      this.rest();
      await this.endStream(outcome);
      await this.settle();
      await this.mend(outcome);
    }
  }

  private async endStream(outcome: Outcome): Promise<void> {
    const ts = this.streamTs;
    this.streamTs = null;
    if (!ts || this.over) return;
    await this.api
      .stopStream(this.thread.chat, ts, this.closing(outcome))
      .catch((error) => {
        if (alreadyOver(error)) {
          this.ended(error, ts);
          return;
        }
        this.log.warn('the stream could not be stopped', {
          threadId: this.thread.thread,
          error: plain(error),
        });
      });
    this.planned = false;
  }

  private closing(outcome: Outcome | null): StreamChunk[] {
    const closes = this.phases.close(outcome);
    if (!this.planned && closes.length === 0) return [];
    const title = this.phases.summary(
      outcome,
      this.clock.now() - this.startedAt,
    );
    return [...closes, { type: 'plan_update', title }];
  }

  private async nothing(): Promise<void> {
    if (this.streamTs) {
      await this.send([{ type: 'markdown_text', text: NO_REPLY }]);
      return;
    }
    this.lastTs = await this.api.post(
      this.thread.chat,
      this.thread.thread,
      escapeSlack(NO_REPLY),
    );
  }

  private async settle(): Promise<void> {
    await this.api
      .session(this.thread.chat, this.thread.thread, 'active')
      .catch((error) =>
        this.log.warn('the agent session could not be settled', {
          threadId: this.thread.thread,
          error: plain(error),
        }),
      );
  }

  private async mend(outcome: Outcome): Promise<void> {
    const ts = this.cut;
    this.cut = null;
    if (!ts) return;
    try {
      const stored = await this.api.message(
        this.thread.chat,
        this.thread.thread,
        ts,
      );
      const blocks = stored?.blocks ?? [];
      const plan = blocks.find((block) => block.type === 'plan');
      if (!plan) return;
      const title = escapeMentions(
        this.phases.summary(outcome, this.clock.now() - this.startedAt),
      );
      const was = typeof plan.title === 'string' ? plan.title : '';
      const text = stored?.text ?? '';
      await this.api.edit(
        this.thread.chat,
        ts,
        escapeMentions(was ? text.replace(was, () => title) : text),
        blocks.map((block) =>
          block === plan ? stoppedPlan(plan, title) : block,
        ),
      );
    } catch (error) {
      this.log.warn('the stopped plan could not be retitled', {
        threadId: this.thread.thread,
        error: plain(error),
      });
    }
  }

  private async send(chunks: StreamChunk[]): Promise<void> {
    if (this.over) return;
    const tasks = chunks.some((chunk) => chunk.type === 'task_update');
    const batch =
      this.planned || tasks
        ? [...this.retitle(!this.planned), ...chunks]
        : chunks;
    if (batch.length === 0) return;
    try {
      if (this.streamTs) {
        await this.api.appendStream(this.thread.chat, this.streamTs, batch);
      } else {
        this.streamTs = await this.api.startStream({
          channel: this.thread.chat,
          threadTs: this.thread.thread,
          userId: this.recipient.userId,
          teamId: this.recipient.teamId,
          chunks: batch,
        });
        this.lastTs = this.streamTs;
      }
      this.phases.took(batch);
      if (tasks) this.planned = true;
    } catch (error) {
      if (!alreadyOver(error)) throw error;
      this.ended(error, this.streamTs);
      this.streamTs = null;
    }
  }

  private retitle(first: boolean): StreamChunk[] {
    if (this.ending && !first) return [];
    const title = escapeMentions(this.phases.live());
    if (!first && title === this.title) return [];
    const wait = this.titledAt + TITLE_CADENCE_MS - this.clock.now();
    if (!first && wait > 0) {
      this.schedule(wait);
      return [];
    }
    this.unschedule();
    this.title = title;
    this.titledAt = this.clock.now();
    return [{ type: 'plan_update', title }];
  }

  private schedule(wait: number): void {
    if (this.retitling) return;
    this.retitling = this.clock.after(wait, () => {
      this.retitling = null;
      void this.serial(() => this.send([])).catch((error) =>
        this.log.warn('the plan title could not be updated', {
          threadId: this.thread.thread,
          error: plain(error),
        }),
      );
    });
  }

  private unschedule(): void {
    if (this.retitling) this.clock.cancel(this.retitling);
    this.retitling = null;
  }

  private ended(error: unknown, ts: string | null): void {
    this.over = true;
    if (ts && this.planned) this.cut = ts;
    this.log.info('the stream was already over', {
      threadId: this.thread.thread,
      error: plain(error),
    });
  }

  private async stream(text: string, last = false): Promise<void> {
    const whole = last || !text.endsWith('<') ? text : text.slice(0, -1);
    let tail = escapeMentions(whole).slice(this.sent);
    while (tail && !this.over) {
      if (this.streamTs && this.painted >= this.cap) await this.roll();
      const [head, rest] = splitAt(tail, this.cap - this.painted);
      await this.send([{ type: 'markdown_text', text: head }]);
      this.sent += head.length;
      this.painted += head.length;
      tail = rest;
    }
  }

  private async roll(): Promise<void> {
    const ts = this.streamTs;
    if (!ts) return;
    try {
      await this.api.stopStream(this.thread.chat, ts, this.closing(null));
    } catch (error) {
      if (!alreadyOver(error)) throw error;
      this.ended(error, ts);
    }
    this.streamTs = null;
    this.painted = 0;
    this.planned = false;
    this.phases.reset();
  }
}

export class SlackNotice implements Notice {
  private ts: string | null = null;

  constructor(
    private readonly api: SlackApi,
    private readonly thread: ThreadRef,
  ) {}

  async say(text: string): Promise<void> {
    const body = escapeSlack(text);
    if (this.ts) {
      await this.api.edit(this.thread.chat, this.ts, body);
      return;
    }
    this.ts = await this.api.post(this.thread.chat, this.thread.thread, body);
  }

  async done(text: string | null): Promise<void> {
    if (text !== null) {
      await this.say(text);
      return;
    }
    const ts = this.ts;
    this.ts = null;
    if (ts) await this.api.remove(this.thread.chat, ts);
  }
}

export interface SlackChannelDeps {
  api: SlackApi;
  me: string;
  appBotId: string;
  teamId: string;
  allowedUserIds: ReadonlySet<string>;
  allowedChannelIds: ReadonlySet<string>;
  log: Log;
  clock: Clock;
  streamCap?: number;
}

function tolerate(code: string): (error: unknown) => void {
  return (error) => {
    if (error instanceof SlackError && error.code === code) return;
    throw error;
  };
}

export function slackChannel(deps: SlackChannelDeps): Channel {
  async function author(message: SlackMessage): Promise<string> {
    if (message.bot_id) return message.username ?? 'bot';
    return message.user ? deps.api.userName(message.user) : 'someone';
  }

  function speaker(message: SlackMessage): string {
    if (message.bot_id === deps.appBotId) return deps.me;
    return message.user ?? message.bot_id ?? '';
  }

  return {
    name: 'slack',
    me: deps.me,
    allowedUserIds: deps.allowedUserIds,
    allowedChannelIds: deps.allowedChannelIds,
    async openThread(message) {
      return {
        channel: 'slack',
        chat: message.chat,
        thread: message.threadId ?? message.id,
      };
    },
    async post(thread, text) {
      await deps.api.post(thread.chat, thread.thread, escapeSlack(text));
    },
    notice(thread) {
      return new SlackNotice(deps.api, thread);
    },
    async mark(message, mark) {
      if (mark === 'seen') {
        await deps.api.react(message.chat, message.id, REACTION.seen);
        return;
      }
      const results = await Promise.allSettled([
        deps.api.unreact(message.chat, message.id, REACTION.seen),
        deps.api.react(message.chat, message.id, REACTION[mark]),
      ]);
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw new Error(plain(failed.reason));
    },
    async history(thread, query) {
      const all = await deps.api.replies(thread.chat, thread.thread);
      const end = query.before
        ? all.findIndex((message) => message.ts === query.before)
        : all.length;
      const window = all
        .slice(0, end < 0 ? all.length : end)
        .reverse()
        .slice(0, query.limit);
      const read: HistoryMessage[] = [];
      for (const message of window) {
        const web = slackWebReply(message, deps.appBotId);
        if (web && deps.allowedUserIds.has(web.authorId)) {
          read.push({
            id: message.ts,
            authorId: web.authorId,
            authorName: await deps.api.userName(web.authorId),
            authorIsBot: false,
            content: web.content,
          });
          continue;
        }
        read.push({
          id: message.ts,
          authorId: speaker(message),
          authorName: await author(message),
          authorIsBot: Boolean(message.bot_id),
          content:
            message.bot_id === deps.appBotId
              ? spokenSlack(message)
              : withAttachments(
                  decodeSlack(message.text ?? ''),
                  slackFiles(message.files),
                ),
        });
      }
      return read;
    },
    canvas(thread, asker) {
      return new SlackCanvas(
        deps.api,
        deps.log,
        deps.clock,
        thread,
        { userId: asker, teamId: deps.teamId },
        deps.streamCap,
      );
    },
    async archive(thread) {
      await deps.api.session(thread.chat, thread.thread, 'closed');
    },
    async settle(thread) {
      await deps.api.session(thread.chat, thread.thread, 'active');
    },
    async whisper(thread, userId, text) {
      await deps.api.whisper(thread.chat, userId, escapeSlack(text));
    },
  };
}

export interface SlackEvent {
  type?: string;
  subtype?: string;
  hidden?: boolean;
  channel?: string;
  ts?: string;
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  text?: string;
  files?: SlackFile[];
}

const READ_SUBTYPES: ReadonlySet<string> = new Set([
  'thread_broadcast',
  'file_share',
]);

export function slackInbound(event: SlackEvent, me: string): Inbound | null {
  if (event.type !== 'message') return null;
  if ((event.subtype && !READ_SUBTYPES.has(event.subtype)) || event.hidden) {
    return null;
  }
  if (!event.channel || !event.ts) return null;
  const raw = event.text ?? '';
  return {
    channel: 'slack',
    id: event.ts,
    chat: event.channel,
    threadId: event.thread_ts ?? null,
    authorId: event.user ?? event.bot_id ?? '',
    authorIsBot: Boolean(event.bot_id),
    content: withAttachments(decodeSlack(raw), slackFiles(event.files)),
    mentionsMe: raw.includes(`<@${me}>`),
  };
}

export function slackSessionStopped(
  event: SlackEvent,
): { key: string; userId: string } | null {
  if (event.type !== 'agent_session_stopped') return null;
  if (!event.channel || !event.thread_ts) return null;
  return {
    key: threadKey({
      channel: 'slack',
      chat: event.channel,
      thread: event.thread_ts,
    }),
    userId: event.user ?? '',
  };
}

export function slackEvent(
  event: SlackEvent,
  me: string,
  on: {
    stopped(stop: { key: string; userId: string }): void;
    message(inbound: Inbound): void;
    ignored?(event: SlackEvent): void;
  },
): void {
  const stopped = slackSessionStopped(event);
  if (stopped) {
    on.stopped(stopped);
    return;
  }
  const inbound = slackInbound(event, me);
  if (inbound) on.message(inbound);
  else if (event.type === 'message' && !event.hidden) on.ignored?.(event);
}

export interface SlackEventsDeps {
  readonly me: string;
  readonly allowedUserIds: ReadonlySet<string>;
  readonly threads: Pick<Inbox, 'onMessage' | 'onStop'>;
  readonly metrics: Pick<Instruments, 'inboundDropped'>;
  readonly log: Log;
}

export function slackEvents(deps: SlackEventsDeps): {
  onEvent(payload: EventPayload): void;
  onStale(payload: EventPayload): void;
  answers(payload: EventPayload): boolean;
} {
  const ignored = (event: SlackEvent, reason: InboundDropReason) => {
    if (event.type !== 'message' || event.bot_id || !event.user) return;
    if (!deps.allowedUserIds.has(event.user)) return;
    inboundIgnored(
      deps.metrics,
      deps.log,
      {
        channel: 'slack',
        chat: event.channel ?? null,
        threadId: event.thread_ts ?? null,
        messageId: event.ts ?? null,
      },
      reason,
    );
  };
  return {
    onEvent: (payload) =>
      slackEvent(payload.event ?? {}, deps.me, {
        stopped: (stop) =>
          void deps.threads.onStop(stop.key, stop.userId, async () => {}),
        message: (inbound) => void deps.threads.onMessage(inbound),
        ignored: (event) => ignored(event, 'subtype'),
      }),
    onStale: (payload) => ignored(payload.event ?? {}, 'stale'),
    answers: (payload) => {
      const event = payload.event ?? {};
      const stop = slackSessionStopped(event);
      if (stop) return deps.allowedUserIds.has(stop.userId);
      const inbound = slackInbound(event, deps.me);
      return Boolean(
        inbound &&
          !inbound.authorIsBot &&
          deps.allowedUserIds.has(inbound.authorId),
      );
    },
  };
}
