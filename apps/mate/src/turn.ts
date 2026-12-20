import type { AssistantMessage, Message } from '@earendil-works/pi-ai';
import { type EntryRecord, ToolResultEntry } from '@earendil-works/pi-durable';
import { ActivityCounter, knownCost } from './analytics.ts';
import { candidate, category } from './tool-usage.ts';

type MessageChange =
  | {
      type: 'text_start' | 'thinking_start';
      block: AssistantMessage['content'][number];
    }
  | { type: 'text_delta' | 'thinking_delta'; delta: string }
  | { type: 'message'; message: AssistantMessage };

export type TurnEvent =
  | { type: 'message_start'; message: Message }
  | { type: 'message_update'; changes: readonly MessageChange[] }
  | { type: 'compressing'; active: boolean }
  | { type: 'compressed'; entry: EntryRecord }
  | { type: 'message_end'; entry: EntryRecord }
  | {
      type: 'tool_execution_start';
      toolCallId: string;
      toolName: string;
      args: unknown;
    }
  | {
      type: 'tool_execution_end';
      toolCallId: string;
      toolName: string;
      entry?: EntryRecord;
      result?: { isError: boolean };
    }
  | { type: 'auto_retry_start'; attempt: number }
  | { type: 'run_end' };

import type { ToolCall } from './channel.ts';
import type { Clock, Handle } from './clock.ts';
import {
  type LeaseEvent,
  type MintStep,
  SANDBOX_CARD_ID,
  WORKSPACE,
} from './lease.ts';
import type { Instruments } from './metrics.ts';
import {
  CONNECTING,
  MINT_FAILED,
  MINT_STEPS,
  SANDBOX_LOST,
  SANDBOX_READY,
  WAITING,
} from './notices.ts';
import { redact } from './redact.ts';
import { oneLine } from './reply.ts';
import {
  CHATGPT_PROVIDER,
  REASONS,
  type Route,
  type RouteEvent,
} from './route.ts';
import type { PromptSink, Update } from './sandbox.ts';

export const THINKING = 'thinking…';
export const CARD_DELAY_MS = 1_000;
export const COMMAND_TITLE_MAX = 80;

const PATH_TOOLS: ReadonlySet<string> = new Set(['read', 'write', 'edit']);
const SLOW_STEPS: ReadonlySet<MintStep> = new Set([
  'creating',
  'booting',
  'adopting',
  'resuming',
  'restoring',
]);
const KTHX_PREFIX = 'kthx_';

function firstLine(text: string): string {
  const line = text.split('\n').find((one) => one.trim()) ?? '';
  return line.length > COMMAND_TITLE_MAX
    ? `${line.slice(0, COMMAND_TITLE_MAX - 1)}…`
    : line;
}

