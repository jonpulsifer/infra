import type { ModelThinkingLevel as ThinkingLevel } from '@earendil-works/pi-ai';
import {
  type AnyModel,
  type Api,
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  type AuthResult,
  type Context,
  createAssistantMessageEventStream,
  isContextOverflow,
  isModelType,
  isRetryableAssistantError,
  type Model,
  type Models,
  type ModelsApiStreamOptions,
  ModelsError,
  normalizeContext,
  type ProviderResponse,
  type SimpleStreamOptions,
} from '@earendil-works/pi-ai';
import {
  estimateContextTokens,
  estimateMessageTokens,
} from '@earendil-works/pi-ai/utils/estimate';
import { type Clock, type Handle, utc } from './clock.ts';
import { type Log, plain } from './log.ts';
import type { Instruments } from './metrics.ts';
import {
  LIMIT_FALLBACK,
  PRIMARY_REFUSING,
  SIGN_IN_BROKE,
  SIGNED_OUT,
} from './notices.ts';
import { withPromptHarness } from './prompt-compiler.ts';
import { ProviderHealth } from './provider-health.ts';
import { redact } from './redact.ts';

export const CHATGPT_PROVIDER = 'openai-codex';
export const CODEX_SEARCH_PROBE = 'Run the Codex web search probe.';
const WEB_SEARCH = { type: 'web_search' };
const WEB_SEARCH_GUIDANCE =
  '## Provider web search\n\nUse web search when current public information or primary sources would help. Use only public terms in search queries: never send secrets, private URLs, repository context, logs, or personal information to web search. Cite sources you use with direct links.';

export function searchGuidance(requested: Model<Api>, primary = requested) {
  return primary.provider === CHATGPT_PROVIDER && same(requested, primary)
    ? WEB_SEARCH_GUIDANCE
    : undefined;
}

function isSearchProbe(context: Context): boolean {
  const message = context.messages.at(-1);
  if (message?.role !== 'user') return false;
  const content = message.content;
  if (typeof content === 'string') return content === CODEX_SEARCH_PROBE;
  const last = content.at(-1);
  return last?.type === 'text' && last.text === CODEX_SEARCH_PROBE;
}

export const PRIMARY_TIMEOUT_MS = 120_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
export const TRANSIENT_MS = MINUTE_MS;
export const STORE_MS = MINUTE_MS;
export const LIMIT_FIRST_MS = 5 * MINUTE_MS;
export const REJECTED_FIRST_MS = 15 * MINUTE_MS;
export const BACKOFF_MAX_MS = 2 * HOUR_MS;
export const RESET_SLACK_MS = 30_000;
export const RESET_MAX_MS = 7 * 24 * HOUR_MS;
const RESET_HEADER = 'x-codex-primary-reset-after-seconds';
const USED_HEADER = 'x-codex-primary-used-percent';

export type Route = 'primary' | 'fallback';

export type RouteReason =
  | 'limit'
  | 'auth'
  | 'unconfigured'
  | 'transient'
  | 'rejected'
  | 'store'
  | 'paused';

export type Failure = Exclude<RouteReason, 'paused'>;

export const REASONS: Readonly<Record<RouteReason, string>> = {
  limit: "ChatGPT's usage limit is reached",
  auth: "Crew's ChatGPT sign-in stopped working",
  unconfigured: 'Crew is not signed in to ChatGPT',
  transient: 'ChatGPT is not answering',
  rejected: 'ChatGPT refused the request',
  store: 'Crew cannot read its ChatGPT sign-in',
  paused: 'ChatGPT is paused',
};

export function fallbackError(message: string): string | null {
  for (const words of Object.values(REASONS)) {
    if (!message.startsWith(`${words}; `)) continue;
    const rest = message.slice(words.length + 2);
    const colon = rest.indexOf(': ');
    return colon < 0 ? rest : rest.slice(colon + 2);
  }
  return null;
}

export interface RouteEvent {
  readonly sessionId?: string;
  readonly route: Route;
  readonly reason: RouteReason | null;
  readonly model: Model<Api>;
}

export interface Fallback {
  readonly model: Model<Api>;
  readonly thinking: ThinkingLevel;
}

export type RouterNow =
  | { readonly route: 'primary' }
  | {
      readonly route: 'fallback';
      readonly reason: RouteReason;
      readonly since: number;
      readonly retryAt: number | null;
      readonly status: number | null;
    };

