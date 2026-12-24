import type {
  Canvas,
  Channel,
  ChannelName,
  HistoryMessage,
  HistoryQuery,
  Inbound,
  Notice,
  Outcome,
  ThreadRef,
  ToolCall,
} from '../src/channel.ts';

export interface Frame {
  text: string;
  status: string | null;
  outcome: Outcome | null;
}

export class FakeCanvas implements Canvas {
  readonly frames: Frame[] = [];
  readonly cards: ToolCall[] = [];
  readonly steps: string[] = [];
  working_ = 0;
  failTool: Error | null = null;
  failStep: Error | null = null;

  async live(text: string, status: string | null): Promise<void> {
    this.frames.push({ text, status, outcome: null });
  }

  async final(text: string, outcome: Outcome): Promise<void> {
    this.frames.push({ text, status: null, outcome });
  }

  async working(): Promise<void> {
    this.working_ += 1;
  }

  async tool(call: ToolCall): Promise<void> {
    if (this.failTool) throw this.failTool;
    this.cards.push(call);
  }

  async step(text: string): Promise<void> {
    if (this.failStep) throw this.failStep;
    this.steps.push(text);
  }

  get answer(): string {
    return this.frames.at(-1)?.text ?? '';
  }

  get outcome(): Outcome | null {
    return this.frames.at(-1)?.outcome ?? null;
  }
}

interface Posted extends HistoryMessage {
  threadId: string;
}

export type NoticeCall =
  | { call: 'post'; id: string; text: string }
  | { call: 'edit'; id: string; text: string }
  | { call: 'remove'; id: string };

class FakeNotice implements Notice {
  constructor(
    private readonly channel: FakeChannel,
    private readonly threadId: string,
  ) {}

  private id: string | null = null;

  async say(text: string): Promise<void> {
    if (this.channel.failNotice) throw this.channel.failNotice;
    this.channel.notices.push(text);
    const held = this.id && this.channel.find(this.id);
    if (held) {
      held.content = text;
      this.channel.noticeCalls.push({ call: 'edit', id: held.id, text });
      return;
    }
    const id = this.channel.say(
      this.threadId,
      text,
      this.channel.me,
      'mate',
      true,
    );
    this.id = id;
    this.channel.noticeCalls.push({ call: 'post', id, text });
  }

  async done(text: string | null): Promise<void> {
    if (text !== null) {
      await this.say(text);
      return;
    }
    if (this.channel.failNotice) throw this.channel.failNotice;
    const id = this.id;
    this.id = null;
    if (!id) return;
    this.channel.remove(id);
    this.channel.noticeCalls.push({ call: 'remove', id });
  }
}

export class FakeChannel implements Channel {
  readonly name: ChannelName = 'slack';
  readonly canvases = new Map<string, FakeCanvas>();
  readonly posted: Posted[] = [];
  readonly opened: { channelId: string; messageId: string; title: string }[] =
    [];
  readonly askers: string[] = [];
  readonly settled: string[] = [];
  readonly notices: string[] = [];
  readonly noticeCalls: NoticeCall[] = [];
  failNotice: Error | null = null;
  readonly whispers: { channelId: string; userId: string; text: string }[] = [];
  failWhisper: Error | null = null;
  private serial = 0;

  constructor(
    readonly me: string,
    readonly allowedUserIds: ReadonlySet<string>,
    readonly allowedChannelIds: ReadonlySet<string>,
  ) {}

  async openThread(message: Inbound, title: string): Promise<ThreadRef> {
    this.opened.push({
      channelId: message.chat,
      messageId: message.id,
      title,
    });
    return {
      channel: this.name,
      chat: message.chat,
      thread: message.threadId ?? message.id,
    };
  }

  async post(thread: ThreadRef, text: string): Promise<void> {
    this.say(thread.thread, text, this.me, 'mate', true);
  }

  async whisper(thread: ThreadRef, userId: string, text: string) {
    if (this.failWhisper) throw this.failWhisper;
    this.whispers.push({ channelId: thread.chat, userId, text });
  }

  async history(
    thread: ThreadRef,
    query: HistoryQuery,
  ): Promise<HistoryMessage[]> {
    const all = this.posted.filter((m) => m.threadId === thread.thread);
    const end = query.before
      ? all.findIndex((m) => m.id === query.before)
      : all.length;
    return all
      .slice(0, end < 0 ? all.length : end)
      .reverse()
      .slice(0, query.limit);
  }

  async settle(thread: ThreadRef): Promise<void> {
    this.settled.push(thread.thread);
  }

  notice(thread: ThreadRef): Notice {
    return new FakeNotice(this, thread.thread);
  }

  find(id: string): Posted | undefined {
    return this.posted.find((m) => m.id === id);
  }

  remove(id: string): void {
    const at = this.posted.findIndex((m) => m.id === id);
    if (at >= 0) this.posted.splice(at, 1);
  }

  canvas(thread: ThreadRef, asker: string): Canvas {
    this.askers.push(asker);
    const canvas = new FakeCanvas();
    this.canvases.set(thread.thread, canvas);
    return canvas;
  }

  say(
    threadId: string,
    content: string,
    authorId: string,
    authorName = 'jawn',
    authorIsBot = false,
  ): string {
    const id = `s-${++this.serial}`;
    this.posted.push({
      threadId,
      id,
      authorId,
      authorName,
      authorIsBot,
      content,
    });
    return id;
  }

  answerIn(threadId: string): string {
    return this.canvases.get(threadId)?.answer ?? '';
  }

  linesIn(threadId: string): string[] {
    return this.posted
      .filter((m) => m.threadId === threadId && m.authorId === this.me)
      .map((m) => m.content);
  }
}