function field(args: unknown, key: string): string | null {
  if (typeof args !== 'object' || args === null) return null;
  const value = (args as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : null;
}

function relative(path: string): string {
  if (path === WORKSPACE) return '.';
  return path.startsWith(`${WORKSPACE}/`)
    ? path.slice(WORKSPACE.length + 1)
    : path;
}

export function toolTitle(name: string, args: unknown): string {
  let title = name;
  if (name === 'bash') {
    const command = field(args, 'command');
    title = `$ ${command === null ? '…' : firstLine(redact(command))}`;
  } else if (PATH_TOOLS.has(name)) {
    const path = field(args, 'path');
    title = path === null ? name : `${name} ${relative(path)}`;
  } else if (name.startsWith(KTHX_PREFIX)) {
    title = `kthx: ${name.slice(KTHX_PREFIX.length)}`;
  } else if (name.startsWith('site_')) {
    const site = field(args, 'site') ?? field(args, 'name');
    const act = name.slice('site_'.length).replaceAll('_', ' ');
    title = `site: ${act}`;
    if (site && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(site)) {
      const label = /sk-[a-z0-9-]{8,}/.test(site) ? '[redacted]' : site;
      return oneLine(`${redact(title)} ${label}`);
    }
  } else if (name === 'subagent_run' || name === 'subagent_spawn') {
    const role = field(args, 'role') ?? 'subagent';
    const agent = field(args, 'agent');
    const label = field(args, 'title') ?? field(args, 'prompt');
    const who = agent ? `${role}/${agent}` : role;
    title = label
      ? `subagent (${who}): ${firstLine(redact(label))}`
      : `subagent (${who})`;
  } else if (name === 'subagent_message') {
    const id = field(args, 'id');
    title = id ? `subagent message ${id}` : 'subagent message';
  } else if (name === 'subagent_wait') {
    const mode = field(args, 'mode') ?? 'all';
    title = `subagent wait (${mode})`;
  } else if (name === 'subagent_manage') {
    const act = field(args, 'action') ?? 'manage';
    const id = field(args, 'id');
    title = id ? `subagent ${act} ${id}` : `subagent ${act}`;
  } else if (name === 'worktree') {
    const act = field(args, 'action') ?? 'list';
    const id = field(args, 'id');
    title = id ? `worktree ${act} ${id}` : `worktree ${act}`;
  } else if (name === 'handoff') {
    const goal = field(args, 'goal');
    title = goal ? `handoff: ${firstLine(redact(goal))}` : 'handoff';
  } else if (name === 'report_handoff') {
    title = 'report handoff';
  }
  return oneLine(redact(title));
}

export class SandboxCard {
  private title: string | null = null;
  private shown = false;
  private timer: Handle | null = null;

  constructor(
    private readonly draw: (call: ToolCall) => void,
    private readonly clock: Clock,
  ) {}

  event(event: LeaseEvent): void {
    switch (event.kind) {
      case 'waiting':
        this.open(
          `${WAITING} · ${event.ahead > 0 ? `${event.ahead} ahead` : 'next up'}`,
          true,
        );
        return;
      case 'step':
        this.open(MINT_STEPS[event.step], SLOW_STEPS.has(event.step));
        return;
      case 'connecting':
        this.open(CONNECTING, false);
        return;
      case 'ready':
        this.close(SANDBOX_READY, 'complete');
        return;
      case 'failed':
        this.show(
          oneLine(redact(`${MINT_FAILED}: ${event.error}`)),
          'error',
          'failed',
        );
        this.stop();
        return;
      case 'lost':
        this.show(SANDBOX_LOST, 'error', 'interrupted');
        this.stop();
        return;
    }
  }

  end(): void {
    this.disarm();
  }

  private open(title: string, now: boolean): void {
    this.title = title;
    if (this.shown || now) {
      this.disarm();
      this.show(title, 'in_progress');
      return;
    }
    this.timer ??= this.clock.after(CARD_DELAY_MS, () => {
      this.timer = null;
      if (this.title) this.show(this.title, 'in_progress');
    });
  }

  private close(title: string, state: ToolCall['state']): void {
    if (this.shown) this.show(title, state);
    this.stop();
  }

  private show(
    title: string,
    state: ToolCall['state'],
    failure?: ToolCall['failure'],
  ): void {
    this.shown = state === 'in_progress';
    this.draw({
      id: SANDBOX_CARD_ID,
      title,
      state,
      ...(failure && { failure }),
    });
  }

  private stop(): void {
    this.disarm();
    this.title = null;
    this.shown = false;
  }

  private disarm(): void {
    if (this.timer) this.clock.cancel(this.timer);
    this.timer = null;
  }
}

function spokenText(message: AssistantMessage): string {
  return message.content
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('');
}

function assistant(message: Message | undefined): AssistantMessage | null {
  return message?.role === 'assistant' ? message : null;
}

function verification(name: string, args: unknown) {
  const command = name === 'bash' && field(args, 'command');
  if (
    !command ||
    !/^(?:bun (?:test|run (?:test|typecheck|lint))|mise run (?:format:check|lint|ts:check|docs:check)|git diff --check|gh pr checks \d+)(?: [\w./:=@+-]+)*$/.test(
      command,
    )
  )
    return;
  return command;
}

function testTotals(output?: string) {
  const tail = output?.slice(-1024).trimEnd();
  const match =
    tail &&
    /(?:^|\n) *(\d{1,8}) pass\n(?: *(\d{1,8}) skip\n)? *(\d{1,8}) fail\n(?: *\d+ expect\(\) calls?\n)?Ran (\d+) tests? across \d+ files?\. \[[^\n]+\]$/.exec(
      tail,
    );
  if (!match) return;
  const passed = Number(match[1]);
  const skipped = Number(match[2] ?? 0);
  const failed = Number(match[3]);
  if (passed + failed + skipped === Number(match[4]))
    return { passed, failed, skipped };
}

export class TurnTranslator {
  inspector?: NonNullable<ToolCall['context']>['inspector'];
  sizes?: NonNullable<ToolCall['context']>['sizes'];
  readonly activity = new ActivityCounter();
  private readonly tools = new Map<string, ToolCall>();
  private readonly seeded = new Map<string, string>();
  private readonly categories = new Map<string, string>();
  private previousCategory = '';
  private readonly attempts = new Map<
    string,
    { start: number; candidate?: string; check?: string; earlier?: string[] }
  >();
  private readonly failedChecks = new Map<string, string[]>();
  private readonly card: SandboxCard;
  private readonly startedAt: number;
  private status: string | null = null;
  private thinking = false;
  private compressing = false;
  private sawText = false;
  private retrying: string | null = null;
  private routing: string | null = null;
  private readonly routes = new Set<Route>();
  private modelLabel: string | null = null;
  private lastModel: string | null = null;
  private fallbackModel: string | null = null;
  private fallbackRefused = false;
  private shown = '';
  private stopped = false;
  firstTokenMs: number | null = null;
  costUsd = 0;
  readonly tokens = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };

  constructor(
    private readonly sink: PromptSink,
    private readonly clock: Clock,
    private readonly metrics: Pick<Instruments, 'toolEnded'> &
      Partial<Pick<Instruments, 'modelUsage'>>,
    private readonly maxRetries = 0,
    private readonly profile?: string,
    private readonly windowOf?: (
      provider: string,
      id: string,
    ) => number | undefined,
  ) {
    this.startedAt = clock.now();
    this.card = new SandboxCard((call) => this.tool(call), clock);
  }

  get started(): number {
    return this.startedAt;
  }

  get model(): string | null {
    return this.lastModel;
  }

  get route(): Route | 'mixed' | null {
    if (this.routes.size > 1) return 'mixed';
    return [...this.routes][0] ?? null;
  }

  get fellBack(): boolean {
    return this.fallbackRefused;
  }

  routed(event: RouteEvent, parent = true): void {
    this.routes.add(event.route);
    if (!parent) return;
    const model = `${event.model.provider}/${event.model.id}`;
    const reason =
      event.route === 'fallback' && event.reason ? REASONS[event.reason] : null;
    this.publishModel(model, reason ? `${model} · Fallback: ${reason}` : model);
    this.fallbackModel = event.route === 'fallback' ? model : null;
    if (reason) this.fallbackRefused = true;
    this.routing = reason
      ? `↪️ ${event.model.id} is answering — ${reason}`
      : null;
    this.refresh();
  }

  subagentTool(call: ToolCall): void {
    this.tool(call);
  }

  get toolCount(): number {
    return [...this.tools.keys()].filter((id) => id !== SANDBOX_CARD_ID).length;
  }

  lease(event: LeaseEvent): void {
    this.card.event(event);
  }

  seed(id: string, name: string, args: unknown): void {
    const title = toolTitle(name, args);
    this.seeded.set(id, title);
    this.categories.set(id, category(name, args));
    const running = this.tools.get(id);
    if (running && running.title === toolTitle(name, undefined)) {
      this.tool({ ...running, title });
    }
  }

  event(event: TurnEvent): void {
    switch (event.type) {
      case 'message_start': {
        const message = assistant(event.message);
        if (!message) return;
        this.showModel(message);
        this.shown = '';
        this.rememberCalls(message);
        if (message.content.some((block) => block.type === 'thinking')) {
          this.thinking = true;
          this.retrying = null;
          this.refresh();
        }
        this.say(spokenText(message));
        return;
      }
      case 'message_update':
        for (const change of event.changes) this.update(change);
        return;
      case 'compressing':
        this.compressing = event.active;
        this.refresh();
        return;
      case 'compressed': {
        if (!this.windowOf) return;
        const { data, id } = event.entry;
        const reason =
          data && typeof data === 'object' && 'reason' in data
            ? data.reason
            : null;
        const cause =
          reason === 'threshold'
            ? 'Window threshold'
            : reason === 'overflow'
              ? 'Context overflow'
              : reason === 'manual'
                ? 'Manual'
                : 'Summary saved';
        this.send({
          kind: 'tool',
          call: {
            id: `compression:${id}`,
            state: 'complete',
            title: `Context compressed · ${cause}`,
          },
        });
        this.send({
          kind: 'tool',
          call: {
            id: 'context',
            state: 'complete',
            title: 'Awaiting next usage report',
          },
        });
        return;
      }
      case 'message_end':
        this.ended(assistant(event.entry.model?.[0]));
        return;
      case 'tool_execution_start': {
        const check = verification(event.toolName, event.args);
        const label =
          event.args === undefined
            ? (this.categories.get(event.toolCallId) ??
              category(event.toolName, undefined))
            : category(event.toolName, event.args);
        this.categories.set(event.toolCallId, label);
        this.attempts.set(event.toolCallId, {
          start: this.clock.now(),
          candidate: candidate(this.previousCategory, label),
          check,
          earlier: check ? this.failedChecks.get(check) : undefined,
        });
        this.previousCategory = label;
        this.retrying = null;
        this.routing = null;
        this.tool({
          id: event.toolCallId,
          title:
            event.args === undefined
              ? (this.seeded.get(event.toolCallId) ??
                toolTitle(event.toolName, event.args))
              : toolTitle(event.toolName, event.args),
          state: 'in_progress',
        });
        return;
      }
      case 'tool_execution_end': {
        const known = this.tools.get(event.toolCallId);
        const result = event.entry?.model?.find(
          (message) =>
            message.role === 'toolResult' &&
            message.toolCallId === event.toolCallId,
        );
        const isError =
          event.result?.isError ??
          (result?.role === 'toolResult' ? result.isError : undefined);
        const content = result?.role === 'toolResult' ? result.content : [];
        const hasDiagnostics =
          ToolResultEntry.is(event.entry) &&
          event.entry.data?.diagnostics?.length;
        const output = content.at(hasDiagnostics ? -2 : -1);
        const detail =
          isError === undefined
            ? { failure: 'unknown' as const }
            : isError
              ? toolFailure(content, event.entry)
              : {};
        const sample = {
          category:
            this.categories.get(event.toolCallId) ??
            category(event.toolName, undefined),
          candidate: this.attempts.get(event.toolCallId)?.candidate,
          textChars: content.reduce(
            (sum, part) => sum + (part.type === 'text' ? part.text.length : 0),
            0,
          ),
        };
        this.metrics.toolEnded(event.toolName, isError !== false, sample);
        this.activity.tool(event.toolName, isError !== false, sample);
        this.categories.delete(event.toolCallId);
        this.tool({
          id: event.toolCallId,
          title:
            known?.title ??
            this.seeded.get(event.toolCallId) ??
            toolTitle(event.toolName, undefined),
          state: isError === false ? 'complete' : 'error',
          ...detail,
          ...this.finishAttempt(
            event.toolCallId,
            detail.failure,
            output?.type === 'text' ? output.text : undefined,
          ),
        });
        return;
      }
      case 'auto_retry_start':
        this.activity.retry();
        this.retrying = `⏳ the model stumbled — retrying (${event.attempt}/${Math.max(event.attempt, this.maxRetries)})`;
        this.refresh();
        return;
      case 'run_end':
        this.end();
        return;
      default:
        return;
    }
  }

  end(): void {
    this.card.end();
    this.retrying = null;
    this.routing = null;
    this.thinking = false;
    this.setStatus(null);
  }

  stop(): void {
    this.stopped = true;
    this.card.end();
  }

  private finishAttempt(
    id: string,
    failure: ToolCall['failure'],
    output?: string,
  ) {
    const attempt = this.attempts.get(id);
    if (!attempt) return {};
    this.attempts.delete(id);
    const { check, earlier } = attempt;
    const durationMs = this.clock.now() - attempt.start;
    const tests = check?.startsWith('bun test')
      ? testTotals(output)
      : undefined;
    let retryOf: string[] | undefined;
    if (check && failure === 'failed') {
      this.failedChecks.set(check, [
        ...(this.failedChecks.get(check) ?? []),
        id,
      ]);
    } else if (check && !failure && !tests?.failed && earlier?.length) {
      const failures = this.failedChecks.get(check) ?? [];
      const eligible = new Set(earlier);
      retryOf = failures.filter((previous) => eligible.has(previous));
      this.failedChecks.set(
        check,
        failures.filter((previous) => !eligible.has(previous)),
      );
    }
    return {
      ...(durationMs > 0 && { durationMs }),
      ...(retryOf?.length && { retryOf }),
      ...(tests && { tests }),
    };
  }

  private update(change: MessageChange): void {
    switch (change.type) {
      case 'text_start':
        if (change.block.type === 'text') this.say(change.block.text);
        return;
      case 'text_delta':
        this.say(change.delta);
        return;
      case 'thinking_start':
      case 'thinking_delta':
        this.thinking = true;
        this.retrying = null;
        this.refresh();
        return;
      case 'message':
        this.rememberCalls(change.message);
        if (change.message.content.some((block) => block.type === 'thinking')) {
          this.thinking = true;
          this.retrying = null;
          this.refresh();
        }
        this.rest(change.message);
        return;
      default:
        return;
    }
  }

  private showModel(message: AssistantMessage): string {
    const model = `${message.provider}/${message.model}`;
    if (this.lastModel !== model) this.publishModel(model, model);
    return model;
  }

  private publishModel(model: string, label: string): void {
    if (!this.profile || this.modelLabel === label) return;
    this.lastModel = model;
    this.modelLabel = label;
    this.send({ kind: 'model', model: label });
  }

  private ended(message: AssistantMessage | null): void {
    if (!message) return;
    this.rememberCalls(message);
    const { input, cacheRead, cacheWrite, output, cost } = message.usage;
    const model = this.showModel(message);
    const tokens = { input, cacheRead, cacheWrite, output };
    const limit = this.windowOf?.(message.provider, message.model);
    const used = input + cacheRead + cacheWrite + output;
    if (limit && used > 0)
      this.send({
        kind: 'tool',
        call: {
          id: 'context',
          state: 'complete',
          title: `${used} / ${limit} tokens`,
          context: {
            used,
            limit,
            ...(this.inspector && { inspector: this.inspector }),
            ...(this.sizes && { sizes: this.sizes }),
          },
        },
      });
    this.tokens.input += input;
    this.tokens.cacheRead += cacheRead;
    this.tokens.cacheWrite += cacheWrite;
    this.tokens.output += output;
    const subscription = message.provider === CHATGPT_PROVIDER;
    const billed = cost?.totalFromProvider === true;
    const total = subscription && !billed ? 0 : cost?.total;
    this.activity.message(
      model,
      tokens,
      knownCost(total) && (total > 0 || cost?.totalFromProvider || subscription)
        ? total
        : null,
      {
        fallback: this.fallbackModel === model,
        error: message.stopReason === 'error',
        billed,
      },
    );
    this.fallbackModel = null;
    if (this.profile) this.metrics.modelUsage?.(model, this.profile, tokens);
    if (knownCost(total)) this.costUsd += total;
    if (message.stopReason !== 'aborted' || this.shown) this.rest(message);
    this.shown = '';
  }

  private rememberCalls(message: AssistantMessage): void {
    for (const block of message.content) {
      if (block.type === 'toolCall') {
        this.seed(block.id, block.name, block.arguments);
      }
    }
  }

  private rest(message: AssistantMessage): void {
    const text = spokenText(message);
    if (text.startsWith(this.shown)) this.say(text.slice(this.shown.length));
  }

  private say(delta: string): void {
    if (!delta) return;
    this.shown += delta;
    this.firstTokenMs ??= this.clock.now() - this.startedAt;
    this.sawText = true;
    this.retrying = null;
    this.routing = null;
    this.send({ kind: 'text', delta });
    this.refresh();
  }

  private tool(call: ToolCall): void {
    const known = this.tools.get(call.id);
    this.tools.set(call.id, call);
    if (
      known?.title !== call.title ||
      known.state !== call.state ||
      known.failure !== call.failure ||
      known.diagnostic !== call.diagnostic ||
      JSON.stringify(known.subagent) !== JSON.stringify(call.subagent)
    ) {
      this.send({ kind: 'tool', call });
    }
    this.refresh();
  }

  private refresh(): void {
    if (this.compressing) {
      this.setStatus('Compressing context…');
      return;
    }
    const running = [...this.tools.values()]
      .filter((tool) => tool.state === 'in_progress')
      .at(-1);
    this.setStatus(
      running
        ? `${running.title}…`
        : (this.retrying ??
            this.routing ??
            (this.thinking && !this.sawText ? THINKING : null)),
    );
  }

  private setStatus(line: string | null): void {
    if (line === this.status) return;
    this.status = line;
    this.send({ kind: 'status', line });
  }

  private send(update: Update): void {
    if (!this.stopped) this.sink.update(update);
  }
}

function toolFailure(
  content: readonly { type: string; text?: string }[],
  entry?: EntryRecord,
): Required<Pick<ToolCall, 'failure' | 'diagnostic'>> {
  if (
    ToolResultEntry.is(entry) &&
    entry.data?.diagnostics?.some(
      ({ code, severity }) => code === 'interrupted' && severity === 'error',
    )
  ) {
    return {
      failure: 'interrupted',
      diagnostic:
        'The tool was interrupted and may have partially run. Check its effects before retrying.',
    };
  }
  const text = content.map((block) => block.text ?? '').join('\n');
  const exit = /\bexit(?:ed with)? (?:code|status)[: ]+(\d{1,3})\b/i.exec(
    text,
  )?.[1];
  if (exit)
    return {
      failure: 'failed',
      diagnostic: `Process exited with code ${exit}.`,
    };
  const error =
    /^(Error|TypeError|RangeError|ReferenceError|SyntaxError|TimeoutError|AbortError):/m.exec(
      text,
    )?.[1];
  return {
    failure: 'failed',
    diagnostic: error
      ? `${error}: the tool failed. Raw output is not shown in chat.`
      : 'The tool failed. Raw output is not shown in chat.',
  };
}