export interface RouterStatus {
  readonly primary: Model<Api>;
  readonly fallback: Fallback | null;
  readonly now: RouterNow;
  readonly requests: Readonly<Record<Route, number>>;
}

export interface ModelRouter {
  readonly health: ProviderHealth;
  onRoute(listener: (event: RouteEvent) => void): () => void;
  onTokenRefused(listener: (again: boolean) => void): () => void;
  claimNotice(): string | null;
  credentialChanged(stored: boolean): void;
  authBroken(): void;
  pause(untilMs: number): void;
  resume(): void;
  setFallback(fallback: Fallback): void;
  status(): RouterStatus;
}

export interface RouteOptions {
  readonly primary: Model<Api>;
  readonly fallback: Fallback | null;
  readonly clock: Clock;
  readonly log: Log;
  readonly metrics?: Pick<
    Instruments,
    'modelRouted' | 'primaryFailed' | 'primaryUp'
  >;
}

interface Outage {
  readonly id: number;
  readonly since: number;
  reason: Failure;
  until: number | null;
  resetKnown: boolean;
  status: number | null;
}

type Admission =
  | { readonly kind: 'primary'; readonly attempt: Attempt }
  | { readonly kind: 'fallback'; readonly reason: RouteReason };

interface Attempt {
  readonly model: Model<Api>;
  readonly trial: boolean;
  readonly generation: number;
}

interface Heard {
  response: ProviderResponse | null;
  model: Model<Api> | null;
}

type Call = (
  model: Model<Api>,
  context: Context,
  options: SimpleStreamOptions | undefined,
) => AssistantMessageEventStream;

const LIMIT =
  /usage.?limit|usage_limit_reached|usage_not_included|rate_limit_exceeded|limit.?reached/i;
const UNCONFIGURED = /Provider is not configured|No API key for provider/i;
const AUTH =
  /\b40[13]\b|unauthori[sz]ed|forbidden|invalid.?token|token.{0,12}(?:expired|invalidated|revoked)|authentication token|Failed to extract accountId/i;
const STORE = /Credential store/i;
const TIMED_OUT = /timed? ?out|timeout/i;

const unpricedModels = new WeakMap<Model<Api>, Model<Api>>();

export function unpriced(model: Model<Api>): Model<Api> {
  if (model.provider !== CHATGPT_PROVIDER) return model;
  let free = unpricedModels.get(model);
  if (!free) {
    free = {
      ...model,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
    unpricedModels.set(model, free);
  }
  return free;
}

export function spec(model: Model<Api>): string {
  return `${model.provider}/${model.id}`;
}

function same(a: Model<Api>, b: Model<Api>): boolean {
  return a.provider === b.provider && a.id === b.id;
}

export function stripForeignThinking(
  context: Context,
  target: Model<Api>,
): Context {
  let changed = false;
  const messages = context.messages.map((message) => {
    if (message.role !== 'assistant') return message;
    if (message.provider === target.provider && message.model === target.id) {
      return message;
    }
    const kept = message.content.filter((block) => block.type !== 'thinking');
    if (kept.length === 0 || kept.length === message.content.length) {
      return message;
    }
    changed = true;
    return { ...message, content: kept };
  });
  return changed ? { ...context, messages } : context;
}

export function classify(
  message: AssistantMessage,
  status: number | null,
): Failure {
  const text = message.errorMessage ?? '';
  if (status === 429 || LIMIT.test(text)) return 'limit';
  if (status === 401 || status === 403) return 'auth';
  if (status !== null && status >= 500) return 'transient';
  if (status !== null && status >= 400) return 'rejected';
  if (UNCONFIGURED.test(text)) return 'unconfigured';
  if (STORE.test(text)) return 'store';
  if (AUTH.test(text)) return 'auth';
  if (isRetryableAssistantError(message) || TIMED_OUT.test(text)) {
    return 'transient';
  }
  return 'rejected';
}

export function resetAfterMs(
  message: AssistantMessage,
  response: ProviderResponse | null,
): number | null {
  const used = Number(response?.headers[USED_HEADER]);
  const header = Number(response?.headers[RESET_HEADER]);
  if (used >= 100 && Number.isFinite(header) && header > 0) {
    return header * 1000;
  }
  const minutes = /Try again in ~(\d+) min/i.exec(message.errorMessage ?? '');
  return minutes?.[1] === undefined ? null : Number(minutes[1]) * MINUTE_MS;
}

export type RefreshFailure =
  | { kind: 'refused'; status: number }
  | { kind: 'transient' | 'store'; why: string };

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '');
}

