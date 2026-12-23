import type { api } from './api.ts';
import {
  emptyView,
  loaded,
  mergeSubagents,
  reduce,
  refetched,
  type ThreadEvent,
  type ThreadView,
  upsertSubagent,
} from './events.ts';
import type { Message, SubagentSummary } from './types.ts';

type Display = {
  view: ThreadView;
  subagents: SubagentSummary[];
  hasEarlier: boolean;
  reconnecting: boolean;
};

type Resource = 'messages' | 'subagents';
type Read = { retry?: ReturnType<typeof setTimeout> };

export class TurnRecovery {
  private display: Display;
  private view: ThreadView;
  private subagents: SubagentSummary[] = [];
  private hasEarlier = false;
  private waitingForState: 'resume' | 'reset' | null = null;
  private streamReady = false;
  private active = false;
  private earlier: object | null = null;
  private readonly reads = new Map<Resource, Read>();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly thread: string | null,
    private readonly source: Pick<typeof api, 'messages' | 'subagents'>,
    busy = false,
    private readonly retryMs = 3_000,
  ) {
    this.view = emptyView(busy);
    this.display = {
      view: this.view,
      subagents: this.subagents,
      hasEarlier: false,
      reconnecting: false,
    };
  }

  snapshot = () => this.display;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private publish() {
    if (this.display.reconnecting && (this.waitingForState || this.reads.size))
      return;
    this.display = {
      view: this.view,
      subagents: this.subagents,
      hasEarlier: this.hasEarlier,
      reconnecting: false,
    };
    for (const listener of this.listeners) listener();
  }

  private invalidate() {
    this.earlier = null;
    for (const read of this.reads.values()) clearTimeout(read.retry);
    this.reads.clear();
  }

  open = () => {
    this.active = true;
    this.invalidate();
    void this.refresh('messages');
    this.refreshSubagents();
  };

  disconnect = () => {
    this.close();
    this.waitingForState ??= 'resume';
    if (this.view.delivery) this.view = { ...this.view, delivery: null };
    if (this.display.reconnecting) return;
    if (this.display.view.delivery)
      this.display = {
        ...this.display,
        view: { ...this.display.view, delivery: null },
      };
    this.display = { ...this.display, reconnecting: true };
    for (const listener of this.listeners) listener();
  };

  close = () => {
    this.active = false;
    this.invalidate();
  };

  private async refresh(resource: Resource, before = this.subagents) {
    if (!this.active || !this.thread) return;
    clearTimeout(this.reads.get(resource)?.retry);
    const read: Read = {};
    this.reads.set(resource, read);
    try {
      if (resource === 'messages') {
        const page = await this.source.messages(this.thread);
        if (this.reads.get(resource) !== read) return;
        this.view = refetched(this.view, page.messages);
        this.hasEarlier = page.hasEarlier;
      } else {
        const list = await this.source.subagents(this.thread);
        if (this.reads.get(resource) !== read) return;
        this.subagents = mergeSubagents(this.subagents, list, before);
      }
    } catch {
      if (this.reads.get(resource) !== read) return;
      read.retry = setTimeout(
        () => void this.refresh(resource, before),
        this.retryMs,
      );
      return;
    }
    this.reads.delete(resource);
    this.publish();
  }

  refreshSubagents = () => void this.refresh('subagents');

  loadEarlier = async () => {
    const oldest = this.view.messages[0]?.id;
    if (
      !this.active ||
      !this.thread ||
      !oldest ||
      this.display.reconnecting ||
      this.earlier
    )
      return;
    const read = {};
    this.earlier = read;
    try {
      const page = await this.source.messages(this.thread, oldest);
      if (this.earlier !== read) return;
      this.view = loaded(this.view, page.messages);
      this.hasEarlier = page.hasEarlier;
      this.publish();
    } catch {
      return;
    } finally {
      if (this.earlier === read) this.earlier = null;
    }
  };

  hintBusy() {
    if (!this.streamReady && !this.view.turn) this.awaiting(true);
  }

  awaiting = (on: boolean) => {
    this.view = { ...this.view, awaiting: on };
    this.publish();
  };

  add = (message: Message) => {
    this.view = reduce(this.view, { type: 'message', message });
    this.publish();
  };

  receive(event: ThreadEvent, restart: () => void) {
    if (!this.active) return;
    this.streamReady = true;
    if (event.type === 'reset') {
      this.disconnect();
      this.view = reduce(this.view, event);
      this.subagents = [];
      this.waitingForState = 'reset';
      this.open();
      return;
    }
    if (event.type === 'state') {
      if (this.waitingForState === 'reset' && event.busy && !this.view.turn) {
        this.waitingForState = 'resume';
        restart();
        return;
      }
      this.waitingForState = null;
    }
    if (event.type === 'subagent') {
      this.subagents = upsertSubagent(this.subagents, event.subagent);
    } else {
      const next = reduce(this.view, event);
      if (this.view === next && !this.display.reconnecting) return;
      this.view = next;
    }
    this.publish();
  }
}
