import type { ImageContent } from '@earendil-works/pi-ai';
import type { PersonalGithubView } from './personal-github.ts';

export type ChannelName = 'discord' | 'slack' | 'web';

export interface ThreadRef {
  readonly channel: ChannelName;
  readonly chat: string;
  readonly thread: string;
}

export function threadKey(thread: ThreadRef): string {
  return thread.channel === 'slack'
    ? `slack:${thread.chat}:${thread.thread}`
    : `${thread.channel}:${thread.thread}`;
}

export interface Person {
  readonly admin?: boolean;
  readonly agentAccess?: {
    readonly all: boolean;
    readonly ids: readonly string[];
    readonly personalGithub?: PersonalGithubView;
  };
  readonly id: string;
  readonly name: string;
  readonly profile: string;
  readonly dailyTurns: number;
}

export interface Inbound {
  readonly rex?: import('./rex-tool.ts').RexGrant;
  readonly channel: ChannelName;
  readonly id: string;
  readonly chat: string;
  readonly threadId: string | null;
  readonly authorId: string;
  readonly authorIsBot: boolean;
  readonly content: string;
  readonly model?: string;
  readonly effort?: import('./thread-store.ts').ThreadRow['effort'];
  readonly image?: ImageContent;
  readonly images?: readonly ImageContent[];
  readonly mentionsMe: boolean;
  readonly onResult?: (result: string | null) => void;
}

export interface Attachment {
  readonly name: string;
  readonly type: string | null;
  readonly bytes: number | null;
}

const ATTACHMENT_NAME_MAX = 100;

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function withAttachments(
  content: string,
  files: readonly Attachment[],
): string {
  if (files.length === 0) return content;
  const listed = files.map((file) => {
    const name = file.name.replace(/[\s[\]]+/g, ' ').trim() || 'unnamed';
    const facts = [
      file.type,
      file.bytes === null ? null : size(file.bytes),
    ].filter(Boolean);
    const short =
      name.length > ATTACHMENT_NAME_MAX
        ? `${name.slice(0, ATTACHMENT_NAME_MAX - 1)}…`
        : name;
    return facts.length > 0 ? `${short} (${facts.join(', ')})` : short;
  });
  const note = `[attached files you cannot open: ${listed.join('; ')}. Ask for their text if it matters.]`;
  return content.trim() ? `${content}\n\n${note}` : note;
}

export interface HistoryMessage {
  id: string;
  authorId: string;
  authorName: string;
  authorIsBot: boolean;
  content: string;
}

export interface HistoryQuery {
  limit: number;
  before?: string;
}

export type InboundDropReason =
  | 'no-mention'
  | 'channel'
  | 'thread-create'
  | 'stale'
  | 'subtype';

export type Outcome = 'done' | 'stopped' | 'failed';

export type ToolState = 'in_progress' | 'complete' | 'error';

export interface ToolCallSubagentSummary {
  readonly id: string;
  readonly role: string;
  readonly agent?: string;
  readonly model?: string;
  readonly isolation?: 'shared' | 'worktree' | 'ephemeral-sandbox';
  readonly status: 'running' | 'idle' | 'done' | 'failed' | 'aborted';
  readonly branch?: string | null;
  readonly currentTool?: string | null;
  readonly toolCount?: number;
  readonly turns?: number;
  readonly costUsd?: number;
  readonly costEstimated?: boolean;
  readonly totalTokens?: number;
  readonly summary?: string | null;
}

export interface ToolCall {
  readonly id: string;
  readonly title: string;
  readonly state: ToolState;
  readonly context?: {
    used: number;
    limit: number;
    inspector?: import('./context-size.ts').ContextInspector;
    sizes?: { label: string; tokens: number }[];
  };
  readonly failure?: 'failed' | 'interrupted' | 'unknown';
  readonly diagnostic?: string;
  readonly afterSteps?: number;
  readonly durationMs?: number;
  readonly retryOf?: readonly string[];
  readonly tests?: { passed: number; failed: number; skipped: number };
  readonly subagentId?: string;
  readonly subagent?: ToolCallSubagentSummary;
}

export interface ReplyAuthor {
  readonly authorId: string;
  readonly authorName: string;
}

export interface Canvas {
  readonly draftStatus?: string;
  live(text: string, status: string | null): Promise<void>;
  final(text: string, outcome: Outcome): Promise<void>;
  working?(): Promise<void>;
  tool?(call: ToolCall): Promise<void>;
  step?(text: string): Promise<void>;
  model?(model: string): Promise<void>;
  lastMessageId?(): string | null;
}

export interface Notice {
  say(text: string): Promise<void>;
  done(text: string | null): Promise<void>;
}

export interface MessageRef {
  readonly chat: string;
  readonly id: string;
}

export type Mark = 'seen' | Outcome;

export interface Channel {
  readonly name: ChannelName;
  readonly me: string;
  readonly allowedUserIds: ReadonlySet<string>;
  readonly allowedChannelIds: ReadonlySet<string>;
  openThread(message: Inbound, title: string): Promise<ThreadRef>;
  post(thread: ThreadRef, text: string): Promise<void>;
  notice(thread: ThreadRef): Notice;
  history(thread: ThreadRef, query: HistoryQuery): Promise<HistoryMessage[]>;
  canvas(thread: ThreadRef, asker: string, author?: ReplyAuthor): Canvas;
  archive?(thread: ThreadRef): Promise<void>;
  settle?(thread: ThreadRef): Promise<void>;
  person?(userId: string): Person | undefined;
  mark?(message: MessageRef, mark: Mark): Promise<void>;
  whisper?(thread: ThreadRef, userId: string, text: string): Promise<void>;
}

export interface AddOptions {
  readonly rehydrate?: boolean;
}

export interface Inbox {
  readonly channelNames: readonly ChannelName[];
  add(channel: Channel, options?: AddOptions): Promise<void>;
  adopt(ref: ThreadRef): void;
  onMessage(message: Inbound): Promise<void>;
  onStop(key: string, userId: string, ack: () => Promise<void>): Promise<void>;
  onThreadArchived(ref: ThreadRef): Promise<void>;
  onThreadDeleted(ref: ThreadRef): Promise<void>;
}

export interface ChannelListener {
  start(threads: Inbox): Promise<void>;
  stop(): void;
  close(): Promise<void>;
}