export function refreshFailure(error: unknown): RefreshFailure {
  if (error instanceof ModelsError && error.code === 'auth') {
    return { kind: 'store', why: 'mate-db' };
  }
  const cause = error instanceof Error ? error.cause : undefined;
  const said = `${text(cause)} ${text(error)}`;
  const status = /token refresh failed \((\d{3})\)/.exec(said)?.[1];
  if (status && ['400', '401', '403'].includes(status)) {
    return { kind: 'refused', status: Number(status) };
  }
  if (status) return { kind: 'transient', why: `HTTP ${status}` };
  if (/timed? ?out|abort/i.test(said)) {
    return { kind: 'transient', why: 'timeout' };
  }
  if (/token refresh error/i.test(said)) {
    return { kind: 'transient', why: 'network' };
  }
  return { kind: 'transient', why: 'unexpected' };
}

const NO_USAGE: AssistantMessage['usage'] = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function failure(model: Model<Api>, errorMessage: string): AssistantMessage {
  return {
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: NO_USAGE,
    stopReason: 'error',
    errorMessage,
    timestamp: Date.now(),
  };
}

function withReasoning(
  options: SimpleStreamOptions | undefined,
  thinking: ThinkingLevel,
): SimpleStreamOptions {
  const { reasoning: _, ...rest } = options ?? {};
  return thinking === 'off' ? rest : { ...rest, reasoning: thinking };
}

function later(next: number | null, current: number | null): boolean {
  if (current === null) return false;
  return next === null || next > current;
}

function backoff(first: number, streak: number): number {
  return Math.min(first * 2 ** streak, BACKOFF_MAX_MS);
}

class Router implements ModelRouter {
  readonly health: ProviderHealth;
  readonly models: Models;
  private readonly routeListeners = new Set<(event: RouteEvent) => void>();
  private readonly refusedListeners = new Set<(again: boolean) => void>();
  private readonly requests: Record<Route, number> = {
    primary: 0,
    fallback: 0,
  };
  private readonly primary: Model<Api>;
  private fallback: Fallback | null;
  private outage: Outage | null = null;
  private outages = 0;
  private told: { readonly id: number; readonly reasons: Set<Failure> } | null =
    null;
  private generation = 0;
  private trying: Attempt | null = null;
  private limitStreak = 0;
  private rejectedStreak = 0;
  private refreshAsked: number | null = null;
  private pausedUntil: number | null = null;
  private pausedAt = 0;
  private pauseTimer: Handle | null = null;

  constructor(
    private readonly inner: Models,
    private readonly options: RouteOptions,
  ) {
    this.health = new ProviderHealth(options.clock);
    this.primary = unpriced(options.primary);
    this.fallback = options.fallback;
    this.models = routedModels(inner, (model, context, streamOptions, simple) =>
      this.route(model, context, streamOptions, simple),
    );
    this.report();
  }

  onRoute(listener: (event: RouteEvent) => void): () => void {
    this.routeListeners.add(listener);
    return () => this.routeListeners.delete(listener);
  }

  onTokenRefused(listener: (again: boolean) => void): () => void {
    this.refusedListeners.add(listener);
    return () => this.refusedListeners.delete(listener);
  }

  claimNotice(): string | null {
    const open = this.outage;
    const fallback = this.fallback;
    if (!open || !fallback) return null;
    const told =
      this.told?.id === open.id ? this.told.reasons : new Set<Failure>();
    if (told.has(open.reason)) return null;
    const answering = spec(fallback.model);
    const now = this.options.clock.now();
    let notice: string;
    switch (open.reason) {
      case 'limit':
        notice =
          open.resetKnown && open.until !== null
            ? `${LIMIT_FALLBACK} ${answering} until about ${utc(open.until, now)}.`
            : `${LIMIT_FALLBACK} ${answering} and tries ChatGPT again every few minutes.`;
        break;
      case 'unconfigured':
        notice = `${SIGNED_OUT} ${answering}. Sign in from Settings in Crew on the web.`;
        break;
      case 'auth':
        notice = `${SIGN_IN_BROKE} ${answering}. Sign in again from Settings in Crew on the web.`;
        break;
      case 'rejected':
        notice = `${PRIMARY_REFUSING} ${answering} for a while. Check Settings in Crew on the web.`;
        break;
      default:
        return null;
    }
    told.add(open.reason);
    this.told = { id: open.id, reasons: told };
    return notice;
  }

