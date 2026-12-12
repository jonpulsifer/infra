import type { Channel, HistoryMessage, ThreadRef } from './channel.ts';
import { isNotice } from './notices.ts';

export const REPLAY_MESSAGES = 40;
export const REPLAY_CHARS = 8_000;
export const REPLAY_PAGES = 2;
const PAGE = 100;

export const ASSIGNMENT = '📋 assignment';

const HEADER = 'Earlier messages in this thread, before this session started:';
const FOOTER =
  'Those messages are context only. Answer the message that follows.';
const SEPARATORS = 6;

export interface ReplayOptions {
  me: string;
  skip: readonly string[];
  command?(text: string): boolean;
}

export function assignmentPost(text: string): string {
  return `${ASSIGNMENT}\n${text}`;
}

function assignmentOf(content: string): string | null {
  const text = content.trim();
  return text.startsWith(`${ASSIGNMENT}\n`)
    ? text.slice(ASSIGNMENT.length + 1).trim()
    : null;
}

function render(
  message: HistoryMessage,
  me: string,
  assignment = false,
): string {
  if (assignment) return `assignment: ${assignmentOf(message.content)}`;
  const who = message.authorId === me ? 'you' : message.authorName;
  return `${who}: ${message.content.trim()}`;
}

function eligible(
  message: HistoryMessage,
  allowed: ReadonlySet<string>,
  { me, skip, command }: ReplayOptions,
): boolean {
  if (message.authorId === me) {
    if (isNotice(message.content)) return false;
  } else if (
    message.authorIsBot ||
    !allowed.has(message.authorId) ||
    command?.(message.content)
  ) {
    return false;
  }
  const text = message.content.trim();
  if (!text) return false;
  return !skip.includes(assignmentOf(text) ?? text);
}

export async function replayPreamble(
  channel: Channel,
  thread: ThreadRef,
  options: ReplayOptions,
): Promise<string | null> {
  const kept: HistoryMessage[] = [];
  let characters = HEADER.length + FOOTER.length + SEPARATORS;
  let before: string | undefined;
  let full = false;
  let whole = false;
  let first: HistoryMessage | null = null;
  for (let page = 0; page < REPLAY_PAGES && !full; page += 1) {
    const batch = await channel.history(thread, { limit: PAGE, before });
    if (batch.length === 0) {
      whole = true;
      break;
    }
    before = batch.at(-1)?.id;
    for (const message of batch) {
      if (
        message.authorId === options.me &&
        message.id !== thread.thread &&
        !isNotice(message.content)
      ) {
        first = message;
      }
      if (!eligible(message, channel.allowedUserIds, options)) continue;
      const line = render(message, options.me);
      if (characters + line.length + 1 > REPLAY_CHARS) {
        full = true;
        break;
      }
      kept.push(message);
      characters += line.length + 1;
      if (kept.length >= REPLAY_MESSAGES) {
        full = true;
        break;
      }
    }
    if (batch.length < PAGE) {
      whole = !full;
      break;
    }
  }
  if (kept.length === 0) return null;
  const assignment =
    whole &&
    first &&
    kept.includes(first) &&
    assignmentOf(first.content) !== null
      ? first
      : null;
  const lines = kept
    .reverse()
    .map((message) => render(message, options.me, message === assignment))
    .join('\n');
  return `${HEADER}\n\n${lines}\n\n${FOOTER}\n\n`;
}