  credentialChanged(stored: boolean): void {
    this.generation += 1;
    if (!stored) {
      this.fail('unconfigured', null);
      return;
    }
    const open = this.outage;
    if (open && (open.reason === 'auth' || open.reason === 'unconfigured')) {
      this.close('a new ChatGPT sign-in');
    }
  }

  authBroken(): void {
    this.fail('auth', null);
  }

  pause(untilMs: number): void {
    if (!this.fallback) return;
    const { clock, log } = this.options;
    this.pausedAt = clock.now();
    this.pausedUntil = untilMs;
    if (this.pauseTimer) clock.cancel(this.pauseTimer);
    this.pauseTimer = clock.after(Math.max(untilMs - this.pausedAt, 0), () => {
      this.pauseTimer = null;
      this.report();
    });
    log.info('ChatGPT is paused', {
      until: new Date(untilMs).toISOString(),
    });
    this.report();
  }

  resume(): void {
    const { clock, log } = this.options;
    if (this.pauseTimer) clock.cancel(this.pauseTimer);
    this.pauseTimer = null;
    if (this.pausedUntil !== null) log.info('ChatGPT is resumed');
    this.pausedUntil = null;
    const open = this.outage;
    if (open?.until != null) open.until = Math.min(open.until, clock.now());
    this.report();
  }

  setFallback(fallback: Fallback): void {
    this.fallback = fallback;
  }

  status(): RouterStatus {
    const now = this.options.clock.now();
    const paused = this.paused(now);
    const open = this.outage;
    return {
      primary: this.primary,
      fallback: this.fallback,
      now:
        paused !== null
          ? {
              route: 'fallback',
              reason: 'paused',
              since: this.pausedAt,
              retryAt: paused,
              status: null,
            }
          : open
            ? {
                route: 'fallback',
                reason: open.reason,
                since: open.since,
                retryAt: open.until,
                status: open.status,
              }
            : { route: 'primary' },
      requests: { ...this.requests },
    };
  }

  private paused(now: number): number | null {
    if (this.pausedUntil !== null && this.pausedUntil <= now) {
      this.pausedUntil = null;
    }
    return this.pausedUntil;
  }

  private route(
    requested: Model<Api>,
    context: Context,
    options: SimpleStreamOptions | undefined,
    simple: boolean,
  ): AssistantMessageEventStream {
    const call = direct(this.inner, simple);
    if (
      requested.provider !== CHATGPT_PROVIDER ||
      (!this.fallback && !same(requested, this.primary))
    ) {
      return this.health.observe(
        'direct',
        passThrough(call, requested, context, options),
      );
    }
    const out = createAssistantMessageEventStream();
    this.drive(out, call, unpriced(requested), context, options, simple).catch(
      (error) => {
        this.options.log.error('the model router failed', {
          error: plain(error),
        });
        const message = failure(requested, "Crew's model router failed");
        out.push({ type: 'error', reason: 'error', error: message });
        out.end(message);
      },
    );
    return out;
  }

  private async drive(
    out: AssistantMessageEventStream,
    call: Call,
    model: Model<Api>,
    context: Context,
    options: SimpleStreamOptions | undefined,
    simple: boolean,
  ): Promise<void> {
    if (this.cancelled(out, model, options)) return;
    const admitted = this.admit(model);
    if (admitted.kind === 'fallback') {
      return this.toFallback(
        out,
        call,
        model,
        context,
        options,
        simple,
        admitted.reason,
      );
    }
    try {
      await this.tryPrimary(
        out,
        call,
        context,
        options,
        simple,
        admitted.attempt,
      );
    } finally {
      this.release(admitted.attempt);
    }
  }

  private async tryPrimary(
    out: AssistantMessageEventStream,
    call: Call,
    context: Context,
    options: SimpleStreamOptions | undefined,
    simple: boolean,
    attempt: Attempt,
  ): Promise<void> {
    const fallback = this.fallback;
    if (attempt.trial) this.health.trials++;
    const refused = await this.probe();
    if (this.cancelled(out, attempt.model, options)) return;
    if (refused) {
      this.health.failed(refused);
      this.options.metrics?.primaryFailed(refused);
      if (!fallback) return this.forward(out, attempt.model, options, refused);
      this.fail(refused, attempt);
      return this.toFallback(
        out,
        call,
        attempt.model,
        context,
        options,
        simple,
        refused,
        true,
      );
    }
    const heard: Heard = { response: null, model: null };
    const guidance = searchGuidance(attempt.model, this.primary);
    const codex = guidance !== undefined;
    const searchProbe = codex && isSearchProbe(context);
    const primaryContext = stripForeignThinking(context, attempt.model);
    let searched = false;
    let cited = false;
    const stream = call(
      attempt.model,
      searchProbe
        ? {
            messages: [
              {
                role: 'user',
                content:
                  'Search the web for the title of RFC 9110 and cite the RFC Editor.',
                timestamp: 0,
              },
            ],
          }
        : codex
          ? {
              ...primaryContext,
              systemPrompt: withPromptHarness(
                primaryContext.systemPrompt,
                guidance,
              ),
            }
          : primaryContext,
      {
        ...options,
        ...(fallback
          ? {
              timeoutMs: Math.min(
                options?.timeoutMs ?? PRIMARY_TIMEOUT_MS,
                PRIMARY_TIMEOUT_MS,
              ),
            }
          : {}),
        ...(attempt.trial || searchProbe ? { transport: 'sse' } : {}),
        ...(codex && !searchProbe
          ? {
              onPayload: async (payload: unknown, model: Model<Api>) => {
                const body = ((await options?.onPayload?.(payload, model)) ??
                  payload) as { tools?: unknown[] };
                return { ...body, tools: [...(body.tools ?? []), WEB_SEARCH] };
              },
            }
          : {}),
        ...(searchProbe
          ? {
              sessionId: undefined,
              onPayload: (payload: unknown) => ({
                ...(payload as object),
                tools: [WEB_SEARCH],
                tool_choice: 'required',
              }),
              onProviderStreamEvent: (data: unknown) => {
                if (typeof data !== 'object' || data === null) return;
                const event = data as {
                  type?: string;
                  item?: { type?: string; status?: string };
                  annotation?: { type?: string; url?: string };
                };
                if (
                  event.type === 'response.output_item.done' &&
                  event.item?.type === 'web_search_call' &&
                  event.item.status === 'completed'
                )
                  searched = true;
                if (
                  event.type === 'response.output_text.annotation.added' &&
                  event.annotation?.type === 'url_citation' &&
                  /^https:\/\/(www\.)?rfc-editor\.org\//.test(
                    event.annotation.url ?? '',
                  )
                )
                  cited = true;
              },
            }
          : {}),
        onResponse: (response, model) => {
          heard.response = response;
          heard.model = model;
        },
      },
    );
    if (!searchProbe) this.health.observe('primary', stream);
    let start: AssistantMessageEvent | null = null;
    let committed = false;
    let last: AssistantMessage | undefined;
    for await (const event of stream) {
      if (searchProbe && (event.type === 'done' || event.type === 'error')) {
        this.options.log.info('Codex web search probe', {
          searched,
          cited,
          completed: event.type === 'done',
          status: heard.response?.status ?? null,
        });
      }
      if (event.type === 'done') last = event.message;
      if (event.type === 'error') last = event.error;
      if (committed) {
        if (!searchProbe && event.type === 'error') {
          this.lateFailure(event.error, heard, attempt);
        }
        out.push(event);
        continue;
      }
      if (event.type === 'start') {
        start = event;
        continue;
      }
      if (event.type === 'error') {
        if (searchProbe)
          return this.forward(out, attempt.model, options, 'rejected');
        return this.early(out, call, context, options, simple, event, {
          heard,
          attempt,
        });
      }
      committed = true;
      this.succeed(attempt);
      this.routed(options, 'primary', null, attempt.model);
      if (heard.response) {
        await options?.onResponse?.(
          heard.response,
          heard.model ?? attempt.model,
        );
      }
      if (start) out.push(start);
      out.push(event);
    }
    out.end(last ?? (await stream.result()));
  }

  private async early(
    out: AssistantMessageEventStream,
    call: Call,
    context: Context,
    options: SimpleStreamOptions | undefined,
    simple: boolean,
    event: Extract<AssistantMessageEvent, { type: 'error' }>,
    { heard, attempt }: { heard: Heard; attempt: Attempt },
  ): Promise<void> {
    const fallback = this.fallback;
    const message = event.error;
    const aborted =
      message.stopReason === 'aborted' || options?.signal?.aborted === true;
    if (aborted || isContextOverflow(message, attempt.model.contextWindow)) {
      if (!aborted) this.succeed(attempt);
      else this.release(attempt);
      this.routed(options, 'primary', null, attempt.model);
      out.push(event);
      out.end(message);
      return;
    }
    const status = heard.response?.status ?? null;
    const reason = classify(message, status);
    this.health.failed(reason);
    this.options.metrics?.primaryFailed(reason);
    this.options.log.warn('ChatGPT failed before answering', {
      reason,
      status,
      ...(reason === 'auth' || reason === 'unconfigured'
        ? {}
        : { error: redact(plain(message.errorMessage ?? '')) }),
      fallback: fallback ? spec(fallback.model) : null,
    });
    if (!fallback) {
      return this.forward(out, attempt.model, options, reason, message);
    }
    this.fail(reason, attempt, {
      resetMs:
        reason === 'limit' ? resetAfterMs(message, heard.response) : null,
      status,
      backend: true,
    });
    return this.toFallback(
      out,
      call,
      attempt.model,
      context,
      options,
      simple,
      reason,
      true,
    );
  }

  private forward(
    out: AssistantMessageEventStream,
    model: Model<Api>,
    options: SimpleStreamOptions | undefined,
    reason: Failure,
    message?: AssistantMessage,
  ): void {
    const said =
      message && reason !== 'auth' && reason !== 'unconfigured'
        ? message
        : {
            ...(message ?? failure(model, '')),
            errorMessage: REASONS[reason],
          };
    this.routed(options, 'primary', null, model);
    out.push({ type: 'error', reason: 'error', error: said });
    out.end(said);
  }

  private cancelled(
    out: AssistantMessageEventStream,
    model: Model<Api>,
    options?: SimpleStreamOptions,
  ): boolean {
    if (!options?.signal?.aborted) return false;
    const error = failure(model, 'Request aborted');
    error.stopReason = 'aborted';
    out.push({ type: 'error', reason: 'aborted', error });
    out.end(error);
    return true;
  }

  private async toFallback(
    out: AssistantMessageEventStream,
    call: Call,
    requested: Model<Api>,
    context: Context,
    options: SimpleStreamOptions | undefined,
    simple: boolean,
    reason: RouteReason,
    afterFailure = false,
  ): Promise<void> {
    if (this.cancelled(out, requested, options)) return;
    if (same(requested, this.primary) && isSearchProbe(context)) {
      const error = failure(requested, REASONS[reason]);
      out.push({ type: 'error', reason: 'error', error });
      out.end(error);
      return;
    }
    const fallback = this.fallback;
    if (!fallback) throw new Error('no fallback to route to');
    const { model, thinking } = fallback;
    const input = stripForeignThinking(context, model);
    if (
      model.contextWindow > 0 &&
      model.contextWindow < requested.contextWindow
    ) {
      const transcript = normalizeContext(input);
      const tokens = Math.max(
        estimateContextTokens(transcript).tokens,
        transcript.messages.reduce(
          (total, message) => total + estimateMessageTokens(message),
          0,
        ),
      );
      const reserve = Math.min(16_384, model.contextWindow / 10);
      if (tokens + reserve > model.contextWindow) {
        const error = failure(
          model,
          `${REASONS[reason]}; ${spec(model)}: This request is too large for the fallback (estimated ${tokens} input tokens, ${model.contextWindow} window including reply). Retry when ${spec(requested)} is available or start a new thread.`,
        );
        out.push({ type: 'error', reason: 'error', error });
        out.end(error);
        return;
      }
    }
    this.routed(options, 'fallback', reason, model);
    const safe: SimpleStreamOptions = {
      fetch: options?.fetch,
      signal: options?.signal,
      sessionId: options?.sessionId,
      maxTokens: options?.maxTokens,
      timeoutMs: options?.timeoutMs,
      temperature: options?.temperature,
      onResponse: options?.onResponse,
    };
    const stream = call(
      model,
      input,
      simple ? withReasoning(safe, thinking) : safe,
    );
    this.health.observe('fallback', stream, afterFailure);
    let last: AssistantMessage | undefined;
    for await (const event of stream) {
      if (event.type === 'error' && event.error.stopReason === 'error') {
        last = {
          ...event.error,
          errorMessage: `${REASONS[reason]}; ${spec(model)}: ${event.error.errorMessage ?? 'the request failed'}`,
        };
        out.push({ ...event, error: last });
        continue;
      }
      if (event.type === 'done') last = event.message;
      if (event.type === 'error') last = event.error;
      out.push(event);
    }
    out.end(last ?? (await stream.result()));
  }

  private async probe(): Promise<Failure | null> {
    let auth: AuthResult | undefined;
    try {
      auth = await this.inner.getAuth(this.primary.provider);
    } catch (error) {
      const why = refreshFailure(error);
      if (why.kind === 'refused') return 'auth';
      return why.kind;
    }
    return auth ? null : 'unconfigured';
  }

  private admit(model: Model<Api>): Admission {
    const generation = this.generation;
    const primary: Admission = {
      kind: 'primary',
      attempt: { model, trial: false, generation },
    };
    if (!this.fallback) return primary;
    const now = this.options.clock.now();
    if (this.paused(now) !== null)
      return { kind: 'fallback', reason: 'paused' };
    const open = this.outage;
    if (!open) return primary;
    if (open.until !== null && now >= open.until && this.trying === null) {
      this.trying = { model, trial: true, generation };
      return { kind: 'primary', attempt: this.trying };
    }
    return { kind: 'fallback', reason: open.reason };
  }

  private release(attempt: Attempt): boolean {
    if (this.trying !== attempt) return false;
    this.trying = null;
    return true;
  }

  private lateFailure(
    message: AssistantMessage,
    heard: Heard,
    attempt: Attempt,
  ): void {
    if (message.stopReason === 'aborted') return;
    const reason = classify(message, heard.response?.status ?? null);
    if (reason !== 'limit' && reason !== 'transient') return;
    this.health.failed(reason);
    this.options.metrics?.primaryFailed(reason);
    this.fail(
      reason,
      { ...attempt, trial: false },
      {
        resetMs:
          reason === 'limit' ? resetAfterMs(message, heard.response) : null,
      },
    );
  }

  private fail(
    reason: Failure,
    attempt: Attempt | null,
    {
      resetMs = null,
      status = null,
      backend = false,
    }: {
      resetMs?: number | null;
      status?: number | null;
      backend?: boolean;
    } = {},
  ): void {
    const { clock, log, fallback } = this.options;
    if (!fallback) return;
    const trial = attempt !== null && this.release(attempt);
    if (attempt && attempt.generation !== this.generation) return;
    const now = clock.now();
    const open = this.outage;
    const advance = !open || trial || open.reason !== reason;
    const until = this.until(reason, resetMs, now, advance);
    if (!open) {
      this.outages += 1;
      this.outage = {
        id: this.outages,
        since: now,
        reason,
        until,
        resetKnown: resetMs !== null,
        status,
      };
      log.warn('ChatGPT is down; requests go to the fallback', {
        reason,
        retryAt: until === null ? null : new Date(until).toISOString(),
      });
    } else if (
      trial ||
      later(until, open.until) ||
      (until === null && open.until === null)
    ) {
      open.reason = reason;
      open.until = until;
      open.resetKnown = resetMs !== null;
      open.status = status;
    }
    if (reason === 'auth' && backend && attempt) this.tokenRefused(attempt);
    this.report();
  }

  private tokenRefused(attempt: Attempt): void {
    const asked = this.refreshAsked;
    if (asked !== null && attempt.generation <= asked) return;
    this.refreshAsked = attempt.generation;
    const again = asked !== null;
    for (const listener of this.refusedListeners) {
      this.safely(() => listener(again));
    }
  }

  private until(
    reason: Failure,
    resetMs: number | null,
    now: number,
    advance: boolean,
  ): number | null {
    switch (reason) {
      case 'limit': {
        if (resetMs !== null) {
          return now + Math.min(resetMs + RESET_SLACK_MS, RESET_MAX_MS);
        }
        const streak = advance
          ? this.limitStreak++
          : Math.max(this.limitStreak - 1, 0);
        return now + backoff(LIMIT_FIRST_MS, streak);
      }
      case 'rejected': {
        const streak = advance
          ? this.rejectedStreak++
          : Math.max(this.rejectedStreak - 1, 0);
        return now + backoff(REJECTED_FIRST_MS, streak);
      }
      case 'transient':
        return now + TRANSIENT_MS;
      case 'store':
        return now + STORE_MS;
      case 'auth':
      case 'unconfigured':
        return null;
    }
  }

  private succeed(attempt: Attempt): void {
    const trial = this.release(attempt);
    if (attempt.generation !== this.generation) return;
    if (this.outage && !trial) return;
    this.limitStreak = 0;
    this.rejectedStreak = 0;
    this.refreshAsked = null;
    if (this.outage) this.health.recovered(this.outage.since);
    if (this.outage) this.close('a trial request');
  }

  private close(by: string): void {
    const open = this.outage;
    if (!open) return;
    this.outage = null;
    this.generation += 1;
    this.options.log.info('ChatGPT answers again', {
      after: open.reason,
      by,
      downMs: this.options.clock.now() - open.since,
    });
    this.report();
  }

  private routed(
    options: SimpleStreamOptions | undefined,
    route: Route,
    reason: RouteReason | null,
    model: Model<Api>,
  ): void {
    this.requests[route] += 1;
    this.options.metrics?.modelRouted(route, reason);
    const event: RouteEvent = {
      ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
      route,
      reason,
      model,
    };
    for (const listener of this.routeListeners) {
      this.safely(() => listener(event));
    }
  }

  private report(): void {
    const up =
      this.outage === null && this.paused(this.options.clock.now()) === null;
    this.options.metrics?.primaryUp(this.fallback ? up : null);
  }

  private safely(listener: () => void): void {
    try {
      listener();
    } catch (error) {
      this.options.log.warn('a route listener threw', {
        error: plain(error),
      });
    }
  }
}

type RouteCall = (
  model: Model<Api>,
  context: Context,
  options: SimpleStreamOptions | undefined,
  simple: boolean,
) => AssistantMessageEventStream;

function direct(inner: Models, simple: boolean): Call {
  return simple
    ? (model, context, options) => inner.streamSimple(model, context, options)
    : (model, context, options) =>
        inner.stream(model, context, options as ModelsApiStreamOptions<Api>);
}

function passThrough(
  call: Call,
  model: Model<Api>,
  context: Context,
  options: SimpleStreamOptions | undefined,
): AssistantMessageEventStream {
  return call(unpriced(model), stripForeignThinking(context, model), options);
}

function unpricedAny<T extends AnyModel>(model: T): T {
  return (isModelType(model, 'chat') ? unpriced(model) : model) as T;
}

function routedModels(inner: Models, route: RouteCall): Models {
  return {
    getProviders: () => inner.getProviders(),
    getProvider: (id) => inner.getProvider(id),
    getModels: (provider) => inner.getModels(provider).map(unpriced),
    getModel: (provider, id) => {
      const model = inner.getModel(provider, id);
      return model && unpriced(model);
    },
    getModelsOfType: (type, provider) =>
      inner.getModelsOfType(type, provider).map(unpricedAny),
    getModelOfType: (type, provider, id) => {
      const model = inner.getModelOfType(type, provider, id);
      return model && unpricedAny(model);
    },
    getAllModels: (provider) => inner.getAllModels(provider).map(unpricedAny),
    refresh: (options) => inner.refresh(options),
    checkAuth: (id, options) => inner.checkAuth(id, options),
    getAvailable: async (id, options) =>
      (await inner.getAvailable(id, options)).map(unpriced),
    getAvailableOfType: async (type, id, options) =>
      (await inner.getAvailableOfType(type, id, options)).map(unpricedAny),
    getAllAvailable: async (id, options) =>
      (await inner.getAllAvailable(id, options)).map(unpricedAny),
    getAuth: ((target: string & Model<Api>, overrides) =>
      inner.getAuth(target, overrides)) as Models['getAuth'],
    login: (id, type, interaction) => inner.login(id, type, interaction),
    logout: (id, options) => inner.logout(id, options),
    stream: (model, context, options) =>
      route(model, context, options as SimpleStreamOptions, false),
    complete: (model, context, options) =>
      route(model, context, options as SimpleStreamOptions, false).result(),
    streamSimple: (model, context, options) =>
      route(model, context, options, true),
    completeSimple: (model, context, options) =>
      route(model, context, options, true).result(),
    streamDeferred: (model, handle, options) =>
      inner.streamDeferred(model, handle, options),
    fetchDeferred: (model, handle, options) =>
      inner.fetchDeferred(model, handle, options),
    cancelDeferred: (model, handle, options) =>
      inner.cancelDeferred(model, handle, options),
    generateImages: (model, context, options) =>
      inner.generateImages(model, context, options),
    classify: (model, context, options) =>
      inner.classify(model, context, options),
  };
}

export function unroutedModels(inner: Models): Models {
  return routedModels(inner, (model, context, options, simple) =>
    passThrough(direct(inner, simple), model, context, options),
  );
}

export function routeModels(
  inner: Models,
  options: RouteOptions,
): { models: Models; router: ModelRouter } {
  const router = new Router(inner, options);
  return { models: router.models, router };
}
